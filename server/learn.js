'use strict';
/* Word review on the server side (bot quiz, words used in the bot chat).
   Same spaced-repetition steps as the Mini App (web/app.js STEPS). */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

/* 5 stars, one star at most per day; 3 stars = learned; 5 stars come back every week (same as web/app.js) */
const STEPS = [0, 1, 2, 4, 7, 7];
const LEARNED = 3;
const tday = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tashkent' }).format(d || new Date());
const addDays = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return tday(d); };

/* the 3000-word course, used for wrong answers in the quiz (the browser file is reused as is) */
let CORE = [], PAIRS = [];
try {
  const box = { window: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'web', 'core3000.js'), 'utf8'), box, { timeout: 2000 });
  CORE = String(box.window.QumriCore.words || '').split('~').map((r) => { const [w, uz] = r.split('|'); return { w, uz }; }).filter((x) => x.w && x.uz);
  PAIRS = (box.window.QumriCore.patterns || []).flatMap((g) => g.list.filter((x) => x.ex && x.trick).map((x) => ({ en: x.ex, uz: x.trick })));
} catch (e) { console.error('core3000 not loaded:', e.message); }
/* a sentence pair for quick translation, avoiding the last ones used */
function pair(recent) { const r = new Set(recent || []); const pool = PAIRS.filter((x) => !r.has(x.en)); const use = pool.length ? pool : PAIRS; return use[Math.floor(Math.random() * use.length)] || null; }

function grade(w, ok) {
  const t = tday(); w.box = Math.max(0, Math.min(5, +w.box || 0));
  if (ok) { if (w.up !== t || !w.box) { w.box = Math.min(5, w.box + 1); w.up = t; } w.due = addDays(Math.max(1, STEPS[w.box])); }
  else { w.box = Math.max(w.box ? 1 : 0, w.box - 2); w.due = t; }
  w.seen = (w.seen || 0) + 1; w.t = Date.now();
  return w;
}
const isDue = (w) => (w.due || '') <= tday();

/* words for today's conversation: due first, then the ones still being learned; skip those already used today */
function targets(words, n) {
  const t = tday(), list = (words || []).filter((w) => w && w.w && (w.box || 0) < LEARNED && w.usedDay !== t && w.src !== 'pattern' && w.w.length <= 30);
  const due = list.filter((w) => (w.due || '') <= t).sort((a, b) => (a.used || 0) - (b.used || 0) || (a.box || 0) - (b.box || 0));
  const rest = list.filter((w) => (w.due || '') > t && (w.box || 0) >= 1).sort((a, b) => (a.box || 0) - (b.box || 0));
  return due.concat(rest).slice(0, n || 5);
}
const esc = (s) => s.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const said = (text, w) => new RegExp('(^|[^a-z])' + esc(w) + '([^a-z]|$)', 'i').test(String(text || ''));
/* the AI says which target words the learner used correctly; without that list, a plain match counts */
function usedWords(text, tg, aiList) {
  const names = Array.isArray(aiList) ? aiList.map((x) => String(x || '').toLowerCase().trim()) : null;
  return tg.filter((w) => said(text, w.w) && (!names || names.includes(w.w.toLowerCase())));
}
/* words studied lately (reviewed in the last week), then today's targets */
function studied(words, n) {
  const week = Date.now() - 7 * 864e5, ok = (w) => w && w.w && w.src !== 'pattern' && w.w.length <= 30;
  const out = [], seen = new Set();
  (words || []).filter((w) => ok(w) && (w.box || 0) >= 1 && (w.t || 0) > week).sort((a, b) => (b.t || 0) - (a.t || 0))
    .concat(targets(words, 8)).forEach((w) => { const k = w.w.toLowerCase(); if (!seen.has(k) && out.length < n) { seen.add(k); out.push(w); } });
  return out;
}
function markUsed(w) { w.used = (w.used || 0) + 1; w.usedDay = tday(); grade(w, true); }

/* quiz: 4 meanings, one right, others from the learner's words or the course */
/* a ready phrase (3+ words): its whole translation is the answer, and the other options are phrases too */
const isPhr = (w) => !!w && (w.src === 'phrase' || String(w.w || '').trim().split(/\s+/).length >= 3);
let PHRASES = null;
function phrases() {
  if (!PHRASES) { try { PHRASES = require('../web/speak.js').days.flatMap((d) => d.list.map((x) => { const [w, uz] = x.split('|'); return { w, uz, src: 'phrase' }; })).filter((x) => !/\{name\}/.test(x.w + x.uz)); } catch (e) { PHRASES = []; } }
  return PHRASES;
}
function options(word, words) {
  const phr = isPhr(word);
  const short = (u) => phr ? String(u || '').trim() : String(u || '').split(/[;,]/)[0].trim();
  const right = short(word.uz);
  const pool = (phr ? (words || []).filter(isPhr).concat(phrases()) : (words || []).filter((x) => !isPhr(x)).concat(CORE))
    .filter((x) => x && x.uz && x.w.toLowerCase() !== word.w.toLowerCase());
  const out = new Set([right]);
  for (let i = 0; i < 80 && out.size < 4 && pool.length; i++) { const u = short(pool[Math.floor(Math.random() * pool.length)].uz); if (u && u.length <= (phr ? 60 : 40)) out.add(u); }
  const opts = [...out].sort(() => Math.random() - 0.5);
  return { opts, right: opts.indexOf(right) };
}
function reviewList(words, n) {
  const ws = (words || []).filter((w) => w && w.w && w.uz && w.src !== 'pattern');
  const due = ws.filter(isDue).sort((a, b) => (b.box || 0) - (a.box || 0));
  const more = due.length >= n ? [] : ws.filter((w) => !isDue(w) && (w.box || 0) >= 1 && (w.box || 0) <= 3).sort((a, b) => (a.box || 0) - (b.box || 0));
  return due.concat(more).slice(0, n).map((w) => w.w);
}

module.exports = { LEARNED, studied, pair, STEPS, grade, isDue, targets, usedWords, markUsed, options, reviewList, tday, coreSize: () => CORE.length };
