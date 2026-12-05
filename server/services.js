'use strict';
/* Calls to Anthropic (conversation) and OpenAI (speech in and out), plus limits.
   Keys stay here on the server and never reach the phone. */
const db = require('./db');
const prompts = require('../shared/prompts');
const local = require('./localvoice');

const C = {
  anthropicKey: process.env.ANTHROPIC_API_KEY || '',
  openaiKey: process.env.OPENAI_API_KEY || '',
  model: process.env.CLAUDE_MODEL || 'claude-haiku-5-5',
  geminiKey: process.env.GEMINI_API_KEY || '',
  geminiModel: process.env.GEMINI_MODEL || 'gemini-flash-latest',
  groqKey: process.env.GROQ_API_KEY || '',
  groqModel: process.env.GROQ_STT_MODEL || 'whisper-large-v3-turbo',
  openaiChatModel: process.env.OPENAI_CHAT_MODEL || 'gpt-4o-mini',
  freeDaily: +process.env.FREE_DAILY_AI || 200,
  premiumDaily: +process.env.PREMIUM_DAILY_AI || 400,
  freeTts: +process.env.FREE_DAILY_TTS_CHARS || 8000,
  premiumTts: +process.env.PREMIUM_DAILY_TTS_CHARS || 80000,
  freeStt: +process.env.FREE_DAILY_STT_SEC || 900,
  premiumStt: +process.env.PREMIUM_DAILY_STT_SEC || 7200
};

/* Calendar day in Uzbekistan, so limits and streaks reset at local midnight. */
function today() { return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tashkent' }).format(new Date()); }
/* the owner (ADMIN_IDS in .env) is never limited */
const OWNERS = String(process.env.ADMIN_IDS || '').split(',').map((s) => +s.trim()).filter(Boolean);
function isPremium(user) { return !!(user && (OWNERS.includes(user.id) || (user.premium_until && new Date(user.premium_until + 'Z') > new Date()))); }
function quota(user) {
  const u = db.usage(user.id, today()), prem = isPremium(user);
  const max = prem ? C.premiumDaily : C.freeDaily;
  return { premium: prem, left: Math.max(0, max - u.ai), max, ttsLeft: Math.max(0, (prem ? C.premiumTts : C.freeTts) - u.tts_chars), sttLeft: Math.max(0, (prem ? C.premiumStt : C.freeStt) - u.stt_sec) };
}

/* a stuck AI hands over to the next one after this long */
const AI_TIMEOUT = +process.env.AI_TIMEOUT_MS || 25000;
/* long texts (2-3 minute audio lessons) need more time and room */
const tmo = (max) => (max > 1500 ? Math.max(AI_TIMEOUT, 70000) : AI_TIMEOUT);
class ApiError extends Error { constructor(code, status) { super(code); this.code = code; this.status = status || 400; } }

async function withTimeout(url, opts, ms) {
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), ms);
  try { return await fetch(url, Object.assign({}, opts, { signal: ac.signal })); }
  finally { clearTimeout(t); }
}

async function claude(messages, max) {
  if (!C.anthropicKey) throw new ApiError('not_configured', 503);
  const r = await withTimeout('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': C.anthropicKey, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model: C.model, max_tokens: Math.min(max || 800, 3000), messages })
  }, tmo(max));
  if (!r.ok) {
    /* only the API's own error text is logged, never the conversation */
    let why = ''; try { const e = await r.json(); why = (e.error && (e.error.type + ': ' + e.error.message)) || ''; } catch (x) {}
    if (!quietChecks) console.error('anthropic', r.status, why.slice(0, 300));
    const err = new ApiError('upstream', 502); err.http = r.status; err.why = why; throw err;
  }
  const j = await r.json();
  return (j.content || []).map((c) => c.text || '').join('');
}

/* Free option: Google Gemini (aistudio.google.com). Same prompts; roles map to user/model. */
/* each Gemini model has its own free daily limit: when one is used up, the next model answers */
let geminiFound = null; /* flash models this key can use, newest first (asked once) */
async function geminiModels() {
  if (!geminiFound) {
    geminiFound = [];
    try {
      const r = await withTimeout('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', { headers: { 'x-goog-api-key': C.geminiKey } }, 15000);
      const ids = ((await r.json()).models || []).filter((m) => (m.supportedGenerationMethods || []).includes('generateContent')).map((m) => String(m.name).replace('models/', ''));
      const ver = (x) => +((x.match(/gemini-(\d+(?:\.\d+)?)/) || [])[1] || 0);
      geminiFound = ids.filter((x) => /^gemini-\d+(\.\d+)?-flash(-lite)?$/.test(x)).sort((a, b) => ver(b) - ver(a) || (/lite/.test(a) ? 1 : -1));
    } catch (e) { geminiFound = null; }
  }
  return [...new Set([C.geminiModel, 'gemini-flash-latest'].concat(geminiFound || [], ['gemini-flash-lite-latest', 'gemma-3-27b-it']))];
}
async function gemini(messages, max) {
  if (!C.geminiKey) throw new ApiError('not_configured', 503);
  return rotate('gemini', await geminiModels(), (model) => gemini1(model, messages, max));
}
async function gemini1(model, messages, max) {
  const contents = messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: String(m.content) }] }));
  const r = await withTimeout('https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': C.geminiKey },
    /* extra room: newer Gemini models spend part of the budget on thinking */
    body: JSON.stringify({ contents, generationConfig: Object.assign({ maxOutputTokens: Math.max(1024, Math.min((max || 800) * 3, 8192)), temperature: 0.8 }, /gemma/.test(model) ? {} : { responseMimeType: 'application/json' }) })
  }, tmo(max));
  if (!r.ok) {
    let why = ''; try { const e = await r.json(); why = (e.error && (e.error.status + ': ' + e.error.message)) || ''; } catch (x) {}
    if (!quietChecks) console.error('gemini', r.status, why.slice(0, 300));
    const err = new ApiError(r.status === 429 ? 'rate_limited' : 'upstream', r.status === 429 ? 429 : 502); err.http = r.status; err.why = why; err.model = model; throw err;
  }
  const j = await r.json();
  const parts = (j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts) || [];
  const text = parts.filter((p) => !p.thought).map((p) => p.text || '').join('');
  if (!text.trim()) {
    const c = j.candidates && j.candidates[0];
    if (!quietChecks) console.error('gemini: bo\'sh javob', (c && c.finishReason) || (j.promptFeedback && j.promptFeedback.blockReason) || '');
  }
  return text;
}
/* OpenAI-compatible chat (Groq, Cerebras, OpenRouter, Mistral, OpenAI) */
async function openaiLike(name, url, key, model, messages, max, json) {
  if (!key) throw new ApiError('not_configured', 503);
  const thinks = /gpt-oss|qwen3|deepseek-r1|nemotron|kimi|o[134]-|gpt-5/i.test(model);
  /* reasoning models spend part of the budget on thinking: without extra room a long answer comes back empty */
  const body = { model, messages: messages.map((m) => ({ role: m.role, content: String(m.content) })), max_tokens: thinks ? Math.min((max || 800) * 2 + 1200, 8000) : Math.min(max || 800, 3000), temperature: 0.8 };
  if (thinks && /gpt-oss/i.test(model) && /groq|cerebras|openrouter/.test(name) && !NO_EFFORT.has(name)) body.reasoning_effort = 'low';
  if (json !== false) body.response_format = { type: 'json_object' };
  const r = await withTimeout(url, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key, 'x-title': 'English Speaking' },
    body: JSON.stringify(body)
  }, tmo(max));
  if (!r.ok) {
    let why = ''; try { const e = await r.json(); why = (e.error && (e.error.message || e.error)) || e.message || ''; } catch (x) {}
    if (!quietChecks) console.error(name, r.status, String(why).slice(0, 300));
    const err = new ApiError(r.status === 429 ? 'rate_limited' : 'upstream', r.status === 429 ? 429 : 502);
    err.http = r.status; err.why = String(why); err.retry = r.headers.get('retry-after') || ''; err.model = model; throw err;
  }
  const j = await r.json();
  return (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '';
}

/* Free and paid OpenAI-compatible services. Models get retired now and then, so unless you set
   one in .env, the server asks the service which models this key can use and picks the best. */
const COMPAT = {
  groq: { label: 'Groq', base: 'https://api.groq.com/openai/v1', key: 'GROQ_API_KEY', model: 'GROQ_CHAT_MODEL',
    prefer: ['openai/gpt-oss-120b', 'llama-3.3-70b-versatile', 'moonshotai/kimi-k2-instruct', 'meta-llama/llama-4-maverick-17b-128e-instruct', 'qwen/qwen3-32b', 'openai/gpt-oss-20b', 'llama-3.1-8b-instant'] },
  cerebras: { label: 'Cerebras', base: 'https://api.cerebras.ai/v1', key: 'CEREBRAS_API_KEY', model: 'CEREBRAS_MODEL',
    prefer: ['gpt-oss-120b', 'llama-3.3-70b', 'qwen-3-235b-a22b-instruct-2507', 'qwen-3-32b', 'llama3.1-8b'] },
  openrouter: { label: 'OpenRouter', base: 'https://openrouter.ai/api/v1', key: 'OPENROUTER_API_KEY', model: 'OPENROUTER_MODEL', json: false, freeOnly: true,
    prefer: ['meta-llama/llama-3.3-70b-instruct:free', 'openai/gpt-oss-120b:free', 'deepseek/deepseek-chat-v3-0324:free', 'google/gemma-3-27b-it:free', 'qwen/qwen3-235b-a22b:free', 'mistralai/mistral-small-3.2-24b-instruct:free'] },
  mistral: { label: 'Mistral', base: 'https://api.mistral.ai/v1', key: 'MISTRAL_API_KEY', model: 'MISTRAL_MODEL',
    prefer: ['mistral-medium-latest', 'mistral-small-latest', 'open-mistral-nemo', 'ministral-8b-latest'] },
  /* GitHub Models: free with a GitHub token (models:read); each model has its own daily limit */
  github: { label: 'GitHub Models', base: 'https://models.github.ai/inference', key: 'GITHUB_MODELS_TOKEN', model: 'GITHUB_MODEL', noList: true,
    prefer: ['openai/gpt-4.1', 'openai/gpt-4o', 'deepseek/DeepSeek-V3-0324', 'meta/Llama-3.3-70B-Instruct', 'openai/gpt-4.1-mini', 'openai/gpt-4o-mini'] },
  sambanova: { label: 'SambaNova', base: 'https://api.sambanova.ai/v1', key: 'SAMBANOVA_API_KEY', model: 'SAMBANOVA_MODEL',
    prefer: ['DeepSeek-V3.1', 'DeepSeek-V3-0324', 'Meta-Llama-3.3-70B-Instruct', 'gpt-oss-120b', 'Llama-4-Maverick-17B-128E-Instruct', 'Qwen3-32B'] },
  nvidia: { label: 'NVIDIA', base: 'https://integrate.api.nvidia.com/v1', key: 'NVIDIA_API_KEY', model: 'NVIDIA_MODEL',
    prefer: ['deepseek-ai/deepseek-v3.1', 'meta/llama-3.3-70b-instruct', 'openai/gpt-oss-120b', 'qwen/qwen3-235b-a22b', 'meta/llama-4-maverick-17b-128e-instruct', 'mistralai/mistral-medium-3-instruct'] },
  /* Cloudflare Workers AI: the key is written as ACCOUNT_ID:API_TOKEN */
  cloudflare: { label: 'Cloudflare', base: (k) => 'https://api.cloudflare.com/client/v4/accounts/' + encodeURIComponent(String(k).split(':')[0]) + '/ai/v1', token: (k) => String(k).split(':').slice(1).join(':'),
    key: 'CLOUDFLARE_AI_KEY', model: 'CLOUDFLARE_MODEL', noList: true, json: false,
    prefer: ['@cf/openai/gpt-oss-120b', '@cf/meta/llama-3.3-70b-instruct-fp8-fast', '@cf/meta/llama-4-scout-17b-16e-instruct', '@cf/mistralai/mistral-small-3.1-24b-instruct'] },
  cohere: { label: 'Cohere', base: 'https://api.cohere.ai/compatibility/v1', key: 'COHERE_API_KEY', model: 'COHERE_MODEL', noList: true, json: false,
    prefer: ['command-a-03-2025', 'command-r-plus-08-2024', 'command-r-08-2024'] }
};
const baseOf = (p) => (typeof p.base === 'function' ? p.base(process.env[p.key]) : p.base);
const tokenOf = (p) => (p.token ? p.token(process.env[p.key]) : process.env[p.key]);
const SKIP_MODEL = /whisper|guard|tts|orpheus|playai|compound|distil|embed|moderation|ocr|vision|audio|image|transcri|codestral|pixtral/i;
const picked = {};
/* when none of the known good models is there, take the biggest one (a 1.7B model is too weak for teaching) */
const STRONG = [/gpt-oss-120b/, /llama-3\.3-70b/, /deepseek-(chat|v3|r1)/, /qwen3?-.*(235b|480b|coder)/, /kimi-k2/, /llama-4-maverick/, /gemma-3-27b/, /mistral-(small|medium)/, /glm-4/, /nemotron.*(49b|70b|253b)/];
function bestBySize(ids) {
  for (const re of STRONG) { const m = ids.find((x) => re.test(x)); if (m) return m; }
  const size = (x) => { const m = x.match(/(\d+(?:\.\d+)?)b\b/i); return m ? +m[1] : 0; };
  return ids.slice().sort((a, b) => size(b) - size(a))[0];
}
const avail = {}; /* good models this key can use, best first (the first one is the main model) */
async function pickModel(id, refresh) {
  const p = COMPAT[id], fixed = process.env[p.model];
  if (fixed && !refresh) { avail[id] = [fixed].concat(p.prefer.filter((m) => m !== fixed)); return fixed; }
  if (picked[id] && !refresh) return picked[id];
  if (p.noList) { avail[id] = (avail[id] && refresh ? avail[id].slice(1) : p.prefer.slice()); if (!avail[id].length) avail[id] = p.prefer.slice(); picked[id] = avail[id][0]; console.log(id + ' model:', picked[id]); return picked[id]; }
  try {
    const r = await withTimeout(baseOf(p) + '/models', { headers: { authorization: 'Bearer ' + tokenOf(p) } }, 15000);
    let ids = ((await r.json()).data || []).filter((m) => m && m.active !== false).map((m) => m.id);
    if (p.freeOnly) ids = ids.filter((m) => /:free$/.test(m));
    const good = p.prefer.filter((m) => ids.includes(m));
    picked[id] = good[0] || bestBySize(ids.filter((m) => !SKIP_MODEL.test(m))) || p.prefer[0];
    avail[id] = [picked[id]].concat(good.filter((m) => m !== picked[id]));
  } catch (e) { picked[id] = picked[id] || p.prefer[0]; avail[id] = avail[id] || p.prefer.slice(); }
  console.log(id + ' model:', picked[id]);
  return picked[id];
}
/* ---------- limits: when a model hits its limit it rests until the time the service names,
   the next model of the same service answers, and only then the next service ---------- */
const modelRest = new Map(); /* 'service|model' -> time it may be used again */
function retryMs(e) {
  const w = String(e.why || '');
  const h = Number(e.retry); if (h > 0) return h * 1000;
  const m = w.match(/(?:try again|retry) in\s*(?:(\d+)h)?\s*(?:(\d+)m(?!s))?\s*(?:([\d.]+)s)?/i);
  if (m && (m[1] || m[2] || m[3])) return ((+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0)) * 1000 + 2000;
  const d = w.match(/retryDelay"?:\s*"?(\d+)s/); if (d) return +d[1] * 1000 + 2000;
  return 0;
}
/* how long a failed AI (or model) should rest */
function restMs(e) {
  const w = String(e.why || '');
  /* a wrong key or an empty balance does not fix itself: rest 6 hours (saving a new key ends the rest at once) */
  if (e.http === 401 || e.http === 402 || /credit|billing|balance|insufficient|invalid.*key|incorrect api key/i.test(w)) return 6 * 3600000;
  if (e.http === 403) return 30 * 60000;
  const hint = retryMs(e);
  if (/per day|daily|RPD|tokens per day|requests per day|PerDay/i.test(w)) return Math.max(hint, 60 * 60000);
  if (hint) return Math.min(Math.max(hint, 15000), 6 * 3600000);
  if (/quota|exhausted/i.test(w)) return 20 * 60000;
  return e.code === 'rate_limited' ? 2 * 60000 : e.http >= 500 ? 60000 : 2 * 60000;
}
const restingModel = (svc, m) => modelRest.get(svc + '|' + m) > Date.now();
/* try the models of one service in order; a model at its limit rests and the next one answers */
async function rotate(svc, models, run) {
  let last, tried = 0;
  for (const m of models) {
    if (restingModel(svc, m)) continue;
    if (tried++ >= 5) break; /* limit errors come back fast, so a few models fit in one try */
    try { const t = await run(m); modelRest.delete(svc + '|' + m); return t; }
    catch (e) {
      last = e;
      if (e.code === 'not_configured') throw e;
      const gone = e.http === 404 || (e.http === 400 && /(model|deployment).{0,40}(not found|does not exist|decommissioned|not supported|unknown|unavailable)|(invalid|unknown) model/i.test(e.why || ''));
      if (e.code === 'rate_limited' || e.http === 503 || gone) {
        modelRest.set(svc + '|' + m, Date.now() + (gone ? 24 * 3600000 : restMs(e)));
        if (!quietChecks) console.log(svc + ': ' + m + (e.http === 429 ? ' limitga urildi' : ' ishlamadi') + ", shu xizmatning boshqa modeliga o'tyapman");
        continue;
      }
      throw e; /* key, credit or network problems are the whole service's, not one model's */
    }
  }
  if (last) throw last;
  const e = new ApiError('rate_limited', 429); e.http = 429; e.why = 'all models resting'; e.retry = String(Math.max(15, Math.round((Math.min(...models.map((m) => modelRest.get(svc + '|' + m) || Infinity)) - Date.now()) / 1000))); throw e;
}
const NO_EFFORT = new Set();
const NO_JSON = new Set();
async function compatChat(id, m, x) {
  const p = COMPAT[id], key = process.env[p.key];
  if (!key) throw new ApiError('not_configured', 503);
  const url = baseOf(p) + '/chat/completions', tok = tokenOf(p);
  await pickModel(id);
  return rotate(id, avail[id] && avail[id].length ? avail[id] : [picked[id]], async (model) => {
    const json = p.json === false || NO_JSON.has(id + '|' + model) ? false : undefined;
    try { return await openaiLike(id, url, tok, model, m, x, json); }
    catch (e) {
      if (e.http === 400 && json !== false && /json|response_format/i.test(e.why)) { NO_JSON.add(id + '|' + model); return openaiLike(id, url, tok, model, m, x, false); }
      if (e.http === 400 && /reasoning_effort/i.test(e.why)) { NO_EFFORT.add(id); return openaiLike(id, url, tok, model, m, x, json); }
      throw e;
    }
  });
}

/* Every configured AI, in order. AI_PROVIDER (or AI_ORDER=gemini,groq,anthropic) puts one first.
   If one fails (no credit, limit, network), the next one answers, and the failed one rests for a while. */
const ENGINES = {
  anthropic: { key: () => C.anthropicKey, run: claude, label: 'Claude' },
  gemini: { key: () => C.geminiKey, run: gemini, label: 'Gemini' },
  groq: { key: () => process.env.GROQ_API_KEY, run: (m, x) => compatChat('groq', m, x), label: 'Groq' },
  cerebras: { key: () => process.env.CEREBRAS_API_KEY, run: (m, x) => compatChat('cerebras', m, x), label: 'Cerebras' },
  openrouter: { key: () => process.env.OPENROUTER_API_KEY, run: (m, x) => compatChat('openrouter', m, x), label: 'OpenRouter' },
  mistral: { key: () => process.env.MISTRAL_API_KEY, run: (m, x) => compatChat('mistral', m, x), label: 'Mistral' },
  github: { key: () => process.env.GITHUB_MODELS_TOKEN, run: (m, x) => compatChat('github', m, x), label: 'GitHub Models' },
  sambanova: { key: () => process.env.SAMBANOVA_API_KEY, run: (m, x) => compatChat('sambanova', m, x), label: 'SambaNova' },
  nvidia: { key: () => process.env.NVIDIA_API_KEY, run: (m, x) => compatChat('nvidia', m, x), label: 'NVIDIA' },
  cloudflare: { key: () => (/^[0-9a-f]{32}:/i.test(process.env.CLOUDFLARE_AI_KEY || '') ? process.env.CLOUDFLARE_AI_KEY : ''), run: (m, x) => compatChat('cloudflare', m, x), label: 'Cloudflare' },
  cohere: { key: () => process.env.COHERE_API_KEY, run: (m, x) => compatChat('cohere', m, x), label: 'Cohere' },
  openai: { key: () => C.openaiKey, run: (m, x) => openaiLike('openai', 'https://api.openai.com/v1/chat/completions', C.openaiKey, C.openaiChatModel, m, x), label: 'OpenAI' }
};
const PAID = ['anthropic', 'openai'];
const DEFAULT_ORDER = ['anthropic', 'openai', 'github', 'gemini', 'groq', 'sambanova', 'cerebras', 'nvidia', 'mistral', 'cohere', 'openrouter', 'cloudflare'];
/* how good a teacher each one is (1 best). The order is quality first, then speed:
   a strong model that answers in 3 s beats a weak one that answers in 0.5 s, but not one that takes 15 s. */
const TIER = { anthropic: 1, openai: 1, github: 2, gemini: 2, groq: 2, sambanova: 2, cerebras: 2, nvidia: 2, mistral: 3, cohere: 3, openrouter: 3, cloudflare: 3 };
const speed = {}; /* seconds each AI took in the start-up test; failed ones are missing */
function order() {
  if (!process.env.AI_ORDER && Object.keys(speed).length) {
    /* fastest working AI first; AI_PROVIDER stays first only if it works and answers within 8 s */
    const fav = String(process.env.AI_PROVIDER || '').toLowerCase();
    const ok = Object.keys(speed).filter((s) => ENGINES[s].key()).sort((a, b) => ((TIER[a] || 3) * 8 + Math.min(speed[a], 30)) - ((TIER[b] || 3) * 8 + Math.min(speed[b], 30)));
    /* a paid AI (Claude, OpenAI) that works goes first: better teaching beats a second of speed.
       AI_PREFER_PAID=0 turns this off. */
    if (process.env.AI_PREFER_PAID !== '0') PAID.slice().reverse().forEach((p) => { if (ok.includes(p) && speed[p] <= 20) ok.splice(ok.indexOf(p), 1), ok.unshift(p); });
    if (ok.includes(fav) && speed[fav] <= 8) ok.splice(ok.indexOf(fav), 1), ok.unshift(fav);
    return ok.concat(DEFAULT_ORDER.filter((s) => !ok.includes(s) && ENGINES[s].key()));
  }
  const want = String(process.env.AI_ORDER || process.env.AI_PROVIDER || '').toLowerCase().split(',').map((s) => s.trim()).filter((s) => ENGINES[s]);
  const all = want.concat(DEFAULT_ORDER.filter((s) => !want.includes(s)));
  return all.filter((s) => ENGINES[s].key());
}
const resting = new Map();
const provider = () => order().filter((s) => !(resting.get(s) > Date.now())).concat(order())[0] || 'yoq';
let lastEngine = '';
async function complete(messages, max) {
  const list = order(); if (!list.length) throw new ApiError('not_configured', 503);
  let last;
  /* round 1: every AI that is not resting, in order. Round 2: if all failed, try every one again
     (a limit or a network hiccup is often gone a second later). */
  for (let round = 1; round <= 2; round++) {
    const now = Date.now();
    const names = round === 1 ? list.filter((s) => !(resting.get(s) > now)) : list;
    for (const name of names) {
      try {
        const text = await ENGINES[name].run(messages, max);
        if (!String(text).trim()) throw new ApiError('empty', 502);
        resting.delete(name); lastEngine = name;
        return text;
      } catch (e) {
        last = e;
        if (e.code === 'not_configured') continue;
        console.error('AI', name, 'ishlamadi:', e.code || e.name || '', e.code ? '' : String(e.message).slice(0, 200), "-> keyingisiga o'tyapman");
        /* no credit or bad key: rest long; a rate limit or network error: rest a little */
        const ms = restMs(e);
        resting.set(name, Date.now() + ms);
        if (ms >= 5 * 60000) console.log('AI ' + name + ': ' + Math.round(ms / 60000) + " daqiqa dam oladi, keyin o'zi qaytadi");
      }
    }
    if (round === 1) await new Promise((r) => setTimeout(r, 1500));
  }
  throw last && last.code === 'rate_limited' ? last : new ApiError('upstream', 502);
}
/* at start-up: try each AI once with a tiny request and print which ones work */
/* why an AI failed, in plain Uzbek (shown in the Mini App to the owner and printed in the terminal) */
function whyText(e) {
  const w = String(e.why || '');
  if (e.code === 'empty') return "bo'sh javob qaytardi";
  if (/terms acceptance/i.test(w)) return "Groq saytida shu ovoz modeli uchun shartlarni qabul qiling (console.groq.com/playground?model=canopylabs/orpheus-v1-english → Accept)";
  if (e.name === 'AbortError') return 'javob kelmadi (' + AI_TIMEOUT / 1000 + ' s)';
  if (e.http === 401 || e.http === 403 || /invalid.*key|api key not valid|unauthor/i.test(w)) return "kalit noto'g'ri yoki bloklangan";
  if (e.http === 402 || /credit|billing|quota|balance/i.test(w)) return "kredit (pul) tugagan yoki limit to'lgan";
  if (e.http === 429) return 'limitga urildi, birozdan keyin o\'tadi';
  if (e.http === 503 || /overloaded|high demand|unavailable/i.test(w)) return 'xizmat hozir band, keyinroq o\'tadi';
  if (e.http) return 'xato ' + e.http + (w ? ': ' + w.slice(0, 90) : '');
  return 'internet xatosi: ' + String((e.cause && e.cause.code) || e.message || e.code).slice(0, 80);
}
/* try every AI at once with a tiny request */
async function checkAI(only) {
  const ping = [{ role: 'user', content: 'Reply only with this JSON: {"ok":true}' }];
  return Promise.all(Object.keys(ENGINES).filter((n) => !only || only.includes(n)).map(async (name) => {
    const r = { id: name, label: ENGINES[name].label };
    if (!ENGINES[name].key()) return Object.assign(r, { status: 'nokey' });
    const t0 = Date.now();
    try {
      const t = await ENGINES[name].run(ping, 200); if (!String(t).trim()) throw new ApiError('empty', 502);
      speed[name] = (Date.now() - t0) / 1000; resting.delete(name);
      return Object.assign(r, { status: 'ok', sec: +speed[name].toFixed(1), model: name === 'anthropic' ? C.model : name === 'gemini' ? C.geminiModel : name === 'openai' ? C.openaiChatModel : picked[name] || '' });
    } catch (e) { delete speed[name]; resting.set(name, Date.now() + 2 * 60000); return Object.assign(r, { status: 'fail', why: whyText(e) }); }
  }));
}
/* AIs that failed at start-up (no credit yet, a limit, a network hiccup) are tried again every 30 minutes,
   so one that starts working (for example after you add credit) joins by itself; every 6 hours all are re-measured. */
let healthT = null, healthN = 0;
const nextCheck = {}, failN = {};
let quietChecks = false;
function healthLoop() {
  if (healthT) return;
  healthT = setInterval(() => {
    healthN++; const now = Date.now();
    const names = healthN % 12 === 0 ? null : Object.keys(ENGINES).filter((n) => ENGINES[n].key() && speed[n] == null && !(nextCheck[n] > now));
    if (names && !names.length) return;
    quietChecks = true;
    checkAI(names).then((r) => {
      r.forEach((x) => {
        if (x.status === 'ok') { if (failN[x.id] && names) console.log('AI qayta ishga tushdi: ' + x.label); failN[x.id] = 0; delete nextCheck[x.id]; }
        else if (x.status === 'fail') { failN[x.id] = (failN[x.id] || 0) + 1; nextCheck[x.id] = Date.now() + Math.min(6 * 60, 30 * 2 ** (failN[x.id] - 1)) * 60000; }
      });
    }).catch(() => {}).finally(() => { quietChecks = false; });
  }, 30 * 60000);
  healthT.unref();
}
async function selfTest() {
  healthLoop();
  const res = await checkAI();
  res.forEach((r) => console.log('  ' + r.label + ': ' + (r.status === 'nokey' ? "kalit yo'q" : r.status === 'ok' ? 'ishlayapti ✓ (' + r.sec + ' s)' : 'ISHLAMAYAPTI ✗ (' + r.why + ')')));
  if (C.openaiKey && resting.get('openai') > Date.now()) voiceDown(true);
  console.log('Navbat (eng tezi birinchi): ' + order().filter((s) => speed[s] != null).join(' → ') + (order().some((s) => speed[s] == null) ? ' | zaxirada: ' + order().filter((s) => speed[s] == null).join(', ') : ''));
}

/* At most AI_CONCURRENCY requests go out at once (free plans punish bursts); the rest wait in line for up to 60 s. */
const MAX_PAR = Math.max(1, +process.env.AI_CONCURRENCY || 6);
let active = 0; const waiting = [];
function slot() {
  if (active < MAX_PAR) { active++; return Promise.resolve(); }
  return new Promise((res, rej) => {
    const w = { res, t: setTimeout(() => { const i = waiting.indexOf(w); if (i >= 0) waiting.splice(i, 1); rej(new ApiError('busy', 503)); }, 60000) };
    waiting.push(w);
  });
}
function release() { const w = waiting.shift(); if (w) { clearTimeout(w.t); w.res(); } else active = Math.max(0, active - 1); }
/* the same request from the same person while the first is still running (a double tap) shares one answer */
const inflight = new Map();
async function runAI(user, type, payload) {
  const key = user.id + '|' + type + '|' + crypto.createHash('sha1').update(JSON.stringify(payload || {})).digest('base64');
  if (inflight.has(key)) return inflight.get(key);
  const p = runAI1(user, type, payload).finally(() => inflight.delete(key));
  inflight.set(key, p); return p;
}
/* type + data in, text out. The prompt is always built here from a whitelist. */
const OFFLINE_Q = [
  ['What did you do today?', 'Bugun nima qildingiz?'], ['What are you working on this week?', 'Bu hafta nima ustida ishlayapsiz?'],
  ['Tell me about your city.', 'Shahringiz haqida gapirib bering.'], ['What was the best part of your day?', "Kuningizning eng yaxshi qismi nima bo'ldi?"],
  ['Where would you like to travel next?', 'Keyingi safar qayerga borishni xohlaysiz?'], ['What do you usually eat for breakfast?', 'Nonushtaga odatda nima yeysiz?'],
  ['What was the last problem you solved at work?', 'Ishda oxirgi marta qanday muammoni hal qildingiz?'], ['What are your plans for the weekend?', 'Dam olish kunlariga rejangiz qanday?'],
  ['Describe your workplace.', 'Ish joyingizni tasvirlab bering.'], ['What do you do to relax?', "Dam olish uchun nima qilasiz?"]
];
function offlineTurn(payload) {
  const turns = (payload && Array.isArray(payload.turns)) ? payload.turns : [];
  const asked = turns.filter((t) => t && t.role === 'assistant').map((t) => String(t.content));
  const q = OFFLINE_Q.find(([en]) => !asked.some((a) => a.includes(en))) || OFFLINE_Q[turns.length % OFFLINE_Q.length];
  return { emotion: 'gentle', reply: 'I see. Let me ask you something else: ' + q[0], reply_uz: "Tushundim. Keling, boshqa narsa so'rayman: " + q[1] + " (AI'lar bir daqiqa dam olyapti, shuning uchun bu safar xatolarni tekshirmadim.)", tips: [], ideas: [] };
}
async function runAI1(user, type, payload) {
  if (!prompts.TYPES.includes(type)) throw new ApiError('bad_type');
  const q = quota(user);
  if (q.left <= 0) { console.log("AI: kunlik limit tugadi (" + q.max + " ta). Ko'paytirish: .env da FREE_DAILY_AI=500 yoki ADMIN_IDS ga Telegram ID ingizni yozing"); throw new ApiError('quota', 402); }
  let b;
  try { b = prompts.build(type, payload); } catch (e) { throw new ApiError('bad_payload'); }
  const t0 = Date.now();
  let text;
  await slot();
  try { text = await complete(b.messages, b.max); }
  catch (e) {
    console.log('AI: ' + type + ' ✗ hech bir AI javob bermadi (' + (e.code || e.message) + ')');
    /* the conversation never stops: while every AI rests, a simple question keeps the learner talking */
    if (type === 'chat') { return { text: JSON.stringify(offlineTurn(payload)), quota: quota(user), offline: true }; }
    throw e;
  }
  finally { release(); }
  console.log('AI: ' + type + ' ✓ ' + lastEngine + ' ' + ((Date.now() - t0) / 1000).toFixed(1) + ' s');
  db.addUsage(user.id, today(), 1, 0, 0);
  return { text, quota: quota(user) };
}

const MOOD = { excited: 'very excited and bubbly', proud: 'proud and cheering', love: 'soft and affectionate', gentle: 'gentle and patient, reassuring', sad: 'soft and caring, a little sad', surprised: 'surprised and amazed', laughing: 'giggling and playful', thinking: 'curious and thoughtful', happy: 'cheerful and warm', neutral: 'calm and friendly', listening: 'calm and friendly', sleepy: 'calm and friendly' };
/* ---------- free live voice (no OpenAI credit needed) ----------
   Groq (English) and Gemini (English and Uzbek) can speak too. They return WAV audio,
   which the Mini App plays. Telegram voice messages need OGG, so the bot still uses text then. */
const FEMALE_V = ['shimmer', 'nova', 'coral', 'sage', 'ballad'];
function wavHeader(len, rate, ch, bits) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + len, 4); h.write('WAVE', 8); h.write('fmt ', 12); h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); h.writeUInt16LE(ch, 22); h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * ch * bits / 8, 28);
  h.writeUInt16LE(ch * bits / 8, 32); h.writeUInt16LE(bits, 34); h.write('data', 36); h.writeUInt32LE(len, 40);
  return h;
}
/* several WAV files (same format) joined into one */
function wavJoin(list) {
  let fmt = null; const parts = [];
  for (const b of list) {
    if (b.toString('ascii', 0, 4) !== 'RIFF') { parts.push(b); continue; }
    let p = 12;
    while (p + 8 <= b.length) {
      const id = b.toString('ascii', p, p + 4); let size = b.readUInt32LE(p + 4);
      if (id === 'fmt ' && !fmt) fmt = { ch: b.readUInt16LE(p + 10), rate: b.readUInt32LE(p + 12), bits: b.readUInt16LE(p + 22) };
      if (id === 'data') { if (size === 0xffffffff || p + 8 + size > b.length) size = b.length - p - 8; parts.push(b.subarray(p + 8, p + 8 + size)); break; }
      p += 8 + size + (size % 2);
    }
  }
  fmt = fmt || { ch: 1, rate: 24000, bits: 16 };
  const data = Buffer.concat(parts);
  return Buffer.concat([wavHeader(data.length, fmt.rate, fmt.ch, fmt.bits), data]);
}
const chunks = (text, n) => {
  const out = []; let cur = '';
  String(text).split(/(?<=[.!?…])\s+/).forEach((s) => {
    while (s.length > n) { const i = s.lastIndexOf(' ', n) > 20 ? s.lastIndexOf(' ', n) : n; if (cur) { out.push(cur); cur = ''; } out.push(s.slice(0, i)); s = s.slice(i).trim(); }
    if ((cur + ' ' + s).trim().length > n) { if (cur) out.push(cur); cur = s; } else cur = (cur + ' ' + s).trim();
  });
  if (cur) out.push(cur); return out.filter(Boolean);
};
const freeDown = {}; /* provider -> time until which it is skipped */
let groqTtsModel = '';
async function groqSpeak(text, female) {
  if (!C.groqKey) throw new ApiError('not_configured', 503);
  if (!groqTtsModel) {
    try {
      const r = await withTimeout('https://api.groq.com/openai/v1/models', { headers: { authorization: 'Bearer ' + C.groqKey } }, 15000);
      const ids = ((await r.json()).data || []).map((m) => m.id);
      groqTtsModel = process.env.GROQ_TTS_MODEL || ids.find((m) => /orpheus.*english|orpheus-v\d/i.test(m)) || ids.find((m) => /^playai-tts$/i.test(m)) || ids.find((m) => /tts|orpheus/i.test(m) && !/arabic/i.test(m)) || 'canopylabs/orpheus-v1-english';
    } catch (e) { groqTtsModel = process.env.GROQ_TTS_MODEL || 'canopylabs/orpheus-v1-english'; }
  }
  const playai = /playai/i.test(groqTtsModel);
  const voice = process.env['GROQ_TTS_VOICE_' + (female ? 'F' : 'M')] || (playai ? (female ? 'Arista-PlayAI' : 'Fritz-PlayAI') : (female ? 'diana' : 'troy'));
  const out = [];
  for (const part of chunks(text, 190)) {
    const r = await withTimeout('https://api.groq.com/openai/v1/audio/speech', {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + C.groqKey },
      body: JSON.stringify({ model: groqTtsModel, voice, input: part, response_format: 'wav' })
    }, 30000);
    if (!r.ok) {
      let why = ''; try { const e = await r.json(); why = (e.error && e.error.message) || ''; } catch (x) {}
      console.error('ovoz (groq ' + groqTtsModel + ')', r.status, String(why).slice(0, 300));
      if (/terms/i.test(why)) console.log("  -> console.groq.com saytida shu model uchun shartlarni (terms) qabul qiling, keyin ovoz ishlaydi.");
      const e = new ApiError(r.status === 429 ? 'rate_limited' : 'upstream', 502); e.http = r.status; e.why = why; throw e;
    }
    out.push(Buffer.from(await r.arrayBuffer()));
  }
  return wavJoin(out);
}
let geminiTtsModel = '', geminiTtsList = null;
async function geminiSpeak(text, female, uz) {
  if (!C.geminiKey) throw new ApiError('not_configured', 503);
  /* every voice model has its own free limit: when one is used up, the next one speaks */
  if (!geminiTtsList) {
    try {
      const r = await withTimeout('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', { headers: { 'x-goog-api-key': C.geminiKey } }, 15000);
      const ids = ((await r.json()).models || []).map((m) => String(m.name).replace(/^models\//, '')).filter((m) => /tts/i.test(m));
      const ver = (x) => +((x.match(/gemini-(\d+(?:\.\d+)?)/) || [])[1] || 0);
      geminiTtsList = [...new Set([process.env.GEMINI_TTS_MODEL].concat(ids.sort((a, b) => (/flash/.test(b) - /flash/.test(a)) || ver(b) - ver(a)), ['gemini-2.5-flash-preview-tts', 'gemini-2.5-pro-preview-tts']).filter(Boolean))];
    } catch (e) { geminiTtsList = [process.env.GEMINI_TTS_MODEL || 'gemini-2.5-flash-preview-tts', 'gemini-2.5-pro-preview-tts']; }
  }
  return rotate('geminitts', geminiTtsList, (m) => { geminiTtsModel = m; return geminiSpeak1(m, text, female, uz); });
}
async function geminiSpeak1(model, text, female, uz) {
  const geminiTtsModel = model;
  const say = (uz ? 'Read this aloud in Uzbek, warmly: ' : 'Say in a friendly, natural, conversational tone: ') + text;
  const r = await withTimeout('https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(geminiTtsModel) + ':generateContent', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': C.geminiKey },
    body: JSON.stringify({ contents: [{ parts: [{ text: say }] }], generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: female ? 'Kore' : 'Puck' } } } } })
  }, 30000);
  if (!r.ok) {
    let why = ''; try { const e = await r.json(); why = (e.error && e.error.message) || ''; } catch (x) {}
    console.error('ovoz (gemini ' + geminiTtsModel + ')', r.status, String(why).slice(0, 200));
    const e = new ApiError(r.status === 429 ? 'rate_limited' : 'upstream', 502); e.http = r.status; e.why = String(why); throw e;
  }
  const j = await r.json();
  const part = ((j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts) || []).find((p) => p.inlineData && p.inlineData.data);
  if (!part) throw new ApiError('upstream', 502);
  const pcm = Buffer.from(part.inlineData.data, 'base64');
  const rate = +((String(part.inlineData.mimeType || '').match(/rate=(\d+)/) || [])[1]) || 24000;
  return Buffer.concat([wavHeader(pcm.length, rate, 1, 16), pcm]);
}
const ttsCache = new Map();
async function freeSpeak(text, uz, female) {
  const key = (uz ? 'u' : 'e') + (female ? 'f' : 'm') + '|' + text;
  if (ttsCache.has(key)) return ttsCache.get(key);
  const order = uz ? ['gemini'] : ['groq', 'gemini'];
  let last;
  for (const p of order) {
    if (freeDown[p] > Date.now()) continue;
    try {
      /* Uzbek has only Gemini: give it 10 s, the app shows the text meanwhile */
      const job = p === 'groq' ? groqSpeak(text, female) : geminiSpeak(text, female, uz);
      job.catch(() => {}); /* a late failure after the 10 s must not crash the server */
      const buf = uz ? await Promise.race([job, new Promise((_, no) => setTimeout(() => { const e = new ApiError('rate_limited', 503); e.why = 'slow'; no(e); }, 10000))]) : await job;
      if (ttsCache.size > 150) ttsCache.delete(ttsCache.keys().next().value);
      ttsCache.set(key, buf); return buf;
    } catch (e) {
      last = e; if (e.code === 'not_configured') continue;
      /* the service's own wait time; "accept the terms", no credit or a daily limit wait hours, not minutes */
      freeDown[p] = Date.now() + (/terms acceptance/i.test(e.why || '') ? 6 * 3600000 : Math.max(2 * 60000, restMs(e)));
    }
  }
  throw last && last.code !== 'not_configured' ? last : new ApiError('not_configured', 503);
}
const freeVoiceOn = () => local.available() || (!!C.groqKey && !(freeDown.groq > Date.now())) || (!!C.geminiKey && !(freeDown.gemini > Date.now()));

/* OpenAI first when it works; if it fails right now (no credit, limit), the free voice answers the same request */
async function tts(user, text, uz, emotion, speed, format, voice, style) {
  if (voiceOn() && C.openaiKey) {
    try { return await tts1(user, text, uz, emotion, speed, format, voice, style, false); }
    catch (e) { if (e.code === 'quota' || e.code === 'bad_payload') throw e; }
  }
  return tts1(user, text, uz, emotion, speed, format, voice, style, true);
}
async function tts1(user, text, uz, emotion, speed, format, voice, style, free) {
  /* OpenAI when it works; otherwise the free voices: our own Piper voice for English (no limits),
     then Groq / Gemini (WAV, Mini App only). Telegram gets OGG from the Piper voice. */
  if (free || !voiceOn() || !C.openaiKey) {
    if (uz === 'mixed') throw new ApiError('not_configured', 503);
    const female = FEMALE_V.includes(voice) || !voice;
    text = String(text || '').trim().slice(0, format === 'opus' ? 2500 : 600);
    if (!text) throw new ApiError('bad_payload');
    if (!uz && local.available()) {
      try {
        const r = await local.speak(text, female, format === 'opus' ? 'opus' : 'mp3', speed);
        db.addUsage(user.id, today(), 0, text.length, 0);
        r.buf.mime = r.mime; return r.buf;
      } catch (e) { /* the other free voices below */ }
    }
    if (format !== 'mp3') throw new ApiError('not_configured', 503);
    if (quota(user).ttsLeft < text.length) throw new ApiError('quota', 402);
    const buf = await freeSpeak(text, !!uz, female);
    db.addUsage(user.id, today(), 0, text.length, 0);
    buf.mime = 'audio/wav'; return buf;
  }
  if (!C.openaiKey) throw new ApiError('not_configured', 503);
  text = String(text || '').trim().slice(0, uz === 'mixed' ? 1200 : 600);
  if (!text) throw new ApiError('bad_payload');
  if (quota(user).ttsLeft < text.length) throw new ApiError('quota', 402);
  const mood = prompts.pick(MOOD, emotion, MOOD.happy);
  const r = await withTimeout('https://api.openai.com/v1/audio/speech', {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + C.openaiKey },
    body: JSON.stringify({
      model: 'gpt-4o-mini-tts', voice: prompts.VOICES.includes(voice) ? voice : 'shimmer', input: text, response_format: format || 'mp3',
      speed: Math.min(1.25, Math.max(0.7, +speed || 1)),
      instructions: (uz === 'mixed' ? 'This is a vocabulary lesson: read English words and sentences in clear, slow English and the Uzbek translations (Latin script) in Uzbek, with a short pause between items. '
        : uz ? 'Speak in Uzbek (the text is Uzbek in Latin script), warmly, like a caring friend. '
        : 'Speak natural, relaxed conversational English like a friend on a phone call, not too fast. ') + (prompts.pick(prompts.STYLES, style) ? 'Speaking style: ' + prompts.STYLES[style].tts + '. ' : '') + 'Mood: ' + mood + '.'
    })
  }, 30000);
  if (!r.ok) { let why = ''; try { const e = await r.json(); why = (e.error && e.error.message) || ''; } catch (x) {} console.error('tts', r.status, String(why).slice(0, 300)); if (r.status === 401 || r.status === 429 && /quota|credit|billing/i.test(why)) voiceDown(true); const err = new ApiError('upstream', 502); err.http = r.status; err.why = why; throw err; }
  db.addUsage(user.id, today(), 0, text.length, 0);
  return Buffer.from(await r.arrayBuffer());
}

const AUDIO_TYPES = { 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'mp4', 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/x-m4a': 'm4a', 'audio/aac': 'm4a' };
/* speech-to-text: Groq (free, Whisper large v3) when its key is set, otherwise OpenAI */
async function stt(user, buf, mime, seconds, lang, name) {
  const groq = !!C.groqKey;
  if (!groq && !C.openaiKey) throw new ApiError('not_configured', 503);
  const base = String(mime || '').split(';')[0].trim().toLowerCase();
  const ext = AUDIO_TYPES[base];
  if (!ext) throw new ApiError('bad_audio', 415);
  const secs = Math.max(1, Math.round(seconds || buf.length / 4000));
  if (quota(user).sttLeft < secs) throw new ApiError('quota', 402);
  const fd = new FormData();
  fd.append('file', new Blob([buf], { type: base }), 'speech.' + ext);
  fd.append('model', groq ? C.groqModel : 'whisper-1');
  if (lang !== 'auto') fd.append('language', 'en'); /* 'auto' lets the learner ask a question in Uzbek */
  fd.append('response_format', 'verbose_json');
  /* the companion's name is unusual for an English model: hint it so "Aziza" is not heard as "a pizza" */
  fd.append('prompt', (name ? 'Hey ' + name + '! ' : '') + (lang === 'auto' ? 'Hello! Salom, qalaysiz? How are you? Men yaxshiman.' : (name ? name + ', listen.' : '')));
  const r = await withTimeout(groq ? 'https://api.groq.com/openai/v1/audio/transcriptions' : 'https://api.openai.com/v1/audio/transcriptions', { method: 'POST', headers: { authorization: 'Bearer ' + (groq ? C.groqKey : C.openaiKey) }, body: fd }, 45000);
  if (!r.ok) { let why = ''; try { const e = await r.json(); why = (e.error && e.error.message) || ''; } catch (x) {} console.error('Ovoz → matn ✗', r.status, String(why).slice(0, 300)); throw new ApiError('upstream', 502); }
  const j = await r.json();
  const segs = Array.isArray(j.segments) ? j.segments : [];
  /* whisper's average log-probability turned into a rough 0..1 clarity score */
  const conf = segs.length ? Math.exp(segs.reduce((a, s) => a + (s.avg_logprob || 0), 0) / segs.length) : null;
  db.addUsage(user.id, today(), 0, 0, Math.round(j.duration || secs));
  console.log('Ovoz → matn ✓ ' + Math.round(j.duration || secs) + ' s' + (String(j.text || '').trim() ? '' : " (bo'sh: hech narsa eshitilmadi)"));
  return { dur: Math.round((j.duration || secs) * 10) / 10, text: String(j.text || '').trim().slice(0, 2000), conf: conf == null ? null : Math.round(conf * 100) / 100 };
}

/* OpenAI voice: on when the key works. Without credit the Mini App uses the phone's own voice instead. */
let voiceOffUntil = 0;
const voiceDown = (hard) => { if (voiceOffUntil < Date.now()) console.log("jonli ovoz: OpenAI ishlamadi, bepul ovozga (Groq/Gemini) o'tdim"); voiceOffUntil = Date.now() + (hard ? 6 * 60 : 60) * 60000; };
const voiceOn = () => !!C.openaiKey && voiceOffUntil < Date.now();
const anyVoice = () => voiceOn() || freeVoiceOn();
/* at start-up: say "Hi" once to see which free voice works */
async function voiceTest() {
  await local.selfTest();
  if (voiceOn()) return;
  for (const p of ['groq', 'gemini']) {
    if (!(p === 'groq' ? C.groqKey : C.geminiKey)) continue;
    try { const b = p === 'groq' ? await groqSpeak('Hi there!', true) : await geminiSpeak('Hi there!', true, false); if (b.length > 1000) { console.log('Jonli ovoz: ' + p + ' ✓ (bepul)'); return; } }
    catch (e) { freeDown[p] = Date.now() + 15 * 60000; }
  }
  console.log("Jonli ovoz: bepul ovoz ham ishlamadi, Mini App telefon ovozini ishlatadi (Telegram ichida ba'zi telefonlarda ovoz chiqmasligi mumkin).");
}
/* ---------- AI keys that the owner can change from the Mini App ----------
   Keys typed in the app are stored encrypted in the database and win over .env / Railway variables.
   Clearing one goes back to the .env value. Nothing needs a restart. */
const crypto = require('node:crypto');
const KEY_DEFS = [
  { id: 'ANTHROPIC_API_KEY', label: 'Claude', engine: 'anthropic', site: 'console.anthropic.com', paid: true },
  { id: 'GEMINI_API_KEY', label: 'Gemini', engine: 'gemini', site: 'aistudio.google.com' },
  { id: 'GROQ_API_KEY', label: 'Groq', engine: 'groq', site: 'console.groq.com', note: "suhbat + ovozni tanish + jonli ovoz" },
  { id: 'CEREBRAS_API_KEY', label: 'Cerebras', engine: 'cerebras', site: 'cloud.cerebras.ai' },
  { id: 'MISTRAL_API_KEY', label: 'Mistral', engine: 'mistral', site: 'console.mistral.ai' },
  { id: 'OPENROUTER_API_KEY', label: 'OpenRouter', engine: 'openrouter', site: 'openrouter.ai' },
  { id: 'GITHUB_MODELS_TOKEN', label: 'GitHub Models', engine: 'github', site: 'github.com/settings/tokens', note: "GPT-4.1 va DeepSeek bepul: Fine-grained token, ruxsat Models: Read" },
  { id: 'SAMBANOVA_API_KEY', label: 'SambaNova', engine: 'sambanova', site: 'cloud.sambanova.ai', note: 'DeepSeek V3, Llama 70B: bepul va tez' },
  { id: 'NVIDIA_API_KEY', label: 'NVIDIA', engine: 'nvidia', site: 'build.nvidia.com', note: 'DeepSeek, Llama, Qwen: bepul (daqiqasiga 40 ta so\'rov)' },
  { id: 'CLOUDFLARE_AI_KEY', label: 'Cloudflare', engine: 'cloudflare', site: 'dash.cloudflare.com', note: "Shunday yozing: ACCOUNT_ID:API_TOKEN (kuniga 10 000 neyron bepul)" },
  { id: 'COHERE_API_KEY', label: 'Cohere', engine: 'cohere', site: 'dashboard.cohere.com', note: 'Trial kalit: oyiga 1000 so\'rov bepul' },
  { id: 'OPENAI_API_KEY', label: 'OpenAI', engine: 'openai', site: 'platform.openai.com', paid: true, note: 'eng tabiiy ovoz' }
];
/* what each service's keys look like, so a key pasted into the wrong row is caught at once */
const KEY_SHAPE = [
  ['ANTHROPIC_API_KEY', /^sk-ant-/], ['OPENROUTER_API_KEY', /^sk-or-/], ['GROQ_API_KEY', /^gsk_/], ['GEMINI_API_KEY', /^AIza/],
  ['CEREBRAS_API_KEY', /^csk-/], ['NVIDIA_API_KEY', /^nvapi-/], ['GITHUB_MODELS_TOKEN', /^(github_pat_|ghp_|gho_)/],
  ['CLOUDFLARE_AI_KEY', /^[0-9a-f]{32}:/i], ['OPENAI_API_KEY', /^sk-(proj-|svcacct-)/]
];
function keyMismatch(id, v) {
  const mine = KEY_SHAPE.find(([k]) => k === id), owner = KEY_SHAPE.find(([k, re]) => re.test(v));
  if (owner && owner[0] !== id) return { looks: owner[0] };
  if (mine && !mine[1].test(v) && !(id === 'OPENAI_API_KEY' && /^sk-[A-Za-z0-9]/.test(v))) return { looks: '' };
  return null;
}
const ENV0 = {}; KEY_DEFS.forEach((k) => { ENV0[k.id] = process.env[k.id] || ''; });
const SAVED = {};
const boxKey = () => crypto.createHash('sha256').update('qumri-keys|' + (process.env.BOT_TOKEN || '')).digest();
function seal(text) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', boxKey(), iv);
  const enc = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64');
}
function unseal(b64) {
  try { const b = Buffer.from(b64, 'base64'), d = crypto.createDecipheriv('aes-256-gcm', boxKey(), b.subarray(0, 12)); d.setAuthTag(b.subarray(12, 28)); return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'); }
  catch (e) { return ''; }
}
function applyKeys() {
  KEY_DEFS.forEach((k) => { process.env[k.id] = SAVED[k.id] || ENV0[k.id] || ''; });
  C.anthropicKey = process.env.ANTHROPIC_API_KEY; C.openaiKey = process.env.OPENAI_API_KEY; C.geminiKey = process.env.GEMINI_API_KEY; C.groqKey = process.env.GROQ_API_KEY;
}
function loadKeys() {
  let n = 0;
  KEY_DEFS.forEach((k) => { const v = db.kvGet('key:' + k.id); if (v) { const t = unseal(v); if (t) { SAVED[k.id] = t; n++; } } });
  applyKeys();
  if (n) console.log('Mini App orqali kiritilgan kalitlar: ' + n + ' ta');
}
const mask = (v) => (v ? '••••' + v.slice(-4) : '');
function keyList() {
  return KEY_DEFS.map((k) => ({ id: k.id, label: k.label, site: k.site, paid: !!k.paid, note: k.note || '',
    source: SAVED[k.id] ? 'app' : ENV0[k.id] ? 'env' : '', masked: mask(SAVED[k.id] || ENV0[k.id]),
    resting: !!(resting.get(k.engine) > Date.now()), until: resting.get(k.engine) > Date.now() ? resting.get(k.engine) : 0 }));
}
function setKey(id, value) {
  const def = KEY_DEFS.find((k) => k.id === id); if (!def) throw new ApiError('bad_key_id');
  const v = String(value || '').trim();
  if (v && !/^[\x21-\x7e]{10,300}$/.test(v)) throw new ApiError('bad_key_format');
  const mm = v && keyMismatch(id, v);
  if (mm) { const e = new ApiError('wrong_service'); e.looks = mm.looks ? (KEY_DEFS.find((k) => k.id === mm.looks) || {}).label : ''; throw e; }
  if (v) { SAVED[id] = v; db.kvSet('key:' + id, seal(v)); } else { delete SAVED[id]; db.kvDel('key:' + id); }
  applyKeys();
  /* forget everything learned about the old key */
  resting.delete(def.engine); delete speed[def.engine]; delete picked[def.engine]; delete avail[def.engine];
  [...modelRest.keys()].forEach((k) => { if (k.startsWith(def.engine + '|')) modelRest.delete(k); });
  if (id === 'GROQ_API_KEY') { groqTtsModel = ''; delete freeDown.groq; }
  if (id === 'GEMINI_API_KEY') { geminiTtsModel = ''; geminiTtsList = null; delete freeDown.gemini; geminiFound = null; }
  if (id === 'OPENAI_API_KEY') voiceOffUntil = 0;
  console.log('Kalit yangilandi: ' + def.label + (v ? ' (' + mask(v) + ')' : " (o'chirildi)"));
  /* measure the new key right away, so a working paid AI takes the lead without a restart */
  return keyList();
}
/* save a key and test it right away, so the owner sees at once whether it works */
async function setKeyChecked(id, value) {
  const keys = setKey(id, value);
  const def = KEY_DEFS.find((k) => k.id === id);
  if (!String(value || '').trim() || !ENGINES[def.engine]) return { keys };
  const r = (await Promise.race([checkAI([def.engine]), new Promise((ok) => setTimeout(() => ok([{ status: 'slow' }]), 25000))]))[0] || {};
  if (r.status === 'fail') resting.set(def.engine, Date.now() + 10 * 60000);
  return { keys: keyList(), check: r };
}
/* everything at once: every AI, speech-to-text and the live voice */
async function checkAll() {
  const ai = await checkAI();
  const voice = { stt: C.groqKey ? 'groq' : C.openaiKey ? 'openai' : '', tts: '' };
  if (C.openaiKey) voiceOffUntil = 0;
  if (C.openaiKey) { try { const r = await withTimeout('https://api.openai.com/v1/audio/speech', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + C.openaiKey }, body: JSON.stringify({ model: 'gpt-4o-mini-tts', voice: 'shimmer', input: 'Hi!', response_format: 'mp3' }) }, 20000); if (r.ok) voice.tts = 'openai'; else voiceDown(); } catch (e) { voiceDown(); } }
  if (!voice.tts && local.available()) { try { await local.speak('Hi!', true, 'mp3', 1); voice.tts = 'Piper (serverning o\'zida, bepul, limitsiz)'; } catch (e) { voice.localWhy = 'ishlamadi'; } }
  if (!voice.tts) for (const p of ['groq', 'gemini']) {
    if (!(p === 'groq' ? C.groqKey : C.geminiKey)) continue;
    delete freeDown[p];
    try { const b = p === 'groq' ? await groqSpeak('Hi!', true) : await geminiSpeak('Hi!', true, false); if (b.length > 500) { voice.tts = p; break; } }
    catch (e) { freeDown[p] = Date.now() + 15 * 60000; voice[p + 'Why'] = whyText(e); }
  }
  return { ai, voice, order: order(), keys: keyList() };
}

/* ---------- real songs: YouTube video ids for a search (YOUTUBE_API_KEY if set, else the public results page) ---------- */
async function ytFind(q) {
  const key = 'yt:' + q.toLowerCase();
  try { const c = JSON.parse(db.kvGet(key) || 'null'); if (c && c.ids && c.ids.length && Date.now() - c.at < 30 * 864e5) return c.ids; } catch (e) {}
  let ids = [];
  if (process.env.YOUTUBE_API_KEY) {
    try {
      const r = await withTimeout('https://www.googleapis.com/youtube/v3/search?' + new URLSearchParams({ part: 'id', type: 'video', videoEmbeddable: 'true', maxResults: '6', q, key: process.env.YOUTUBE_API_KEY }), {}, 12000);
      if (r.ok) ids = ((await r.json()).items || []).map((x) => x.id && x.id.videoId).filter(Boolean);
    } catch (e) { console.error('youtube api', e.name); }
  }
  if (!ids.length) {
    const r = await withTimeout('https://www.youtube.com/results?' + new URLSearchParams({ search_query: q, hl: 'en', gl: 'US' }), { headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36', 'accept-language': 'en-US,en;q=0.9' } }, 12000);
    const html = await r.text();
    const seen = new Set(); const re = /"videoRenderer":\{"videoId":"([\w-]{11})"/g; let m;
    while ((m = re.exec(html)) && seen.size < 6) seen.add(m[1]);
    if (!seen.size) { const re2 = /"videoId":"([\w-]{11})"/g; while ((m = re2.exec(html)) && seen.size < 6) seen.add(m[1]); }
    ids = [...seen];
  }
  if (!ids.length) throw new ApiError('yt', 502);
  db.kvSet(key, JSON.stringify({ ids, at: Date.now() }));
  return ids;
}
async function ytTest() {
  try { const ids = await ytFind('What a Wonderful World Louis Armstrong lyrics'); console.log("Haqiqiy qo'shiqlar (YouTube): ishlayapti ✓ " + ids.length + ' ta'); }
  catch (e) { console.log("Haqiqiy qo'shiqlar (YouTube): qidiruv ishlamadi (" + (e.code || e.name) + "), ilova YouTube havolasini ochadi"); }
}
module.exports = { local, setKeyChecked, ytFind, ytTest, C, keyList, setKey, loadKeys, checkAll, provider, selfTest, voiceTest, anyVoice, voiceOn, today, isPremium, quota, runAI, tts, stt, ApiError, prompts };
