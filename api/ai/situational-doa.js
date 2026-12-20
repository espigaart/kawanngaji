const { aiHandler, text } = require("../_lib");
module.exports = aiHandler({ cost: 1, txType: "ai_doa", description: "Doa Situasional AI",
  build: b => text(`Doa & adab anak untuk situasi: ${String(b.situation||"sebelum tidur").slice(0,200)}. JSON ketat: {"title":"","arabic":"berharakat","latin":"","meaning":"","mini_story_2_sentences":"tepat 2 kalimat"}`),
  validate: r => !!(r.title && r.arabic && r.latin && r.meaning && r.mini_story_2_sentences) });
