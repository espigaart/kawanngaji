// Kritik, Saran & Laporan Bug KawanNgaji.
// POST /api/feedback { category, message, email?, page_url?, website? }
// Tamu boleh kirim; bila ada token sesi yang valid, user_id dicatat.
// Simpan ke public.ngaji_feedback lewat service_role (RLS tanpa policy:
// browser tidak bisa baca/tulis tabel ini langsung).
// Tabel dibuat dengan schema-feedback.sql — sebelum itu endpoint
// menjawab 503 jujur, bukan pura-pura terkirim.
const crypto = require("crypto");
const { env, json, service, SUPABASE_URL } = require("./_lib");

const CATEGORIES = ["kritik", "saran", "laporan_bug", "lainnya"];
const MAX_MESSAGE = 1000;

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
module.exports._test = { validate, rateLimited, CATEGORIES, MAX_MESSAGE, hits };
