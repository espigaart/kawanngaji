const { aiHandler, text } = require("../_lib");
module.exports = aiHandler({ cost: 1, txType: "ai_quiz", description: "Renew Soal AI",
  build: b => text(`Buat 5 soal pilihan ganda ramah anak 4-10 tahun topik ${b.topic||"hijaiyah"} (harakat|tajwid|hijaiyah|sirah). Hindari soal ini: ${JSON.stringify(b.previousQuestions||[])}. JSON ketat: {"questions":[{"question":"","options":["","",""],"answer":"","explanation":""}]} tepat 5, answer salah satu options, huruf Arab berharakat bila relevan.`),
  validate: r => Array.isArray(r.questions) && r.questions.length === 5 && r.questions.every(q => q.options?.length === 3 && q.options.includes(q.answer)) });
