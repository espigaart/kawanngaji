// Kritik, Saran & Laporan Bug KawanNgaji.
// POST /api/feedback { category, message, email?, page_url?, website? }
// Tamu boleh kirim; bila ada token sesi yang valid, user_id dicatat.
// Admin (Ndung): POST { action:"list" } membaca masukan terbaru dan
// POST { action:"status", id, status } menandai dibaca/selesai. Keduanya
// wajib token sesi valid + email admin di server; non-admin kena 403,
// jadi Ndung bisa cek masukan sendiri dari web tanpa buka Supabase.
// Simpan ke public.ngaji_feedback lewat service_role (RLS tanpa policy:
// browser tidak bisa baca/tulis tabel ini langsung).
// Tabel dibuat dengan schema-feedback.sql — sebelum itu endpoint
// menjawab 503 jujur, bukan pura-pura terkirim.
const crypto = require("crypto");
const { env, json, service, SUPABASE_URL, topupCode, casBalance } = require("./_lib");

const CATEGORIES = ["kritik", "saran", "laporan_bug", "lainnya"];
const MAX_MESSAGE = 1000;
// Email admin KawanNgaji (pemilik). Daftar ini di server yang menentukan,
// tombol di web hanya tampilan: token tetap diverifikasi ke Supabase Auth
// dan email akun hasil verifikasi yang dicocokkan, bukan kiriman browser.
const ADMIN_EMAILS = [
  "parlindungan.work@gmail.com",
  "espiga.ndung@gmail.com",
  "ndung.espiga@gmail.com",
];
const STATUSES = ["baru", "dibaca", "selesai"];
const isAdminEmail = (email) =>
  ADMIN_EMAILS.includes(String(email || "").trim().toLowerCase());

// Rate limit sederhana di memori instance: maks 5 kiriman / 10 menit
// per IP dan per email. Serverless bisa pindah instance, jadi ini
// rem kasar anti-spam, bukan jaminan mutlak.
const WINDOW_MS = 10 * 60 * 1000;
const MAX_PER_WINDOW = 5;
const hits = new Map();

function rateLimited(key, now) {
  const list = (hits.get(key) || []).filter((t) => now - t < WINDOW_MS);
  if (list.length >= MAX_PER_WINDOW) { hits.set(key, list); return true; }
  list.push(now);
  hits.set(key, list);
  if (hits.size > 5000) { // jangan biarkan map tumbuh tanpa batas
    for (const [k, v] of hits) if (!v.length || now - v[v.length - 1] >= WINDOW_MS) hits.delete(k);
  }
  return false;
}

function clientIp(req) {
  const fwd = String((req.headers && req.headers["x-forwarded-for"]) || "");
  return fwd.split(",")[0].trim() ||
    String((req.headers && req.headers["x-real-ip"]) || "") ||
    (req.socket && req.socket.remoteAddress) || "";
}
const ipHash = (ip) => ip
  ? crypto.createHash("sha256").update("kawanngaji-feedback:" + ip).digest("hex").slice(0, 32)
  : null;

function validate(body) {
  const category = String((body && body.category) || "").trim().toLowerCase();
  if (!CATEGORIES.includes(category)) {
    return { error: "Pilih kategori dulu ya: Kritik, Saran, Laporan Bug, atau Lainnya." };
  }
  const message = String((body && body.message) || "").trim();
  if (!message) return { error: "Isi pesannya dulu ya, jangan kosong." };
  if (message.length > MAX_MESSAGE) {
    return { error: "Pesan maksimal " + MAX_MESSAGE + " karakter ya, singkat saja biar mudah dibaca." };
  }
  let email = String((body && body.email) || "").trim().toLowerCase();
  if (email && (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email))) {
    return { error: "Emailnya sepertinya belum benar, periksa lagi ya (atau kosongkan saja)." };
  }
  const pageUrl = String((body && body.page_url) || "").trim().slice(0, 300);
  return { category, message, email: email || null, page_url: pageUrl || null };
}

// User opsional: token valid -> user_id + email akun; token tidak ada /
// tidak valid -> tamu (masukan tetap diterima, tanpa user_id).
async function optionalUser(req) {
  const auth = (req.headers && req.headers.authorization) || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!token || !SUPABASE_URL()) return null;
  try {
    const r = await fetch(SUPABASE_URL() + "/auth/v1/user", {
      headers: {
        apikey: env("NEXT_PUBLIC_SUPABASE_ANON_KEY", "SUPABASE_ANON_KEY"),
        Authorization: "Bearer " + token,
      },
    });
    if (!r.ok) return null;
    const user = await r.json().catch(() => null);
    return user && user.id ? user : null;
  } catch (e) { return null; }
}

// Wajib admin: tanpa token/token tidak valid -> 401 (masuk dulu),
// login tapi bukan email admin -> 403. Mengembalikan user bila admin.
async function requireAdmin(req, res) {
  const user = await optionalUser(req);
  if (!user) {
    json(res, 401, { error: "Masuk akun admin dulu ya.", action: "login" });
    return null;
  }
  if (!isAdminEmail(user.email)) {
    json(res, 403, { error: "Halaman masukan hanya untuk admin KawanNgaji." });
    return null;
  }
  return user;
}

async function adminList(req, res) {
  if (!(await requireAdmin(req, res))) return;
  try {
    const rows = await service(
      "/rest/v1/ngaji_feedback?select=id,category,message,email,status,created_at,page_url" +
      "&order=created_at.desc&limit=100");
    const items = Array.isArray(rows) ? rows : [];
    const counts = { baru: 0, dibaca: 0, selesai: 0, total: items.length };
    for (const it of items) if (counts[it.status] !== undefined) counts[it.status]++;
    return json(res, 200, { ok: true, items, counts });
  } catch (e) {
    console.error("[feedback-admin]", String(e.message || e).slice(0, 300));
    return json(res, 502, { error: "Daftar masukan belum bisa dimuat, coba lagi sebentar lagi ya." });
  }
}

async function adminStatus(req, res, body) {
  if (!(await requireAdmin(req, res))) return;
  const id = String((body && body.id) || "").trim();
  const status = String((body && body.status) || "").trim().toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    return json(res, 400, { error: "Masukan yang dipilih tidak terbaca." });
  }
  if (!STATUSES.includes(status)) {
    return json(res, 400, { error: "Status hanya: baru, dibaca, atau selesai." });
  }
  try {
    const rows = await service(
      "/rest/v1/ngaji_feedback?id=eq." + encodeURIComponent(id) + "&select=id,status",
      { method: "PATCH", headers: { Prefer: "return=representation" },
        body: JSON.stringify({ status }) });
    if (!rows || !rows[0]) return json(res, 404, { error: "Masukan itu sudah tidak ada." });
    return json(res, 200, { ok: true, id: rows[0].id, status: rows[0].status });
  } catch (e) {
    console.error("[feedback-admin]", String(e.message || e).slice(0, 300));
    return json(res, 502, { error: "Status belum tersimpan, coba lagi sebentar lagi ya." });
  }
}

// --- Admin: top-up Saweria nyangkut (P0 jualan) ---
// SOP: pembeli bayar tapi token tidak masuk -> baris muncul di tab
// Top-up Nyangkut -> admin isi email akun pembeli (atau kode top-upnya)
// -> Kredit Manual: token paket masuk + ledger + baris ditandai selesai.
// Bila pembeli tidak ketemu: tandai refund, uang dikembalikan via Saweria.
const PACKS = { 10000: 15, 25000: 45, 50000: 100 };
async function adminTopupList(req, res) {
  if (!(await requireAdmin(req, res))) return;
  try {
    const rows = await service(
      "/rest/v1/ngaji_topup_unmatched?select=id,saweria_ref,amount_raw,tokens,code,message,donator_name,donator_email,reason,status,created_at,resolved_at" +
      "&order=created_at.desc&limit=100");
    const items = Array.isArray(rows) ? rows : [];
    return json(res, 200, { ok: true, items,
      counts: { baru: items.filter(i => i.status === "baru").length, total: items.length } });
  } catch (e) {
    console.error("[topup-admin]", String(e.message || e).slice(0, 300));
    // Tabel belum dibuat: jujur kosong + peringatan, bukan error menakutkan.
    return json(res, 200, { ok: true, items: [], counts: { baru: 0, total: 0 },
      warning: "Tabel top-up nyangkut belum dibuat di Supabase (schema-topup-unmatched.sql)." });
  }
}
async function findUserByEmail(email) {
  // Auth admin API (service_role): cari user persis emailnya, paging terbatas.
  for (let page = 1; page <= 10; page++) {
    const r = await fetch(SUPABASE_URL() + "/auth/v1/admin/users?page=" + page + "&per_page=200", {
      headers: { apikey: env("SUPABASE_SERVICE_ROLE_KEY"),
        Authorization: "Bearer " + env("SUPABASE_SERVICE_ROLE_KEY") } });
    if (!r.ok) throw new Error("Auth admin " + r.status);
    const j = await r.json().catch(() => ({}));
    const users = j.users || [];
    const hit = users.find(u => String(u.email || "").toLowerCase() === email);
    if (hit) return hit;
    if (users.length < 200) return null;
  }
  return null;
}
async function adminTopupResolve(req, res, body) {
  if (!(await requireAdmin(req, res))) return;
  const id = String((body && body.id) || "").trim();
  const mode = String((body && body.mode) || "credit").trim().toLowerCase();
  if (!/^[0-9a-f-]{36}$/i.test(id)) return json(res, 400, { error: "Baris top-up tidak terbaca." });
  try {
    const rows = await service("/rest/v1/ngaji_topup_unmatched?id=eq." +
      encodeURIComponent(id) + "&select=*");
    const row = rows && rows[0];
    if (!row) return json(res, 404, { error: "Baris top-up itu sudah tidak ada." });
    if (row.status !== "baru")
      return json(res, 409, { error: "Top-up ini sudah ditangani (" + row.status + "), tidak dikreditkan dua kali." });
    if (mode === "refund") {
      await service("/rest/v1/ngaji_topup_unmatched?id=eq." + encodeURIComponent(id) +
        "&status=eq.baru", { method: "PATCH", headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ status: "refund", resolved_at: new Date().toISOString(),
          resolved_note: "Ditandai refund oleh admin" }) });
      return json(res, 200, { ok: true, status: "refund" });
    }
    const tokens = Number(row.tokens) || PACKS[Number(row.amount_raw)] || 0;
    if (!tokens) return json(res, 400, { error: "Nominal ini bukan paket top-up, tidak bisa dikreditkan. Tandai refund saja." });
    const email = String((body && body.email) || "").trim().toLowerCase();
    const code = String((body && body.code) || row.code || "").trim().toUpperCase();
    let userId = null;
    if (email) { const u = await findUserByEmail(email); if (u) userId = u.id; }
    if (!userId && code) {
      const wallets = await service("/rest/v1/ngaji_token_wallets?select=user_id,balance&limit=1000");
      const w = (wallets || []).find(x => topupCode(x.user_id) === code);
      if (w) userId = w.user_id;
    }
    if (!userId) return json(res, 404, { error: "Akun pembeli tidak ketemu. Periksa email akun atau kode top-upnya ya." });
    // Klaim baris dulu (CAS status) agar klik dobel tidak kredit dua kali.
    const claimed = await service("/rest/v1/ngaji_topup_unmatched?id=eq." +
      encodeURIComponent(id) + "&status=eq.baru",
      { method: "PATCH", headers: { Prefer: "return=representation" },
        body: JSON.stringify({ status: "selesai", resolved_user_id: userId,
          resolved_at: new Date().toISOString(),
          resolved_note: "Kredit manual " + tokens + " token oleh admin" }) });
    if (!claimed || !claimed[0])
      return json(res, 409, { error: "Top-up ini baru saja ditangani, tidak dikreditkan dua kali." });
    const r = await casBalance(userId, tokens);
    if (!r.ok) throw new Error("saldo pembeli tidak bisa diubah");
    await service("/rest/v1/ngaji_token_transactions", { method: "POST",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ user_id: userId, amount: tokens, tx_type: "saweria_topup",
        description: "Top-up Saweria Rp" + row.amount_raw + " = " + tokens +
          " token (kredit manual admin, top-up nyangkut) [ref:" + row.saweria_ref + "]",
        balance_after: r.balance }) });
    return json(res, 200, { ok: true, status: "selesai", tokens, balance: r.balance });
  } catch (e) {
    console.error("[topup-admin]", String(e.message || e).slice(0, 300));
    return json(res, 502, { error: "Belum berhasil, coba lagi sebentar lagi ya. Periksa saldo pembeli sebelum mengulang." });
  }
}

async function handler(req, res) {
  if (req.method !== "POST") return json(res, 405, { error: "POST saja." });
  if (!SUPABASE_URL() || !env("SUPABASE_SERVICE_ROLE_KEY")) {
    return json(res, 503, { error: "Kotak masukan belum aktif, coba lagi nanti ya." });
  }
  let body;
  try {
    body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
  } catch (e) {
    return json(res, 400, { error: "Pesan tidak terbaca, coba kirim lagi ya." });
  }
  if (body.action === "list") return adminList(req, res);
  if (body.action === "status") return adminStatus(req, res, body);
  if (body.action === "topup_list") return adminTopupList(req, res);
  if (body.action === "topup_resolve") return adminTopupResolve(req, res, body);
  // Honeypot: kolom tersembunyi yang hanya diisi bot. Balas seolah sukses
  // agar bot tidak belajar, tapi jangan simpan apa pun.
  if (String(body.website || "").trim()) {
    return json(res, 200, { ok: true, message: "Terima kasih! Masukannya sudah kami terima 🌙" });
  }
  const v = validate(body);
  if (v.error) return json(res, 400, { error: v.error });

  const now = Date.now();
  const ip = clientIp(req);
  if ((ip && rateLimited("ip:" + ip, now)) ||
      (v.email && rateLimited("email:" + v.email, now))) {
    return json(res, 429, { error: "Terlalu sering mengirim, tunggu beberapa menit lalu coba lagi ya." });
  }

  const user = await optionalUser(req);
  const row = {
    user_id: user ? user.id : null,
    category: v.category,
    message: v.message,
    email: v.email || (user && user.email ? String(user.email).toLowerCase() : null),
    page_url: v.page_url,
    user_agent: String((req.headers && req.headers["user-agent"]) || "").slice(0, 300) || null,
    ip_hash: ipHash(ip),
  };
  try {
    const rows = await service("/rest/v1/ngaji_feedback?select=id,created_at", {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify(row),
    });
    return json(res, 200, {
      ok: true,
      id: rows && rows[0] ? rows[0].id : null,
      message: "Terima kasih! Masukannya sudah kami terima 🌙",
    });
  } catch (e) {
    const detail = String(e.message || e);
    console.error("[feedback]", detail.slice(0, 300)); // tanpa isi pesan user
    if (/ngaji_feedback/.test(detail) && /(does not exist|not found|schema cache|PGRST205|42P01)/i.test(detail)) {
      return json(res, 503, { error: "Kotak masukan belum aktif, coba lagi nanti ya." });
    }
    return json(res, 502, { error: "Masukan belum terkirim, coba lagi sebentar lagi ya." });
  }
}

module.exports = handler;
module.exports._test = { validate, rateLimited, CATEGORIES, MAX_MESSAGE, hits,
  ADMIN_EMAILS, STATUSES, isAdminEmail };
