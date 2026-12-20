const { aiHandler, text } = require("../_lib");
module.exports = aiHandler({ cost: 2, txType: "ai_certificate", description: "Sertifikat AI",
  build: b => text(`Pesan apresiasi Islami personal 2 kalimat untuk anak bernama ${String(b.childName||"Anak Hebat").slice(0,40)} lulus bab ${String(b.chapter||"").slice(0,80)}. JSON: {"message":""}`),
  validate: r => typeof r.message === "string" && r.message.length > 10 });
