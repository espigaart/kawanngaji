// Profil KawanNgaji: pastikan profil + dompet + kode top-up akun login ada,
// lalu kembalikan saldo dan kode top-upnya.
//
// Dibuat langsung di server (service_role) lewat tabel ngaji_profiles dan
// ngaji_token_wallets. JANGAN panggil RPC ngaji_handle_new_user: fungsi itu
// di Supabase live adalah trigger (RETURNS trigger, tanpa argumen), bukan
// fungsi yang bisa dipanggil PostgREST, jadi /rest/v1/rpc/... selalu gagal
// dan modal Kredit menampilkan "Gagal dimuat".
// Idempoten: profil/dompet yang sudah ada dipakai apa adanya, bonus 5 kredit
// hanya diberikan saat dompet pertama kali dibuat.
const crypto = require("crypto");
const { json, requireUser, service } = require("./_lib");

const eq = (col, val) => `${col}=eq.${encodeURIComponent(val)}`;

async function getProfile(userId) {
  const rows = await service(`/rest/v1/ngaji_profiles?select=id,topup_code&${eq("id", userId)}`);
  return rows && rows[0] ? rows[0] : null;
}

async function getWallet(userId) {
  const rows = await service(`/rest/v1/ngaji_token_wallets?select=balance&${eq("user_id", userId)}`);
  return rows && rows[0] ? rows[0] : null;
}

function newTopupCode() {
  // 6 karakter heksadesimal huruf besar: cocok dengan regex webhook Saweria
  // /NGAJI-[A-Z0-9]{4,6}/ dan jauh lebih kecil peluang tabrakannya dari 4.
  return "NGAJI-" + crypto.randomBytes(3).toString("hex").toUpperCase();
}

async function createProfile(user) {
  const meta = user.user_metadata || {};
  // Ulangi hanya bila kode tabrakan / balapan insert akun yang sama;
  // setiap percobaan memakai kode baru, lalu profil dibaca ulang.
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const rows = await service("/rest/v1/ngaji_profiles", {
        method: "POST",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({
          id: user.id,
          email: user.email || null,
          full_name: meta.full_name || meta.name || "Orang Tua",
          topup_code: newTopupCode(),
        }),
      });
      if (rows && rows[0] && rows[0].topup_code) return rows[0];
    } catch (e) {
      const existing = await getProfile(user.id);
      if (existing && existing.topup_code) return existing;
      if (attempt === 4) throw e;
    }
  }
  return getProfile(user.id);
}

async function ensureWallet(userId) {
  const wallet = await getWallet(userId);
  if (wallet) return wallet.balance;
  try {
    const rows = await service("/rest/v1/ngaji_token_wallets", {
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
    return rows && rows[0] ? rows[0].balance : 5;
  } catch (e) {
    const again = await getWallet(userId);
    if (again) return again.balance;
    throw e;
  }
}

module.exports = async (req, res) => {
  if (req.method !== "POST") return json(res, 405, { error: "POST saja." });
  try {
    const user = await requireUser(req, res);
    if (!user) return;
    const profile = (await getProfile(user.id)) || (await createProfile(user));
    if (!profile || !profile.topup_code) {
      return json(res, 502, { error: "Kode top-up belum bisa dibuat, coba lagi ya." });
    }
    const balance = await ensureWallet(user.id);
    return json(res, 200, { balance, topup_code: profile.topup_code });
  } catch (e) {
    return json(res, 502, { error: "Profil belum bisa dimuat, coba lagi ya.", detail: String(e.message || e) });
  }
};
