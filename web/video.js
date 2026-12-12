/* "Kunlik video": short real English videos and podcasts for an engineer who speaks at work and travels.
   Only YouTube searches are stored (q); the server finds an embeddable video for each (cached 30 days).
   Every day one item per category; after watching, the learner says what it was about (speaking). */
const QumriVideo = {
  cats: {
    work:   { ic:'🏗', t:"Ish va muhandislik" },
    travel: { ic:'✈️', t:'Sayohat' },
    pod:    { ic:'🎧', t:'Podkast (6 daqiqa)' }
  },
  items: [
    ['work','A2','How bridges are built', 'How are bridges built explained simply'],
    ['work','B1','How a skyscraper is built', 'how skyscrapers are built construction explained'],
    ['work','A2','Construction site safety', 'construction site safety rules English vocabulary'],
    ['work','B1','How concrete works', 'how does concrete work explained'],
    ['work','B1','Tunnels under the city', 'how tunnels are built explained'],
    ['work','A2','Job interview in English', 'job interview English conversation practice'],
    ['work','B1','Meetings in English', 'business English meeting phrases conversation'],
    ['work','A2','Phone calls at work', 'business English telephone call conversation'],
    ['work','B1','Giving a presentation', 'how to give a presentation in English useful phrases'],
    ['work','B1','Writing work emails', 'business English emails useful phrases'],
    ['work','B1','How electricity reaches your home', 'how does the power grid work explained'],
    ['work','B1','How water gets to your tap', 'how does water supply system work explained'],
    ['work','B2','Why buildings fall down', 'why do buildings collapse engineering explained'],
    ['work','B1','How roads are made', 'how are roads built asphalt explained'],
    ['work','B1','Talking about a project delay', 'business English explaining delays to a client'],
    ['work','A2','Small talk with colleagues', 'English small talk at work conversation'],
    ['work','B2','Negotiating in English', 'business English negotiation phrases conversation'],
    ['work','B1','How a dam works', 'how does a dam work hydroelectric explained'],
    ['work','B1','How cranes are built', 'how tower cranes are assembled explained'],
    ['work','B2','Engineering mistakes', 'famous engineering failures explained'],
    ['travel','A2','At the airport', 'English at the airport check-in conversation'],
    ['travel','A2','At the hotel', 'English hotel check in conversation'],
    ['travel','A2','In a restaurant', 'ordering food in a restaurant English conversation'],
    ['travel','A2','Asking for directions', 'asking for directions in English conversation'],
    ['travel','A2','Taking a taxi', 'English conversation taking a taxi'],
    ['travel','A2','Shopping', 'English shopping conversation practice'],
    ['travel','B1','At the doctor', 'English at the doctor conversation'],
    ['travel','A2','Passport control', 'English immigration passport control conversation'],
    ['travel','B1','Lost luggage', 'English lost luggage airport conversation'],
    ['travel','A2','Booking a ticket', 'English buying a train ticket conversation'],
    ['travel','B1','Problems at the hotel', 'English complaining at a hotel conversation'],
    ['travel','A2','At the café', 'ordering coffee in English conversation'],
    ['pod','A2','Phone habits', 'BBC 6 Minute English smartphones'],
    ['pod','B1','Work from home', 'BBC 6 Minute English working from home'],
    ['pod','B1','Sleep', 'BBC 6 Minute English sleep'],
    ['pod','B1','Coffee', 'BBC 6 Minute English coffee'],
    ['pod','B1','Robots and jobs', 'BBC 6 Minute English robots jobs'],
    ['pod','B1','Stress at work', 'BBC 6 Minute English stress'],
    ['pod','B1','Cities of the future', 'BBC 6 Minute English cities future'],
    ['pod','B1','Learning a language', 'BBC 6 Minute English learning a language'],
    ['pod','B1','Happiness', 'BBC 6 Minute English happiness'],
    ['pod','B1','Travel', 'BBC 6 Minute English travel tourism'],
    ['pod','B1','Healthy food', 'BBC 6 Minute English healthy food'],
    ['pod','B1','Electric cars', 'BBC 6 Minute English electric cars'],
    ['pod','B1','Being on time', 'BBC 6 Minute English being late'],
    ['pod','B1','Friendship', 'BBC 6 Minute English friendship'],
    ['pod','B2','Artificial intelligence', 'BBC 6 Minute English artificial intelligence'],
    ['pod','B1','Money', 'BBC 6 Minute English money saving']
  ].map(([c, lv, t, q], i) => ({ id: 'v' + i, c, lv, t, q })),
  /* questions to answer out loud after watching (the AI hears the answer, not the video) */
  asks: [
    ['In two or three sentences, what was the video about?', "2-3 gap bilan: video nima haqida edi?"],
    ['What new word or phrase did you hear? Use it in your own sentence.', "Qanday yangi so'z yoki ibora eshitdingiz? Uni o'z gapingizda ishlating."],
    ['Is this useful for your work or travel? Why?', "Bu ishingiz yoki sayohatingiz uchun foydalimi? Nega?"]
  ]
};
/* the item of the day for a category: changes every day, the same all day */
QumriVideo.today = function (cat, day, skip) {
  const list = this.items.filter((x) => x.c === cat); if (!list.length) return null;
  const n = Math.floor(Date.parse(day + 'T00:00:00Z') / 864e5) + (skip || 0);
  return list[((n % list.length) + list.length) % list.length];
};
if (typeof module !== 'undefined' && module.exports) module.exports = QumriVideo;
else window.QumriVideo = QumriVideo;
