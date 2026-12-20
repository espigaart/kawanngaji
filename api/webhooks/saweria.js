// Webhook Saweria -> kredit AI. BELUM LIVE: butuh SAWERIA_STREAM_KEY di Vercel
// + URL webhook didaftarkan di dashboard Saweria + schema dijalankan.
// CATATAN: verifikasi format signature Saweria terhadap dokumentasi resmi
// sebelum go-live (HMAC-SHA256 hex atas raw body di bawah ini asumsi umum).
const crypto = require("crypto");
const { json, service, env } = require("../_lib");
const PACKS = { 10000: 15, 25000: 45, 50000: 100 };
module.exports = async (req, res) => {
  if (req.method !== "POST") return json(res, 405, { error: "POST saja." });
  const key = env("SAWERIA_STREAM_KEY");
  if (!key) return json(res, 503, { error: "Webhook belum aktif: SAWERIA_STREAM_KEY belum dipasang." });
  const raw = typeof req.body === "string" ? req.body : JSON.stringify(req.body || {});
  const sig = String(req.headers["saweria-callback-signature"] || "");
  const expected = crypto.createHmac("sha256", key).update(raw).digest("hex");
  const ok = sig.length === expected.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
  if (!ok) return json(res, 401, { error: "Signature tidak valid." });
  try {
    const b = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
    const amount = Number(b.amount_raw || b.amount || 0);
    const tokens = PACKS[amount] || 0;
    const message = String(b.message || "");
    const code = (message.match(/NGAJI-[A-Z0-9]{4,6}/i) || [null])[0];
    const result = await service("/rest/v1/rpc/ngaji_credit_ai_token_from_saweria", {
      method: "POST",
      body: JSON.stringify({
        p_saweria_tx_id: String(b.id || b.transaction_id || ""),
        p_amount_raw: amount, p_email: b.donator_email || b.email || null,
        p_topup_code: code, p_tokens: tokens, p_raw: b,
      }),
    });
    return json(res, 200, { ok: true, result });
  } catch (e) { return json(res, 502, { error: String(e.message || e) }); }
};
