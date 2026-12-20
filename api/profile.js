// Profil KawanNgaji: pastikan profil + dompet + kode top-up akun login ada,
// lalu kembalikan saldo dan kode top-upnya. Idempoten (RPC ngaji_handle_new_user
// hanya membuat data bila belum ada, bonus 5 kredit tidak digandakan).
const { json, requireUser, service } = require("./_lib");

module.exports = async (req, res) => {
  if (req.method !== "POST") return json(res, 405, { error: "POST saja." });
  try {
    const user = await requireUser(req, res);
    if (!user) return;
    const meta = user.user_metadata || {};
    const result = await service("/rest/v1/rpc/ngaji_handle_new_user", {
      method: "POST",
      body: JSON.stringify({
        p_user_id: user.id,
        p_email: user.email || "",
        p_full_name: meta.full_name || meta.name || null,
      }),
    });
    if (!result || !result.topup_code) {
      return json(res, 502, { error: "Kode top-up belum bisa dibuat, coba lagi ya." });
    }
    return json(res, 200, { balance: result.balance, topup_code: result.topup_code });
  } catch (e) {
    return json(res, 502, { error: "Profil belum bisa dimuat, coba lagi ya.", detail: String(e.message || e) });
  }
};
