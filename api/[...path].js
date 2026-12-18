
const { createClient } = require('@supabase/supabase-js');
const { formidable } = require('formidable');
const fs = require('fs');
const crypto = require('crypto');

const BUCKET = 'payment-proofs';
const MAX_JSON_BYTES = 1024 * 1024;

function send(res, code, data) {
  res.statusCode = code;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(data));
}

async function readJson(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_JSON_BYTES) {
      throw Object.assign(new Error('Body terlalu besar.'), { statusCode: 413 });
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch (_) {
    throw Object.assign(new Error('Format JSON tidak valid.'), { statusCode: 400 });
  }
}

function getClient() {
  return createClient(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_SERVICE_ROLE_KEY,
    { auth: { persistSession: false, autoRefreshToken: false } }
  );
}

function normalize(row) {
  return {
    id: row.order_code,
    game: row.game_name,
    nom: row.product_name,
    price: Number(row.amount || 0),
    uid: row.target_id || '',
    zid: row.zone_id || '',
    pay: row.payment_method || '',
    buyerName: row.buyer_name || row.customer_name || '',
    status: row.status || 'MENUNGGU PEMBAYARAN',
    sn: row.sn || '',
    proofName: row.payment_proof || '',
    createdAt: row.created_at
  };
}

function publicOrder(row) {
  return {
    id: row.order_code,
    game: row.game_name,
    nom: row.product_name,
    price: Number(row.amount || 0),
    status: row.status || 'MENUNGGU PEMBAYARAN',
    sn: row.sn || '',
    createdAt: row.created_at
  };
}

function isAdmin(req, body) {
  const supplied = (body && body.pass) || req.headers['x-admin-password'];
  return Boolean(process.env.ADMIN_PASSWORD && supplied === process.env.ADMIN_PASSWORD);
}

async function getOrder(db, code) {
  const { data, error } = await db
    .from('orders')
    .select('*')
    .eq('order_code', code)
    .maybeSingle();
  if (error) throw error;
  return data;
}

function validImage(bytes) {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return 'image/png';
  if (bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

module.exports = async (req, res) => {
  const pathname = new URL(req.url, 'https://local.invalid')
    .pathname.replace(/^\/api\/?/, '');

  if (pathname === 'health' && req.method === 'GET') {
    const configured = Boolean(
      process.env.SUPABASE_URL &&
      process.env.SUPABASE_SERVICE_ROLE_KEY &&
      process.env.ADMIN_PASSWORD
    );
    return send(res, configured ? 200 : 503, { ok: configured, configured });
  }

  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY || !process.env.ADMIN_PASSWORD) {
    return send(res, 503, { error: 'Konfigurasi backend belum lengkap.' });
  }

  try {
    const db = getClient();

    if (pathname === 'admin/login' && req.method === 'POST') {
      const body = await readJson(req);
      if (!isAdmin(req, body)) return send(res, 401, { error: 'Password admin salah.' });
      return send(res, 200, { ok: true });
    }

    if (pathname === 'order' && req.method === 'POST') {
      const b = await readJson(req);
      if (!b.game || !b.nom || !b.uid || !b.pay || !Number.isFinite(Number(b.price)) || Number(b.price) < 1) {
        return send(res, 400, { error: 'Data pesanan belum lengkap atau harga tidak valid.' });
      }

      const payment = String(b.pay);
      if (!['QRIS', 'TRANSFER BANK', 'E-WALLET', 'COD'].includes(payment.toUpperCase()) && payment.length > 40) {
        return send(res, 400, { error: 'Metode pembayaran tidak valid.' });
      }
      if (payment.toUpperCase() === 'COD' && String(b.buyerName || '').trim().length < 3) {
        return send(res, 400, { error: 'Nama pembeli wajib diisi untuk COD.' });
      }

      const code = 'GG' + crypto.randomBytes(12).toString('hex').toUpperCase();
      const row = {
        order_code: code,
        customer_name: b.buyerName ? String(b.buyerName).slice(0, 100) : null,
        buyer_name: b.buyerName ? String(b.buyerName).slice(0, 100) : null,
        game_name: String(b.game).slice(0, 80),
        product_name: String(b.nom).slice(0, 120),
        amount: Number(b.price),
        payment_method: payment.slice(0, 40),
        target_id: String(b.uid).slice(0, 80),
        zone_id: b.zid ? String(b.zid).slice(0, 40) : null,
        status: payment.toUpperCase() === 'COD' ? 'MENUNGGU PERSETUJUAN COD' : 'MENUNGGU PEMBAYARAN'
      };

      const { data, error } = await db.from('orders').insert(row).select('*').single();
      if (error) throw error;
      return send(res, 201, { order: normalize(data) });
    }

    const orderMatch = pathname.match(/^order\/([^/]+)$/);
    if (orderMatch && req.method === 'GET') {
      const row = await getOrder(db, decodeURIComponent(orderMatch[1]));
      if (!row) return send(res, 404, { error: 'Pesanan tidak ditemukan.' });
      return send(res, 200, { order: publicOrder(row) });
    }

    const payMatch = pathname.match(/^pay\/([^/]+)$/);
    if (payMatch && req.method === 'POST') {
      const code = decodeURIComponent(payMatch[1]);
      const row = await getOrder(db, code);
      if (!row) return send(res, 404, { error: 'Pesanan tidak ditemukan.' });
      if (String(row.payment_method).toUpperCase() === 'COD') {
        return send(res, 400, { error: 'Pesanan COD tidak perlu mengunggah bukti pembayaran.' });
      }
      if (row.proof_path) return send(res, 409, { error: 'Bukti pembayaran sudah dikirim untuk pesanan ini.' });

      const form = formidable({
        maxFileSize: 5 * 1024 * 1024,
        maxFiles: 1,
        allowEmptyFiles: false,
        filter: ({ mimetype }) => ['image/jpeg', 'image/png', 'image/webp'].includes(mimetype)
      });

      const [fields, files] = await form.parse(req);
      const file = Array.isArray(files.proof) ? files.proof[0] : files.proof;
      if (!file) return send(res, 400, { error: 'Pilih foto bukti JPG, PNG, atau WEBP maksimal 5 MB.' });

      const bytes = await fs.promises.readFile(file.filepath);
      const mime = validImage(bytes);
      if (!mime) return send(res, 400, { error: 'Isi file bukan gambar JPG, PNG, atau WEBP yang valid.' });

      const ext = mime === 'image/jpeg' ? 'jpg' : mime.split('/')[1];
      const path = `${code}/${crypto.randomBytes(8).toString('hex')}.${ext}`;

      const { error: uploadError } = await db.storage.from(BUCKET).upload(path, bytes, {
        contentType: mime,
        upsert: false
      });
      if (uploadError) throw uploadError;

      const { data, error } = await db.from('orders').update({
        payment_proof: String(file.originalFilename || 'bukti-pembayaran').slice(0, 180),
        proof_path: path,
        status: 'MENUNGGU VERIFIKASI'
      }).eq('order_code', code).select('*').single();

      if (error) {
        await db.storage.from(BUCKET).remove([path]);
        throw error;
      }
      return send(res, 200, { order: normalize(data) });
    }

    if (pathname === 'admin/orders' && req.method === 'GET') {
      if (!isAdmin(req)) return send(res, 401, { error: 'Password admin salah.' });
      const { data, error } = await db.from('orders')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(500);
      if (error) throw error;
      return send(res, 200, (data || []).map(normalize));
    }

    if (pathname === 'admin/update' && req.method === 'POST') {
      const b = await readJson(req);
      if (!isAdmin(req, b)) return send(res, 401, { error: 'Password admin salah.' });
      if (!b.id || !b.status || String(b.status).length > 60) {
        return send(res, 400, { error: 'ID dan status wajib diisi.' });
      }
      const { data, error } = await db.from('orders').update({
        status: String(b.status),
        sn: b.sn ? String(b.sn).slice(0, 120) : null
      }).eq('order_code', String(b.id)).select('*').single();
      if (error) throw error;
      return send(res, 200, { order: normalize(data) });
    }

    if (pathname === 'admin/delete' && req.method === 'POST') {
      const b = await readJson(req);
      if (!isAdmin(req, b)) return send(res, 401, { error: 'Password admin salah.' });
      if (!b.id) return send(res, 400, { error: 'ID pesanan wajib diisi.' });

      const row = await getOrder(db, String(b.id));
      if (!row) return send(res, 404, { error: 'Pesanan tidak ditemukan.' });

      if (row.proof_path) {
        const { error: storageError } = await db.storage.from(BUCKET).remove([row.proof_path]);
        if (storageError) console.error('Gagal menghapus file bukti:', storageError.message);
      }

      const { error } = await db.from('orders').delete().eq('order_code', String(b.id));
      if (error) throw error;
      return send(res, 200, { ok: true });
    }

    return send(res, 404, { error: 'API tidak ditemukan.' });
  } catch (err) {
    console.error(err);
    const status = Number(err.statusCode) || 500;
    return send(res, status, {
      error: status < 500 ? err.message : 'Terjadi kesalahan backend. Periksa konfigurasi, tabel, dan bucket Supabase.'
    });
  }
};

module.exports.config = { api: { bodyParser: false } };
