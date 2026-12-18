GENGAR TOPUP - VERCEL BACKEND.

Isi folder:
- index.html: halaman Gengar Topup yang sudah disambungkan ke API.
- api/[...path].js: backend API Vercel.
- package.json: dependensi backend.
- vercel.json: konfigurasi fungsi Vercel.

SEBELUM DEPLOY
1. Buat tabel public.orders sesuai kolom yang dipakai backend.
2. Buat Storage bucket bernama payment-proofs dan set PRIVATE.
3. Di Vercel > Project Settings > Environment Variables, tambahkan:
   SUPABASE_URL = https://aggokvafcogmneqqcgac.supabase.co
   SUPABASE_SERVICE_ROLE_KEY = Secret key Supabase (hanya di Vercel, jangan di HTML/chat)
   ADMIN_PASSWORD = password admin baru yang kuat.
4. Deploy ulang setelah mengisi Environment Variables.
5. Buka /api/health. Jika ok:true, konfigurasi dasar tersedia.

API:
GET  /api/health
POST /api/order
GET  /api/order/{kode}
POST /api/pay/{kode} (multipart field: proof)
POST /api/admin/login (JSON {"pass":"..."})
GET  /api/admin/orders (header x-admin-password)
POST /api/admin/update (JSON {"pass":"...","id":"...","status":"...","sn":"..."})
POST /api/admin/delete (JSON {"pass":"...","id":"..."})

Catatan:
- Service role key hanya boleh berada di Environment Variables Vercel.
- Pelacakan publik hanya mengembalikan data ringkas pesanan.
- Login akun pembeli belum diaktifkan oleh backend ini.
- Katalog admin pada HTML masih bersifat pratinjau lokal; perubahan katalog belum disimpan ke database.
