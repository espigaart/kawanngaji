const { aiHandler, text, service } = require("../_lib");
module.exports = aiHandler({ cost: 2, maxOutputTokens: 2048, txType: "ai_story", description: "Refresh Cerita Sirah AI",
  build: b => text(`Cerita Sirah Nabi baru ramah anak 4-10 tahun, kisah shahih/masyhur, pilihan: ${String(b.choice||"Acak Kisah Nabi Baru").slice(0,100)}. Hindari judul: ${JSON.stringify(b.existingTitles||[])}. JSON ketat: {"prophet":"","title":"","category":"","reading_minutes":3,"cover_emoji":"🌙","paragraphs":["","","","",""],"moral":"","quiz":[{"question":"","options":["","",""],"answer":""},{"question":"","options":["","",""],"answer":""}]}`),
  validate: r => r.paragraphs?.length === 5 && r.quiz?.length === 2 && r.quiz.every(q => q.options?.includes(q.answer)),
  after: async (r, user) => { await service("/rest/v1/ngaji_ai_sirah_stories", { method: "POST", headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ user_id: user.id, prophet: r.prophet, title: r.title, category: r.category, reading_minutes: r.reading_minutes, cover_emoji: r.cover_emoji, paragraphs: r.paragraphs, moral: r.moral, quiz: r.quiz }) }); } });
