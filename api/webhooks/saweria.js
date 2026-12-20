// Webhook Saweria -> kredit AI KawanNgaji.
//
// Kode top-up di pesan Saweria (NGAJI-XXXXXX) diturunkan tetap dari user_id
// (lihat topupCode di _lib.js) karena ngaji_profiles live tidak punya kolom
// topup_code. Webhook mencocokkan kode itu ke daftar dompet
// ngaji_token_wallets, lalu menambah saldo user yang cocok.
// Idempoten: ledger ngaji_token_transactions memakai external_ref unik
// berisi id transaksi Saweria, jadi kiriman ulang tidak menggandakan kredit.
const crypto = require("crypto");
const { json, service, env, topupCode } = require("../_lib");
const PACKS = { 10000: 15, 25000: 45, 50000: 100 };

async function findWalletByCode(code) {
  const wallets = await service("/rest/v1/ngaji_token_wallets?select=user_id,balance&limit=1000");
  return (wallets || []).find(w => topupCode(w.user_id) === code) || null;
}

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
    const code = ((String(b.message || "").match(/NGAJI-[A-Z0-9]{6}/i) || [null])[0] || "").toUpperCase();
    if (!tokens || !code) return json(res, 200, { ok: true, ignored: true });
    const wallet = await findWalletByCode(code);
    if (!wallet) return json(res, 200, { ok: true, unmatched: true });
    const txId = String(b.id || b.transaction_id || "");
    try {
      await service("/rest/v1/ngaji_token_transactions", {
        method: "POST",
        body: JSON.stringify({
          user_id: wallet.user_id,
          delta: tokens,
          tx_type: "saweria_topup",
          description: "Top-up Saweria " + amount + " = " + tokens + " token",
          external_ref: txId || null,
        }),
      });
    } catch (e) {
      if (txId) {
        const dup = await service("/rest/v1/ngaji_token_transactions?select=id&external_ref=eq." + encodeURIComponent(txId));
        if (dup && dup[0]) return json(res, 200, { ok: true, duplicate: true });
      }
      throw e;
    }
    const updated = await service("/rest/v1/ngaji_token_wallets?user_id=eq." + encodeURIComponent(wallet.user_id), {
      method: "PATCH",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({ balance: wallet.balance + tokens }),
    });
    return json(res, 200, { ok: true, tokens, balance: updated && updated[0] ? updated[0].balance : wallet.balance + tokens });
  } catch (e) { return json(res, 502, { error: String(e.message || e) }); }
};
