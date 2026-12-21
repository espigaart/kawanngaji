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
const GEMINI_MODEL = () => env("GEMINI_MODEL") || "gemini-2.5-flash-lite";

function json(res, status, body) { res.status(status).json(body); }
function configured() { return !!(SUPABASE_URL() && ANON_KEY() && SERVICE_KEY() && GEMINI_KEY()); }

async function requireUser(req, res) {
  if (!configured()) { json(res, 503, { error: "Backend AI belum aktif: environment variables belum lengkap." }); return null; }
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
async function requireBalance(res, user, cost) {
  const bal = await balance(user.id);
  if (bal === null || bal < cost) {
    json(res, 402, { error: "Kredit AI tidak cukup. Top-up via Saweria ya.", action: "credits", balance: bal, cost });
    return false;
  }
  return true;
}
async function deduct(user, cost, txType, description) {
  return service("/rest/v1/rpc/ngaji_deduct_ai_token", {
    method: "POST",
    body: JSON.stringify({ p_user_id: user.id, p_amount: cost, p_tx_type: txType, p_description: description }),
  });
}
// Gemini REST (setara @google/genai tanpa dependency). parts: [{text}|{inlineData}]
async function geminiJson(parts) {
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL()}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": GEMINI_KEY() },
    body: JSON.stringify({ contents: [{ parts }], generationConfig: { responseMimeType: "application/json", temperature: 0.7 } }),
  });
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
// Handler AI standar: auth -> saldo -> Gemini -> validasi -> potong token.
function aiHandler({ cost, txType, description, build, validate, after, check }) {
  return async (req, res) => {
    if (req.method !== "POST") return json(res, 405, { error: "POST saja." });
    try {
      const user = await requireUser(req, res); if (!user) return;
      const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
      const c = typeof cost === "function" ? cost(body) : cost;
      const problem = check ? check(body) : "";
      if (problem) return json(res, 400, { error: problem });
      if (!(await requireBalance(res, user, c))) return;
      const result = await geminiJson(build(body, user));
      if (validate && !validate(result)) return json(res, 502, { error: "Hasil AI belum valid, token tidak terpotong. Coba lagi ya." });
      if (after) await after(result, user, body);
      const newBalance = await deduct(user, c, txType, description);
      return json(res, 200, { result, balance: newBalance, cost: c });
    } catch (e) {
      console.error("[ai]", txType, String(e.message || e)); // tanpa isi audio/data user
      return json(res, 502, { error: "Fitur AI sedang gangguan, token tidak terpotong.", detail: String(e.message || e).slice(0, 300) });
    }
  };
}
const text = t => [{ text: t }];
// Kode top-up unik diturunkan tetap dari user_id: tabel ngaji_profiles live
// hanya punya user_id/display/child, tidak ada kolom topup_code untuk disimpan.
// Profil menampilkan kode ini, webhook Saweria mencocokkannya kembali ke user.
const crypto = require("crypto");
const topupCode = userId => "NGAJI-" + crypto.createHash("sha256").update(String(userId)).digest("hex").slice(0, 6).toUpperCase();
module.exports = { env, json, configured, requireUser, service, balance, deduct, geminiJson, aiHandler, text, topupCode, SUPABASE_URL, SERVICE_KEY };
