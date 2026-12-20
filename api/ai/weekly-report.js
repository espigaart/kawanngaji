const { aiHandler, text } = require("../_lib");
module.exports = aiHandler({ cost: 2, txType: "ai_report", description: "Rapor Pintar AI",
  build: b => text(`Rapor ngaji anak dari progres ${JSON.stringify(b.progress||{}).slice(0,1000)}. JSON: {"summary":"","strengths":[""],"focus_next":"","seven_day_tips":["","",""]}`),
  validate: r => !!(r.summary && Array.isArray(r.seven_day_tips)) });
