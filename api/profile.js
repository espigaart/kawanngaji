// Profil KawanNgaji: pastikan baris profil + dompet akun login ada, lalu
// kembalikan saldo dan kode top-upnya.
//
// Tabel ngaji_profiles live hanya punya kolom user_id/display/child — TIDAK
// ada kolom topup_code, email, atau full_name. Jadi kode top-up tidak
// disimpan di tabel: kode diturunkan tetap dari user_id (lihat topupCode di
// _lib.js) dan webhook Saweria mencocokkannya kembali ke dompet user.
// JANGAN panggil RPC ngaji_handle_new_user: fungsi itu trigger, bukan RPC.
// Idempoten: profil/dompet yang sudah ada dipakai apa adanya, bonus 5 kredit
// hanya diberikan saat dompet pertama kali dibuat.
const { json, requireUser, service, topupCode } = require("./_lib");

const eq = (col, val) => `${col}=eq.${encodeURIComponent(val)}`;

async function ensureProfile(userId) {
  const rows = await service(`/rest/v1/ngaji_profiles?select=user_id&${eq("user_id", userId)}`);
  if (rows && rows[0]) return;
  try {
    await service("/rest/v1/ngaji_profiles", {
      method: "POST",
      body: JSON.stringify({ user_id: userId }),
    });
  } catch (e) {
    // Balapan insert akun yang sama: barisnya sudah ada, itu cukup.
    const again = await service(`/rest/v1/ngaji_profiles?select=user_id&${eq("user_id", userId)}`);
    if (!again || !again[0]) throw e;
  }
}

async function ensureWallet(userId) {
  const rows = await service(`/rest/v1/ngaji_token_wallets?select=balance&${eq("user_id", userId)}`);
  if (rows && rows[0]) return rows[0].balance;
  try {
    const created = await service("/rest/v1/ngaji_token_wallets", {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({ user_id: userId, balance: 5 }),
    });
    // Catat bonus sambutan; kegagalan ledger tidak menggagalkan profil.
    await service("/rest/v1/ngaji_token_transactions", {
      method: "POST",
      body: JSON.stringify({
        user_id: userId,
        delta: 5,
        tx_type: "welcome_bonus",
        description: "Bonus 5 kredit AI untuk pengguna baru KawanNgaji",
      }),
    }).catch(() => {});
    return created && created[0] ? created[0].balance : 5;
  } catch (e) {
    const again = await service(`/rest/v1/ngaji_token_wallets?select=balance&${eq("user_id", userId)}`);
    if (again && again[0]) return again[0].balance;
    throw e;
  }
}

module.exports = async (req, res) => {
  if (req.method !== "POST") return json(res, 405, { error: "POST saja." });
  try {
    const user = await requireUser(req, res);
    if (!user) return;
    await ensureProfile(user.id);
    const balance = await ensureWallet(user.id);
    return json(res, 200, { balance, topup_code: topupCode(user.id) });
  } catch (e) {
    return json(res, 502, { error: "Profil belum bisa dimuat, coba lagi ya.", detail: String(e.message || e) });
  }
};
