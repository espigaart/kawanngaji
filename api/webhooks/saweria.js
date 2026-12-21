// Webhook Saweria -> kredit AI KawanNgaji.
//
// Kode top-up di pesan Saweria (NGAJI-XXXXXX) diturunkan tetap dari user_id
// (lihat topupCode di _lib.js) karena ngaji_profiles live tidak punya kolom
// topup_code. Webhook mencocokkan kode itu ke daftar dompet
// ngaji_token_wallets, lalu menambah saldo user yang cocok.
//
// Signature: HMAC-SHA256 dari RAW body persis seperti dikirim Saweria,
// memakai SAWERIA_STREAM_KEY, header saweria-callback-signature. Body TIDAK
// boleh di-parse lalu di-stringify ulang (urutan kunci/format angka bisa
// berubah -> signature meleset -> 401), jadi bodyParser Vercel dimatikan
// dan stream dibaca mentah.
//
// Schema live ngaji_token_transactions: id,user_id,amount,tx_type,
// description,balance_after,created_at (tidak ada delta/external_ref).
// Idempoten: ref transaksi Saweria ditulis di description sebagai
// [ref:<id>]; kiriman ulang dengan ref sama dijawab duplicate tanpa dobel.
const crypto = require("crypto");
const { json, service, env, topupCode } = require("../_lib");
const PACKS = { 10000: 15, 25000: 45, 50000: 100 };

async function readRawBody(req) {
  if (Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === "string") return Buffer.from(req.body);
  const chunks = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}

async function findWalletByCode(code) {
  const wallets = await service("/rest/v1/ngaji_token_wallets?select=user_id,balance&limit=1000");
  return (wallets || []).find(w => topupCode(w.user_id) === code) || null;
}

const log = (status, extra) => console.log("[saweria-webhook]", JSON.stringify({ status, ...extra }));

async function handler(req, res) {
  if (req.method !== "POST") return json(res, 405, { error: "POST saja." });
  const key = env("SAWERIA_STREAM_KEY");
  if (!key) { log("no_key", {}); return json(res, 503, { error: "Webhook belum aktif: SAWERIA_STREAM_KEY belum dipasang." }); }
  let raw;
  try { raw = await readRawBody(req); }
  catch (e) { log("read_error", { error: String(e.message || e) }); return json(res, 400, { error: "Body tidak terbaca." }); }
  const sig = String(req.headers["saweria-callback-signature"] || "").trim().toLowerCase();
  const expected = crypto.createHmac("sha256", key).update(raw).digest("hex");
  const ok = sig.length === expected.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
  if (!ok) {
    log("bad_signature", { sig_len: sig.length, body_len: raw.length });
    return json(res, 401, { error: "Signature tidak valid." });
  }
  try {
    const b = JSON.parse(raw.toString("utf8") || "{}");
    const amount = Number(b.amount_raw || b.amount || 0);
    const tokens = PACKS[amount] || 0;
    const code = ((String(b.message || "").match(/NGAJI-[A-Z0-9]{6}/i) || [null])[0] || "").toUpperCase();
    if (!tokens || !code) { log("ignored", { amount, code: code || null }); return json(res, 200, { ok: true, ignored: true }); }
    const wallet = await findWalletByCode(code);
    if (!wallet) { log("unmatched", { amount, code }); return json(res, 200, { ok: true, unmatched: true }); }
    // Ref idempoten: id transaksi Saweria; bila payload tidak membawanya,
    // pakai hash raw body agar kiriman ulang payload sama tetap duplicate.
    const txId = String(b.id || b.transaction_id || "") ||
      "sha256:" + crypto.createHash("sha256").update(raw).digest("hex").slice(0, 32);
    const refTag = "[ref:" + txId + "]";
    const dup = await service(
      "/rest/v1/ngaji_token_transactions?select=id&tx_type=eq.saweria_topup&description=ilike." +
      encodeURIComponent("*" + refTag + "*")
    );
    if (dup && dup[0]) { log("duplicate", { amount, code, tokens }); return json(res, 200, { ok: true, duplicate: true }); }
    const oldBalance = Number(wallet.balance || 0);
    const newBalance = oldBalance + tokens;
    // PATCH bersyarat saldo lama: kiriman bersamaan hanya satu yang menang,
    // yang kalah dapat 0 baris -> 502 agar Saweria kirim ulang, lalu kena
    // duplicate. PATCH 0 baris tidak pernah dijawab 200.
    const updated = await service(
      "/rest/v1/ngaji_token_wallets?user_id=eq." + encodeURIComponent(wallet.user_id) +
      "&balance=eq." + oldBalance,
      {
        method: "PATCH",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({ balance: newBalance }),
      }
    );
    if (!updated || !updated[0]) {
      log("patch_conflict", { amount, code, tokens });
      return json(res, 502, { error: "Saldo berubah bersamaan, kirim ulang webhook." });
    }
    try {
      await service("/rest/v1/ngaji_token_transactions", {
        method: "POST",
        body: JSON.stringify({
          user_id: wallet.user_id,
          amount: tokens,
          tx_type: "saweria_topup",
          description: "Top-up Saweria Rp" + amount + " = " + tokens + " token " + refTag,
          balance_after: newBalance,
        }),
      });
    } catch (e) {
      // Ledger gagal setelah saldo naik: kembalikan saldo (bersyarat nilai
      // baru) supaya kiriman ulang bisa memproses bersih, lalu 502.
      await service(
        "/rest/v1/ngaji_token_wallets?user_id=eq." + encodeURIComponent(wallet.user_id) +
        "&balance=eq." + newBalance,
        { method: "PATCH", body: JSON.stringify({ balance: oldBalance }) }
      ).catch(rb => log("rollback_failed", { error: String(rb.message || rb) }));
      throw e;
    }
    log("credited", { amount, code, tokens, balance: newBalance });
    return json(res, 200, { ok: true, tokens, balance: newBalance });
  } catch (e) {
    log("error", { error: String(e.message || e) });
    return json(res, 502, { error: String(e.message || e) });
  }
}

module.exports = handler;
// Raw body wajib untuk HMAC Saweria: jangan biarkan Vercel parse duluan.
module.exports.config = { api: { bodyParser: false } };
