// GET /api/config — status backend untuk frontend (tanpa secret).
// Hanya nilai publik (URL Supabase, anon/publishable key, URL Saweria)
// + boolean kelengkapan env. Service role / Gemini / stream key TIDAK dikirim.
const { env, json, configured } = require("./_lib");
module.exports = (req, res) => {
  if (req.method !== "GET") return json(res, 405, { error: "GET saja." });
  const saweriaUrl = env("NEXT_PUBLIC_SAWERIA_URL") || "https://saweria.co/EspigArtStudio";
  const webhookReady = !!env("SAWERIA_STREAM_KEY");
  const aiReady = configured();
  res.setHeader("Cache-Control", "no-store");
  return json(res, 200, {
    backendReady: aiReady && webhookReady,
    aiReady,
    webhookReady,
    supabaseUrl: env("NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_URL"),
    supabaseAnonKey: env("NEXT_PUBLIC_SUPABASE_ANON_KEY", "SUPABASE_ANON_KEY"),
    saweriaUrl,
  });
};
