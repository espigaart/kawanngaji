const { aiHandler } = require("../_lib");
// body: {mode:"iqro"|"surah", target:"teks target", audioBase64:"", mimeType:"audio/webm"}
module.exports = aiHandler({ cost: b => b.mode === "surah" ? 2 : 1, txType: "ai_recitation", description: "Setoran Suara AI",
  build: b => [{ text: `Nilai bacaan anak terhadap target "${String(b.target||"").slice(0,300)}" secara lembut. JSON: {"stars":1,"praise":"","tip":"","passed":false} stars 1-3.` },
    { inlineData: { mimeType: b.mimeType || "audio/webm", data: String(b.audioBase64 || "") } }],
  validate: r => [1,2,3].includes(r.stars) && typeof r.praise === "string" });
