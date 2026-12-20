const { aiHandler, text } = require("../_lib");
module.exports = aiHandler({ cost: 1, txType: "ai_ask", description: "Tanya Ustaz AI",
  build: b => text(`Jawab singkat maks 2-3 paragraf hangat, ramah anak & orang tua, ajaran Islam moderat, bahasa Indonesia sederhana. Pertanyaan: ${String(b.question||"").slice(0,500)} JSON: {"answer":""}`),
  validate: r => typeof r.answer === "string" && r.answer.length > 10 });
