// KawanNgaji backend helpers (Vercel serverless, CommonJS, tanpa dependency).
// BELUM LIVE: butuh env di Vercel + schema-ngaji.sql dijalankan di Supabase.
// Env: NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY,
//      SUPABASE_SERVICE_ROLE_KEY, GEMINI_API_KEY,
//      NEXT_PUBLIC_SAWERIA_URL, SAWERIA_STREAM_KEY
const env = (...names) => { for (const n of names) if (process.env[n]) return process.env[n]; return ""; };
const SUPABASE_URL = () => env("NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_URL").replace(/\/$/, "");
const ANON_KEY = () => env("NEXT_PUBLIC_SUPABASE_ANON_KEY", "SUPABASE_ANON_KEY");
const SERVICE_KEY = () => env("SUPABASE_SERVICE_ROLE_KEY");
const GEMINI_KEY = () => env("GEMINI_API_KEY");
const GEMINI_MODEL = () => env("GEMINI_MODEL") || "gemini-3.5-flash-lite";

function json(res, status, body) { res.status(status).json(body); }
function configured() { return !!(SUPABASE_URL() && ANON_KEY() && SERVICE_KEY() && GEMINI_KEY()); }

async function requireUser(req, res) {
  if (!configured()) { json(res, 503, { error: "Fitur AI belum aktif, coba lagi nanti ya." }); return null; }
  const auth = req.headers.authorization || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!token) { json(res, 401, { error: "Masuk akun orang tua dulu ya.", action: "login" }); return null; }
  const r = await fetch(`${SUPABASE_URL()}/auth/v1/user`, { headers: { apikey: ANON_KEY(), Authorization: `Bearer ${token}` } });
  if (!r.ok) { json(res, 401, { error: "Sesi berakhir, masuk lagi ya.", action: "login" }); return null; }
  return r.json();
}
async function service(path, opts = {}) {
  const r = await fetch(`${SUPABASE_URL()}${path}`, {
    ...opts,
    headers: { apikey: SERVICE_KEY(), Authorization: `Bearer ${SERVICE_KEY()}`, "Content-Type": "application/json", ...(opts.headers || {}) },
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.message || data.hint || `Supabase ${r.status}`);
  return data;
}
async function balance(userId) {
  const rows = await service(`/rest/v1/ngaji_token_wallets?select=balance&user_id=eq.${encodeURIComponent(userId)}`);
  return rows && rows[0] ? rows[0].balance : null;
}
// --- Anti-bobol biaya AI (P0 jualan) ---
// Token DIRESERVASI atomik SEBELUM Gemini dipanggil: PATCH saldo bersyarat
// nilai lama (compare-and-swap) — request paralel saldo 1 hanya satu yang
// menang, sisanya 402 tanpa pernah memanggil Gemini. Gagal sesudah reservasi
// (Gemini/validasi/after) -> refund otomatis CAS + ledger. Tidak memakai RPC
// ngaji_deduct_ai_token lagi: bentuk balasan RPC live tidak pasti dan hasil
// potongnya dulu tidak dicek, jadi hasil AI bisa keluar tanpa token terpotong.
// Ledger live: amount, tx_type, description, balance_after.
const crypto = require("crypto");
async function casBalance(userId, delta) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const bal = await balance(userId);
    if (bal === null) return { ok: false, balance: null };
    const next = Number(bal) + delta;
    if (next < 0) return { ok: false, balance: Number(bal) };
    const rows = await service(
      "/rest/v1/ngaji_token_wallets?user_id=eq." + encodeURIComponent(userId) +
      "&balance=eq." + Number(bal),
      { method: "PATCH", headers: { Prefer: "return=representation" },
        body: JSON.stringify({ balance: next }) });
    if (rows && rows[0]) return { ok: true, balance: next };
    // saldo berubah bersamaan: baca ulang dan coba lagi
  }
  return { ok: false, balance: await balance(userId), conflict: true };
}
async function ledger(userId, amount, txType, description, balanceAfter) {
  await service("/rest/v1/ngaji_token_transactions", {
    method: "POST", headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ user_id: userId, amount, tx_type: txType,
      description, balance_after: balanceAfter }),
  });
}
// Reservasi: potong dulu + catat ledger. Ledger gagal -> saldo dikembalikan.
async function reserve(user, cost, txType, description) {
  const ref = "ai-" + crypto.randomUUID();
  const r = await casBalance(user.id, -cost);
  if (!r.ok) return { ok: false, balance: r.balance, conflict: r.conflict };
  try {
    await ledger(user.id, -cost, txType, description + " [ref:" + ref + "]", r.balance);
  } catch (e) {
    await casBalance(user.id, cost).catch(() => {});
    throw e;
  }
  return { ok: true, balance: r.balance, ref };
}
async function refund(user, cost, txType, description, ref) {
  const r = await casBalance(user.id, cost);
  if (!r.ok) throw new Error("refund CAS gagal");
  await ledger(user.id, cost, txType,
    "Refund " + description + " (AI gagal, token kembali) [ref:" + ref + "]", r.balance);
  return r.balance;
}
// Rate limit per user di memori instance: 10 request AI / menit.
// Rem kasar anti-bobol; reservasi atomik tetap penjaga utamanya.
const AI_WINDOW_MS = 60 * 1000, AI_MAX_PER_MIN = 10, aiHits = new Map();
function aiRateLimited(userId, now) {
  const list = (aiHits.get(userId) || []).filter(t => now - t < AI_WINDOW_MS);
  if (list.length >= AI_MAX_PER_MIN) { aiHits.set(userId, list); return true; }
  list.push(now); aiHits.set(userId, list);
  if (aiHits.size > 5000) for (const [k, v] of aiHits)
    if (!v.length || now - v[v.length - 1] >= AI_WINDOW_MS) aiHits.delete(k);
  return false;
}
// Batasi input sebelum masuk prompt: string umum maks 2000 char, array maks
// 20 item (tiap item string maks 200), objek progress dipangkas JSON-nya di
// handler. audioBase64 dikecualikan (sudah dicek checkAudio maks 4jt char).
function capInput(body) {
  const out = {};
  for (const [k, v] of Object.entries(body || {})) {
    if (k === "audioBase64") { out[k] = String(v || ""); continue; }
    if (typeof v === "string") out[k] = v.slice(0, 2000);
    else if (Array.isArray(v)) out[k] = v.slice(0, 20).map(x =>
      typeof x === "string" ? x.slice(0, 200) : x);
    else if (v && typeof v === "object") {
      try { out[k] = JSON.parse(JSON.stringify(v).slice(0, 2000)); }
      catch (e) { out[k] = {}; }
    } else out[k] = v;
  }
  return out;
}
// Gemini REST (setara @google/genai tanpa dependency). parts: [{text}|{inlineData}]
async function geminiJson(parts, maxOutputTokens) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 25000);
  let r;
  try {
    r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL()}:generateContent`, {
      method: "POST", signal: ctrl.signal,
      headers: { "Content-Type": "application/json", "x-goog-api-key": GEMINI_KEY() },
      body: JSON.stringify({ contents: [{ parts }], generationConfig: {
        responseMimeType: "application/json", temperature: 0.7,
        maxOutputTokens: maxOutputTokens || 1024 } }),
    });
  } catch (e) {
    if (e && e.name === "AbortError") throw new Error("Gemini timeout 25 detik");
    throw e;
  } finally { clearTimeout(timer); }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((data.error && data.error.message) || `Gemini ${r.status}`);
  const cand = (data.candidates || [])[0];
  const text = ((cand || {}).content || {}).parts?.map(p => p.text || "").join("") || "";
  if (!text) throw new Error("AI tidak memberi jawaban" + (cand && cand.finishReason ? " (" + cand.finishReason + ")" : "") + ", coba lagi ya.");
  try { return JSON.parse(text); }
  catch (e) {
    const m = text.match(/\{[\s\S]*\}/); // buang pagar ```json bila model menambahkannya
    if (m) return JSON.parse(m[0]);
    throw new Error("Jawaban AI belum rapi, coba lagi ya.");
  } // throw -> token tidak dipotong
}
// Handler AI standar: auth -> rate limit -> cek input -> RESERVASI token
// atomik -> Gemini -> validasi -> hasil. Gagal di tengah -> refund otomatis,
// jadi token hanya benar-benar terpotong bila hasil valid keluar.
function aiHandler({ cost, txType, description, build, validate, after, check, maxOutputTokens }) {
  return async (req, res) => {
    if (req.method !== "POST") return json(res, 405, { error: "POST saja." });
    let user = null, reserved = null, c = 0;
    try {
      user = await requireUser(req, res); if (!user) return;
      if (aiRateLimited(user.id, Date.now()))
        return json(res, 429, { error: "Terlalu sering memakai AI, tunggu sebentar lalu coba lagi ya. Token tidak terpotong." });
      const raw = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
      const body = capInput(raw);
      c = typeof cost === "function" ? cost(body) : cost;
      const problem = check ? check(body) : "";
      if (problem) return json(res, 400, { error: problem });
      reserved = await reserve(user, c, txType, description);
      if (!reserved.ok) {
        if (reserved.conflict)
          return json(res, 409, { error: "Saldo sedang berubah, coba lagi sebentar ya. Token tidak terpotong.", balance: reserved.balance, cost: c });
        return json(res, 402, { error: "Kredit AI tidak cukup. Top-up via Saweria ya.", action: "credits", balance: reserved.balance, cost: c });
      }
      const result = await geminiJson(build(body, user), maxOutputTokens);
      if (validate && !validate(result)) throw new Error("Hasil AI belum valid");
      if (after) await after(result, user, body);
      return json(res, 200, { result, balance: reserved.balance, cost: c });
    } catch (e) {
      console.error("[ai]", txType, String(e.message || e)); // detail teknis hanya ke log server, tanpa isi audio/data user
      if (reserved && reserved.ok && user) {
        try {
          const bal = await refund(user, c, txType, description, reserved.ref);
          return json(res, 502, { error: "Fitur AI sedang gangguan, token sudah dikembalikan. Coba lagi sebentar ya.", balance: bal, refunded: true });
        } catch (re) {
          console.error("[ai-refund]", txType, String(re.message || re));
          return json(res, 502, { error: "Fitur AI sedang gangguan. Bila token berkurang, hubungi kami lewat menu Masukan ya, akan kami kembalikan.", refunded: false });
        }
      }
      return json(res, 502, { error: "Fitur AI sedang gangguan, token tidak terpotong. Coba lagi sebentar ya." });
    }
  };
}
const text = t => [{ text: t }];
// Kode top-up unik diturunkan tetap dari user_id: tabel ngaji_profiles live
// hanya punya user_id/display/child, tidak ada kolom topup_code untuk disimpan.
// Profil menampilkan kode ini, webhook Saweria mencocokkannya kembali ke user.
const topupCode = userId => "NGAJI-" + crypto.createHash("sha256").update(String(userId)).digest("hex").slice(0, 6).toUpperCase();
module.exports = { env, json, configured, requireUser, service, balance, reserve, refund, casBalance, aiRateLimited, capInput, geminiJson, aiHandler, text, topupCode, SUPABASE_URL, SERVICE_KEY };
