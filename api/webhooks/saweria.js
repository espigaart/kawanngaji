// Webhook Saweria -> kredit AI KawanNgaji.
//
// Kode top-up di pesan Saweria (NGAJI-XXXXXX) diturunkan tetap dari user_id
// (lihat topupCode di _lib.js) karena ngaji_profiles live tidak punya kolom
// topup_code. Webhook mencocokkan kode itu ke daftar dompet
// ngaji_token_wallets, lalu menambah saldo user yang cocok.
//
// Signature resmi Saweria (saweria.co/docs/webhook): HMAC-SHA256 hex
// dengan key SAWERIA_STREAM_KEY, msg = gabungan string
// [version, id, amount_raw, donator_name, donator_email] persis urutan itu
// (amount_raw jadi string), header Saweria-Callback-Signature.
// BUKAN HMAC raw body.
//
// Schema live ngaji_token_transactions: id,user_id,amount,tx_type,
// description,balance_after,created_at (tidak ada delta/external_ref).
// Idempoten: ref transaksi Saweria ditulis di description sebagai
// [ref:<id>]; kiriman ulang dengan ref sama dijawab duplicate tanpa dobel.
const crypto = require("crypto");
const { json, service, env, topupCode } = require("../_lib");
const PACKS = { 10000: 15, 25000: 45, 50000: 100 };

async function findWalletByCode(code) {
  const wallets = await service("/rest/v1/ngaji_token_wallets?select=user_id,balance&limit=1000");
  return (wallets || []).find(w => topupCode(w.user_id) === code) || null;
}

const log = (status, extra) => console.log("[saweria-webhook]", JSON.stringify({ status, ...extra }));

// P0 jualan: pembayaran valid yang tokennya tidak masuk dicatat ke
// ngaji_topup_unmatched agar admin bisa kredit manual/refund dari web,
// bukan hilang jadi "ignored" tanpa jejak. Donasi murni (tanpa kode dan
// nominal bukan paket) tidak dicatat. Tabel belum dibuat -> hanya log,
// webhook tetap 200 agar Saweria tidak kirim ulang tanpa henti.
async function recordUnmatched(b, amount, tokens, code, reason) {
  const txId = String(b.id || b.transaction_id || "") ||
    "sha256:" + crypto.createHash("sha256")
      .update([b.version, b.id, b.amount_raw, b.donator_name, b.donator_email]
        .map(v => String(v == null ? "" : v)).join("") + "|" + String(b.message || ""))
      .digest("hex").slice(0, 32);
  try {
    await service("/rest/v1/ngaji_topup_unmatched", {
      method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=minimal" },
      body: JSON.stringify({
        saweria_ref: txId, amount_raw: amount, tokens: tokens || 0,
        code: code || null, message: String(b.message || "").slice(0, 300) || null,
        donator_name: String(b.donator_name || "").slice(0, 120) || null,
        donator_email: String(b.donator_email || "").slice(0, 254) || null,
        reason,
      }),
    });
    log("unmatched_recorded", { amount, code: code || null, reason });
  } catch (e) {
    log("unmatched_record_failed", { amount, code: code || null, reason,
      error: String(e.message || e).slice(0, 200) });
  }
}

async function handler(req, res) {
  if (req.method !== "POST") return json(res, 405, { error: "POST saja." });
  const key = env("SAWERIA_STREAM_KEY");
  if (!key) { log("no_key", {}); return json(res, 503, { error: "Webhook belum aktif: SAWERIA_STREAM_KEY belum dipasang." }); }
  let b = req.body || {};
  try { if (typeof b === "string" || Buffer.isBuffer(b)) b = JSON.parse(b.toString("utf8") || "{}"); }
  catch (e) { log("bad_json", {}); return json(res, 400, { error: "Body JSON tidak valid." }); }
  const msg = [b.version, b.id, b.amount_raw, b.donator_name, b.donator_email]
    .map(v => String(v == null ? "" : v)).join("");
  const sig = String(req.headers["saweria-callback-signature"] || "").trim().toLowerCase();
  const expected = crypto.createHmac("sha256", key).update(msg).digest("hex");
  const ok = sig.length === expected.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
  if (!ok) {
    log("bad_signature", { sig_len: sig.length, version: b.version || null, amount_raw: b.amount_raw || null });
    return json(res, 401, { error: "Signature tidak valid." });
  }
  try {
    const amount = Number(b.amount_raw || b.amount || 0);
    const tokens = PACKS[amount] || 0;
    const code = ((String(b.message || "").match(/NGAJI-[A-Z0-9]{6}/i) || [null])[0] || "").toUpperCase();
    if (!tokens || !code) {
      // Nyangkut yang wajib ditindaklanjuti: nominal paket tapi kode
      // kosong/salah, atau ada kode tapi nominal bukan paket.
      if (tokens && !code) await recordUnmatched(b, amount, tokens, code, "kode_kosong");
      else if (code && !tokens) await recordUnmatched(b, amount, 0, code, "nominal_bukan_paket");
      log("ignored", { amount, code: code || null });
      return json(res, 200, { ok: true, ignored: true });
    }
    const wallet = await findWalletByCode(code);
    if (!wallet) {
      await recordUnmatched(b, amount, tokens, code, "kode_tidak_cocok");
      log("unmatched", { amount, code });
      return json(res, 200, { ok: true, unmatched: true });
    }
    // Ref idempoten: id transaksi Saweria; bila payload tidak membawanya,
    // pakai hash msg+message agar kiriman ulang payload sama tetap duplicate.
    const txId = String(b.id || b.transaction_id || "") ||
      "sha256:" + crypto.createHash("sha256").update(msg + "|" + String(b.message || "")).digest("hex").slice(0, 32);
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
