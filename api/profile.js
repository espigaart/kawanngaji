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
  const cols = "user_id,display_name,child_name";
  const rows = await service(`/rest/v1/ngaji_profiles?select=${cols}&${eq("user_id", userId)}`);
  if (rows && rows[0]) return rows[0];
  try {
    const created = await service("/rest/v1/ngaji_profiles", {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({ user_id: userId }),
    });
    return (created && created[0]) || { user_id: userId, display_name: null, child_name: null };
  } catch (e) {
    // Balapan insert akun yang sama: barisnya sudah ada, itu cukup.
    const again = await service(`/rest/v1/ngaji_profiles?select=${cols}&${eq("user_id", userId)}`);
    if (!again || !again[0]) throw e;
    return again[0];
  }
}

const cleanName = (v) => {
  const t = String(v == null ? "" : v).trim().slice(0, 60);
  return t || null;
};

async function updateProfile(userId, body) {
  const rows = await service(`/rest/v1/ngaji_profiles?${eq("user_id", userId)}`, {
    method: "PATCH",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify({
      display_name: cleanName(body.display_name),
      child_name: cleanName(body.child_name),
      updated_at: new Date().toISOString(),
    }),
  });
  if (!rows || !rows[0]) throw new Error("Profil tidak ditemukan.");
  return rows[0];
}

// Riwayat belajar anak di child_profiles (user_id PK, last_activity jsonb,
// learning_history jsonb). Tabel dibuat terpisah; bila belum ada, riwayat
// dikembalikan null dan profil/saldo tetap jalan seperti biasa.
const ACTIVITY_TYPES = ["iqro", "juz", "sirah"];
function cleanActivity(v) {
  if (!v || typeof v !== "object" || !ACTIVITY_TYPES.includes(v.type)) return null;
  const id = String(v.id == null ? "" : v.id).trim().slice(0, 80);
  if (!id) return null;
  const step = Math.floor(Number(v.stepIndex) || 0);
  const updated = Math.floor(Number(v.updatedAt) || 0);
  return {
    type: v.type,
    id,
    title: String(v.title || "").slice(0, 120),
    subtitle: String(v.subtitle || "").slice(0, 120),
    stepIndex: Math.min(1000, Math.max(0, step)),
    updatedAt: updated > 0 ? updated : Date.now(),
  };
}
function cleanHistory(v) {
  if (!Array.isArray(v)) return [];
  const byKey = {};
  v.map(cleanActivity).filter(Boolean).forEach((a) => {
    const k = a.type + ":" + a.id;
    if (!byKey[k] || a.updatedAt > byKey[k].updatedAt) byKey[k] = a;
  });
  return Object.values(byKey).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 20);
}
async function getHistory(userId) {
  try {
    const rows = await service(
      `/rest/v1/child_profiles?select=last_activity,learning_history&${eq("user_id", userId)}`
    );
    if (!rows || !rows[0]) return null;
    return {
      last_activity: cleanActivity(rows[0].last_activity),
      learning_history: cleanHistory(rows[0].learning_history),
    };
  } catch (e) { return null; }
}
async function syncHistory(userId, body) {
  const last = cleanActivity(body.last_activity);
  const history = cleanHistory(body.learning_history);
  try {
    const rows = await service("/rest/v1/child_profiles?on_conflict=user_id", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=representation" },
      body: JSON.stringify({ user_id: userId, last_activity: last, learning_history: history }),
    });
    const row = (rows && rows[0]) || {};
    return {
      synced: true,
      history: {
        last_activity: cleanActivity(row.last_activity) || last,
        learning_history: cleanHistory(row.learning_history).length
          ? cleanHistory(row.learning_history) : history,
      },
    };
  } catch (e) {
    return { synced: false, history: null };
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
        amount: 5,
        tx_type: "welcome_bonus",
        description: "Bonus 5 kredit AI untuk pengguna baru KawanNgaji",
        balance_after: 5,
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
    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
    let profile = await ensureProfile(user.id);
    if (body.action === "update") profile = await updateProfile(user.id, body);
    let history = null;
    let historySynced = null;
    if (body.action === "history" || body.action === "sync") {
      const out = await syncHistory(user.id, body);
      history = out.history;
      historySynced = out.synced;
    } else {
      history = await getHistory(user.id);
    }
    const balance = await ensureWallet(user.id);
    // Riwayat pembelian (top-up Saweria saja, bukan bonus/pemakaian).
    // Gagal ambil riwayat tidak menggagalkan saldo/kode.
    let purchases = [];
    try {
      const rows = await service(
        `/rest/v1/ngaji_token_transactions?select=amount,description,created_at&user_id=eq.${encodeURIComponent(user.id)}&tx_type=eq.saweria_topup&order=created_at.desc`
      );
      const price = { 15: 10000, 45: 25000, 100: 50000 };
      purchases = (rows || []).map((t) => {
        const ref = ((String(t.description || "").match(/\[ref:([^\]]+)\]/) || [null, ""])[1] || "");
        return {
          package_name: "Top-up Kredit AI Saweria",
          tokens: Number(t.amount || 0),
          amount_idr: price[Number(t.amount)] || null,
          ref: ref ? ref.slice(-8) : "",
          created_at: t.created_at || null,
          status: "Berhasil",
        };
      });
    } catch (e) { purchases = []; }
    return json(res, 200, {
      balance,
      topup_code: topupCode(user.id),
      purchases,
      email: user.email || null,
      profile: {
        display_name: profile.display_name || null,
        child_name: profile.child_name || null,
      },
      history,
      history_synced: historySynced,
    });
  } catch (e) {
    return json(res, 502, { error: "Profil belum bisa dimuat, coba lagi ya.", detail: String(e.message || e) });
  }
};
