const { aiHandler } = require("../_lib");
// body: {mode:"iqro"|"surah", target:"teks target", audioBase64:"", mimeType:"audio/wav"}
// Frontend mengubah rekaman HP (webm/mp4) menjadi WAV 16kHz sebelum kirim,
// karena Gemini AI Studio resmi hanya menerima wav/mp3/aiff/aac/ogg/flac.
const MIME_OK = {
  "audio/wav": "audio/wav", "audio/x-wav": "audio/wav", "audio/wave": "audio/wav",
  "audio/mp3": "audio/mp3", "audio/mpeg": "audio/mp3",
  "audio/aiff": "audio/aiff", "audio/x-aiff": "audio/aiff",
  "audio/aac": "audio/aac", "audio/x-aac": "audio/aac",
  "audio/ogg": "audio/ogg", "audio/flac": "audio/flac",
  // Format asli HP diteruskan apa adanya hanya bila konversi WAV di HP gagal;
  // sebagian model menerimanya, bila ditolak error-nya tampil spesifik.
  "audio/mp4": "audio/mp4", "audio/x-m4a": "audio/mp4", "audio/m4a": "audio/mp4",
  "audio/webm": "audio/webm",
};
function checkAudio(b) {
  const data = String(b.audioBase64 || "");
  if (data.length < 2000) return "Rekaman terlalu pendek/kosong, coba rekam lagi lebih dekat ke mikrofon ya. Kredit AI tidak berkurang.";
  if (data.length > 4000000) return "Rekaman terlalu panjang, maksimal 20 detik ya. Kredit AI tidak berkurang.";
  if (!MIME_OK[String(b.mimeType || "").toLowerCase()]) return "Format rekaman tidak dikenali, coba rekam ulang ya. Kredit AI tidak berkurang.";
  return "";
}
module.exports = aiHandler({ cost: b => b.mode === "surah" ? 2 : 1, txType: "ai_recitation", description: "Setoran Suara AI",
  check: checkAudio,
  build: b => [{ text: `Kamu Ustaz AI ramah anak. Dengarkan rekaman bacaan anak dan nilai terhadap target "${String(b.target||"").slice(0,300)}" secara lembut dan jujur. Bila rekaman kosong/tidak terdengar bacaan, beri stars 1 dan tip untuk rekam lebih dekat. Balas HANYA JSON: {"stars":1,"praise":"pujian singkat bahasa Indonesia","tip":"satu tips perbaikan singkat","passed":false} stars bilangan bulat 1-3, passed true hanya bila bacaan sudah benar.` },
    { inlineData: { mimeType: MIME_OK[String(b.mimeType || "").toLowerCase()] || "audio/wav", data: String(b.audioBase64 || "") } }],
  validate: r => [1,2,3].includes(Number(r.stars)) });
