(() => {
const $ = id => document.getElementById(id);
const q = $('q'), feed = $('feed');
function el(tag, cls, text){ const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
function btn(cls, text, fn){ const b = el('button', cls, text); b.type = 'button'; b.onclick = fn; return b; }
const P = window.QumriPrompts;

/* ================= where Qumri runs ================= */
const TG = (window.Telegram && window.Telegram.WebApp && window.Telegram.WebApp.initData) ? window.Telegram.WebApp : null;
const SERVER = !!TG;
const inViewer = !TG && !!(window.claude && window.claude.use);

/* ================= storage (+ server sync inside Telegram) ================= */
const SYNC_KEYS = ['words','days','settings','lastDay','chat','mistakes','flu','tests','story','lesson','lessonDays','speak','gram'];
let syncT = null, syncBase = 0, synced = false;
const LS = {
  get(k, d){ try { const v = localStorage.getItem('qumri_'+k); return v == null ? d : JSON.parse(v); } catch(e){ return d; } },
  set(k, v){ try { localStorage.setItem('qumri_'+k, JSON.stringify(v)); } catch(e){} if (SERVER && SYNC_KEYS.includes(k)){ markDirty(k); clearTimeout(syncT); syncT = setTimeout(pushState, 2500); } }
};
async function api(path, body, raw, ms){
  const headers = { 'X-Init-Data': TG.initData };
  if (raw) headers['content-type'] = raw; else if (body !== undefined) headers['content-type'] = 'application/json';
  const o = { method: body === undefined ? 'GET' : 'POST', headers, body: raw ? body : body !== undefined ? JSON.stringify(body) : undefined };
  if (path === '/api/state' && o.body && o.body.length < 60000) o.keepalive = true; /* still sent when the app is being closed */
  if (ms && window.AbortController){ const ac = new AbortController(); setTimeout(() => ac.abort(), ms); o.signal = ac.signal; }
  let r; try { r = await fetch(path, o); } catch(e){ const err = new Error('net'); err.code = o.signal && o.signal.aborted ? 'slow' : 'net'; throw err; }
  if (!r.ok){ let j = {}; try { j = await r.json(); } catch(e){} const err = new Error(j.error || 'http'); err.data = j; err.code = j.error || (r.status === 429 ? 'rate_limited' : r.status === 401 ? 'auth' : 'http'); throw err; }
  return r;
}
/* ================= o'qilishi: how English reads in Uzbek letters ("deadline" → "dedlayn") =================
   PRON (web/pron.js) holds the words the app's own texts use; inside Telegram the server's full
   dictionary (126 000 words) fills in the rest, and the answers are kept on the phone. */
const pronMore = LS.get('pron2', {});
const pronAsk = new Set(); let pronT = null, pronWait = [];
const pClean = w => String(w).toLowerCase().replace(/[’`]/g, "'").replace(/^'+|'+$/g, '');
function pronWord(w){
  w = pClean(w); if (!w) return '';
  const get = x => (typeof PRON !== 'undefined' && PRON[x]) || pronMore[x];
  let r = get(w);
  if (r) return r;
  if (w.endsWith("'s") && (r = get(w.slice(0, -2)))) return r + 'z';
  if (/[^s]s$/.test(w) && (r = get(w.slice(0, -1)))) return r + (/[ptkfs]$/.test(r) ? 's' : 'z');
  if (SERVER && !(w in pronMore) && /^[a-z][a-z']{0,30}$/.test(w)) pronAsk.add(w);
  return '';
}
/* a word or a sentence; null when nothing is known. Unknown words in a sentence keep their spelling. */
function uzr(t){
  t = String(t || '').replace(/\(.*?\)/g, ''); let known = 0, all = 0;
  const out = t.replace(/[A-Za-z][A-Za-z'’]*/g, (x, at) => {
    all++; let r = pronWord(x); if (r) known++; else r = x.toLowerCase();
    return all > 1 && /^\s*$|[.!?]\s*$/.test(t.slice(0, at)) ? r.charAt(0).toUpperCase() + r.slice(1) : r;
  }).replace(/\s+/g, ' ').trim();
  if (!known) return null;
  return all > 1 ? out.charAt(0).toUpperCase() + out.slice(1) : out;
}
function pronFetch(){
  pronT = null; if (!pronAsk.size) return;
  const list = [...pronAsk].slice(0, 60); list.forEach(w => pronAsk.delete(w));
  api('/api/pron?w=' + encodeURIComponent(list.join(','))).then(r => r.json()).then(j => {
    list.forEach(w => { pronMore[w] = (j.pron && j.pron[w]) || ''; });
    const keys = Object.keys(pronMore); if (keys.length > 4000) keys.slice(0, keys.length - 4000).forEach(k => delete pronMore[k]);
    LS.set('pron2', pronMore);
    const w = pronWait; pronWait = []; w.forEach(f => f());
    if (pronAsk.size) pronT = setTimeout(pronFetch, 300);
  }).catch(() => { pronWait = []; });
}
/* the reading as a small line under the English: "🔤 dedlayn" */
function rdEl(t, cls){
  const e = el('div', cls || 'rd');
  const fill = () => { const r = uzr(t); e.textContent = r ? (cls === 'rdl' ? r : cls === 'rdi' ? ' [' + r + ']' : '🔤 ' + r) : ''; e.hidden = !r; };
  /* tap: what the special letters mean */
  e.onclick = ev => { ev.stopPropagation(); status('', "🔤 th: tilni tishlar orasiga qo'yib (think, the) · w: lablarni dumaloqlab (work) · o'r: «bird» dagi tovush"); };
  const before = pronAsk.size; fill();
  if (pronAsk.size > before || [...String(t).matchAll(/[A-Za-z][A-Za-z'’]*/g)].some(m => pronAsk.has(pClean(m[0])))){ pronWait.push(fill); if (!pronT) pronT = setTimeout(pronFetch, 250); }
  return e;
}
/* only what changed is sent; the list of unsent changes survives closing the app, so progress
   made just before closing (on a slow phone network) is sent the next time the app opens */
let dirtyV = 0;
const dirtyKeys = () => { try { return JSON.parse(localStorage.getItem('qumri__dirty') || '[]').filter(k => SYNC_KEYS.includes(k)); } catch(e){ return []; } };
function markDirty(k){ dirtyV++; const d = dirtyKeys(); if (!d.includes(k)){ d.push(k); try { localStorage.setItem('qumri__dirty', JSON.stringify(d)); } catch(e){} } }
function statePayload(keys, base){ const d = { _base: base }; keys.forEach(k => d[k] = LS.get(k, null)); return d; }
function pushState(){
  syncT = null; if (!synced) return; const keys = dirtyKeys(); if (!keys.length) return;
  const v = dirtyV;
  api('/api/state', statePayload(keys, syncBase)).then(() => { pushTries = 0; if (v === dirtyV) try { localStorage.removeItem('qumri__dirty'); } catch(e){} }, () => { /* server restarting or no internet: try again a bit later */ if (++pushTries <= 5 && !syncT) syncT = setTimeout(pushState, 10000 * pushTries); });
}
/* left over from the last visit: send it before the server's copy is loaded */
async function pushLeftover(){
  const keys = dirtyKeys(), base = +localStorage.getItem('qumri__base') || 0; if (!keys.length || !base) return;
  try { await api('/api/state', statePayload(keys, base), undefined, 20000); localStorage.removeItem('qumri__dirty'); } catch(e){}
}
let pushTries = 0;

const settings = Object.assign({ level:'B1', goal:10, rate:0.85, voice:'', key:'', oakey:'', readUz:true, handsfree:true, style:'samimiy', topic:'free', corrections:'all', calm:true, lang:'both', gender:'auto', ptt:true }, LS.get('settings', {}));
if (!P.pick(P.STYLES, settings.style)) settings.style = 'samimiy';
if (!P.pick(P.TOPICS, settings.topic)) settings.topic = 'free';
const styleDef = () => P.pick(P.STYLES, settings.style, P.STYLES.samimiy);
const saveSettings = () => LS.set('settings', settings);
let words = LS.get('words', []), days = LS.get('days', {}), chat = LS.get('chat', []), mistakes = LS.get('mistakes', []), flu = LS.get('flu', {}), tests = LS.get('tests', []);
const applyCalm = () => document.documentElement.classList.toggle('calm', settings.calm !== false);
applyCalm();

/* ================= companion (character) ================= */
const CH = window.QumriChars;
settings.char = Object.assign({ id:'nur', color:'', acc:'none', name:'' }, settings.char || {});
const charDef = () => CH.CHARS[settings.char.id] || CH.CHARS.qumri;
const cname = () => settings.char.name || charDef().name;
const charVoice = () => P.voiceFor(settings.char.id, settings.gender);
function paintChar(){ CH.paint(q, settings.char); $('brand').textContent = cname(); document.title = cname() + ' Speaking'; }
paintChar();

/* ================= Qumri's face ================= */
const EMOS = ['neutral','happy','excited','love','proud','thinking','gentle','surprised','sad','laughing','listening','sleepy'];
let idleT, swapT, busy = false, speaking = false, listening = false, room = 'talk';
/* the light behind the companion takes the colour of its mood */
const MOODC = { happy:'#7FD6FF', excited:'#FFC94A', laughing:'#FFC94A', proud:'#FFD25E', love:'#FF7DB2', thinking:'#9C8CFF', gentle:'#7FE0CF', surprised:'#9FF0FF', sad:'#7F9CC9', sleepy:'#8A94B0', listening:'#5EEAD4', neutral:'#7FD6FF' };
function setEmo(e){
  const cw = q.parentElement; if (cw) cw.style.setProperty('--mood', MOODC[e] || MOODC.happy);
  if (q.dataset.emo === e) return;
  const eyes = q.querySelector('.eyes');
  eyes.classList.add('swap'); clearTimeout(swapT);
  swapT = setTimeout(() => { q.dataset.emo = e; requestAnimationFrame(() => eyes.classList.remove('swap')); }, 110);
}
const HAPTIC = { excited:'success', proud:'success', love:'success', gentle:'warning', sad:'warning' };
function emote(e){
  e = EMOS.includes(e) ? e : 'happy'; setEmo(e);
  if (TG && TG.HapticFeedback && HAPTIC[e]) try { TG.HapticFeedback.notificationOccurred(HAPTIC[e]); } catch(x){}
  if (['excited','proud','love'].includes(e)) feathers(q, e === 'love' ? 8 : 12);
  clearTimeout(idleT); idleT = setTimeout(() => { if (!busy && !speaking && !listening) setEmo('sleepy'); }, 120000);
}
/* eyes wander, follow the pointer, and look at you while you talk */
function lookAt(dx, dy){ const look = q.querySelector('.look'); if (look) look.style.transform = `translate(${dx.toFixed(1)}px,${dy.toFixed(1)}px)`; }
let lastPointer = 0;
document.addEventListener('pointermove', e => {
  const r = q.getBoundingClientRect(); if (!r.width) return;
  const cx = r.left + r.width/2, cy = r.top + r.height*0.42;
  const dx = Math.max(-1, Math.min(1, (e.clientX - cx)/300)), dy = Math.max(-1, Math.min(1, (e.clientY - cy)/300));
  lookAt(dx*6, dy*4); lastPointer = Date.now();
});
setInterval(() => {
  if (Date.now() - lastPointer < 3000) return;
  if (listening) return lookAt(0, 3);
  if (speaking) return lookAt(0, 0);
  if (Math.random() < 0.55) lookAt((Math.random()*2-1)*6, (Math.random()*2-1)*3);
  if (!settings.calm && !busy && q.dataset.emo === 'happy' && Math.random() < 0.18){ q.classList.add('hop'); setTimeout(() => q.classList.remove('hop'), 520); }
}, 2600);
/* little feathers fly out when Qumri is happy with you */
function feathers(from, n){
  if (settings.calm || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const r = from.getBoundingClientRect(), main = settings.char.color || charDef().color, colors = [main, 'var(--saffron)', 'var(--cheek)', 'var(--teal)'];
  for (let i = 0; i < n; i++){
    const f = el('i','feather');
    f.style.left = (r.left + r.width/2) + 'px'; f.style.top = (r.top + r.height/2) + 'px';
    f.style.background = colors[i % colors.length];
    f.style.setProperty('--dx', (Math.random()*240-120) + 'px'); f.style.setProperty('--dy', (Math.random()*-160-40) + 'px'); f.style.setProperty('--r', (Math.random()*540-270) + 'deg');
    f.style.animationDelay = (Math.random()*0.15) + 's';
    document.body.append(f); setTimeout(() => f.remove(), 1900);
  }
}
q.addEventListener('click', () => { if (busy || speaking || listening) return; const prev = q.dataset.emo; emote('laughing'); feathers(q, 5); setTimeout(() => { if (q.dataset.emo === 'laughing') setEmo(prev === 'sleepy' ? 'happy' : prev); }, 1100); });
function status(cls, text){ $('status').className = 'status ' + (cls||''); $('statusText').textContent = text; }

/* ================= daily goal & streak ================= */
const dkey = d => d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');
const today = () => dkey(new Date());
const addDays = (n) => { const d = new Date(); d.setDate(d.getDate()+n); return dkey(d); };
let lastAct = 0;
function activity(){
  const now = Date.now();
  if (lastAct && now - lastAct < 180000){ const k = today(); days[k] = (days[k]||0) + (now - lastAct); LS.set('days', days); }
  lastAct = now; renderGoal();
}
const mins = k => Math.floor((days[k]||0)/60000);
function streak(){ let n = 0; const d = new Date(); if (mins(dkey(d)) < 1) d.setDate(d.getDate()-1); while (mins(dkey(d)) >= 1){ n++; d.setDate(d.getDate()-1); } return n; }
function renderGoal(){
  const t = mins(today()), g = +settings.goal;
  $('streakNum').textContent = streak(); $('goalText').textContent = `${Math.min(t,g)}/${g}`;
  $('goalRing').style.setProperty('--p', Math.min(100, Math.round(t/g*100)));
  if (t >= g && !LS.get('goalDone_'+today(), false)){ LS.set('goalDone_'+today(), true); emote('excited'); status('', `Bugungi maqsad bajarildi! ${streak()} kun ketma-ket.`); }
}

/* ================= AI backends ================= */
let sample = null, quota = null;
if (inViewer) window.claude.use('sample').then(s => { sample = s; if (!s) $('keyBox').hidden = false; });
else if (!SERVER) $('keyBox').hidden = false;
async function askClaude(messages, max){
  if (sample){ const { text } = await sample(messages, { cache:false, modelTier:'quick' }); return text; }
  const key = (settings.key||'').trim();
  if (!key){ const e = new Error('no_key'); e.code = 'no_key'; throw e; }
  const r = await fetch('https://api.anthropic.com/v1/messages', { method:'POST',
    headers:{ 'content-type':'application/json', 'x-api-key':key, 'anthropic-version':'2023-06-01', 'anthropic-dangerous-direct-browser-access':'true' },
    body: JSON.stringify({ model:'claude-haiku-5-5', max_tokens:max || 600, messages }) });
  if (!r.ok){ const e = new Error('http'); e.code = r.status === 401 ? 'bad_key' : 'http'; throw e; }
  const j = await r.json(); return (j.content||[]).map(c => c.text||'').join('');
}
/* one door for every AI call: inside Telegram only the type and data go to our server */
async function ai(type, payload){
  if (SERVER){ const r = await api('/api/ai', { type, payload }); const j = await r.json(); quota = j.quota || quota; renderQuota(); return j.text || ''; }
  const b = P.build(type, payload); return askClaude(b.messages, b.max);
}
function parseJSON(t, fb){ const m = String(t).match(/\{[\s\S]*\}/); if (m) try { return JSON.parse(m[0]); } catch(e){} return fb; }
function renderQuota(){ if (SERVER && quota && !quota.premium && quota.left <= 5) $('hint').textContent = `Bugun ${quota.left} ta bepul javob qoldi`; }
function errText(e){
  return e.code === 'no_key' ? "Gaplashish uchun Sozlamalarga Anthropic API kalitini kiriting."
    : e.code === 'bad_key' ? "API kaliti noto'g'ri. Sozlamalarda tekshiring."
    : e.code === 'not_granted' ? "Ruxsat berilmadi. Sahifani yangilab, ruxsat bering."
    : e.code === 'rate_limited' ? "Biroz shoshildik. Bir necha soniyadan keyin qayta urinib ko'ring."
    : e.code === 'quota' ? "Bugungi bepul suhbat tugadi. Ertaga yana gaplashamiz!"
    : e.code === 'auth' ? "Mini Appni yopib, qayta oching."
    : e.code === 'busy' ? "Server hozir band. Bir daqiqadan keyin qayta urinib ko'ring."
    : e.code === 'upstream' ? "AI hozir javob bermadi. Bir ozdan keyin qayta urinib ko'ring."
    : "Internet bilan muammo bo'ldi. Qayta urinib ko'ring.";
}

/* ================= voice out ================= */
let voices = [];
function loadVoices(){
  if (!('speechSynthesis' in window)) return;
  voices = speechSynthesis.getVoices().filter(v => /^en/i.test(v.lang));
  const pref = v => /(natural|neural|samantha|zira|aria|jenny|libby|sonia|google uk english female|google us english)/i.test(v.name) ? 0 : 1;
  voices.sort((a,b) => pref(a)-pref(b));
  const sel = $('voice'); sel.innerHTML = '';
  voices.forEach(v => { const o = el('option', null, `${v.name} (${v.lang})`); o.value = v.name; sel.append(o); });
  if (!voices.length) sel.append(el('option', null, 'Ingliz ovozi topilmadi'));
  if (settings.voice && voices.some(v => v.name === settings.voice)) sel.value = settings.voice;
}
if ('speechSynthesis' in window){ loadVoices(); speechSynthesis.onvoiceschanged = loadVoices; }
let serverVoice = true; /* false when the server has no OpenAI key: then the browser voice speaks */
const useAIVoice = () => SERVER ? serverVoice : (!inViewer && (settings.oakey||'').trim());
if (SERVER) $('voiceLabel').hidden = true;

let audioEl = null, speakToken = 0, actx = null, uzAIDown = 0; /* Uzbek voice failed: skip it for a while (text stays on screen) */
function setTalking(on){
  speaking = on; q.classList.toggle('talking', on);
  if (on){ status('speaking', cname() + ' gapiryapti…'); $('talk').classList.remove('on'); }
}
function stopSpeaking(){
  speakToken++;
  if ('speechSynthesis' in window) speechSynthesis.cancel();
  if (audioEl){ audioEl.pause(); audioEl.onended = audioEl.onerror = null; audioEl = null; }
  stopClip();
  q.style.setProperty('--open', 0); q.classList.remove('lipsync'); setTalking(false);
}
const MOOD = { excited:'very excited and bubbly', proud:'proud and cheering', love:'soft and affectionate', gentle:'gentle and patient', sad:'soft and caring', surprised:'surprised and amazed', laughing:'giggling and playful', thinking:'curious and thoughtful' };
const ttsCache = new Map();
/* the speed is made on the server (the voice is synthesised slower), never by speeding up playback:
   the phone's time-stretching swallowed the first word of the sentence */
const spd = r => Math.round(Math.max(0.6, Math.min(1.3, +r || +settings.rate || 1)) * 20) / 20;
/* the speed chosen in settings scales every voice: a part's own rate (0.75 slow repeat, 0.85 words...) is relative to normal 0.95 */
const RATES = [0.7, 0.8, 0.85, 0.95, 1.05, 1.2], RATE_NAMES = ['Juda sekin', 'Sekin', 'Biroz sekin', "O'rtacha", 'Tez', 'Juda tez'];
const effRate = base => spd((+base || 0.95) * (+settings.rate || 0.85) / 0.95);
async function ttsBlob(text, uz, g, speed){
  speed = spd(uz ? settings.rate : speed);
  const emo = q.dataset.emo, voice = g ? P.voiceFor(settings.char.id, g) : charVoice(), key = 'v4' + voice + settings.style + (uz?'u':'e') + speed + '|' + text; /* not by mood: the same word must not be fetched again when the face changes */
  if (ttsCache.has(key)) return ttsCache.get(key);
  /* the promise is kept, so a word asked for twice (prefetch + play) is fetched once */
  const job = ttsFetch(text, uz, emo, voice, speed).catch(e => { ttsCache.delete(key); throw e; });
  if (ttsCache.size > 200) ttsCache.delete(ttsCache.keys().next().value);
  ttsCache.set(key, job); return job;
}
async function ttsFetch(text, uz, emo, voice, speed){
  let r;
  /* never wait long for a voice: a slow Uzbek voice used to freeze "listen to all" */
  if (SERVER) r = await api('/api/tts', { text, uz:!!uz, emotion:emo, speed, voice, style:settings.style }, undefined, uz ? 9000 : 20000);
  else {
    r = await fetch('https://api.openai.com/v1/audio/speech', { method:'POST', headers:{ 'content-type':'application/json', authorization:'Bearer '+settings.oakey.trim() },
      body: JSON.stringify({ model:'gpt-4o-mini-tts', voice, input:text, response_format:'mp3', speed:+settings.rate,
        instructions:(uz ? 'Speak in Uzbek (the text is Uzbek in Latin script), like a caring friend. ' : 'Speak natural, relaxed conversational English like a friend on a phone call. ') + 'You are ' + cname() + ', ' + (P.CHARACTERS[settings.char.id] || P.CHARACTERS.qumri).persona + '. ' + (uz ? '' : 'Speaking style: ' + styleDef().tts + '. ') + 'Mood: ' + (MOOD[emo] || 'cheerful and warm') + '.' }) });
    if (!r.ok) throw new Error('tts');
  }
  return r.blob();
}
/* fetch the next sounds in the background, so a word plays the moment it is asked for */
function prefetchVoice(texts, speed){
  if (!useAIVoice()) return;
  texts.filter(Boolean).slice(0, 4).forEach((t, i) => setTimeout(() => ttsBlob(String(t).trim(), false, undefined, effRate(speed || 0.85)).catch(() => {}), i * 150));
}
/* one audio element for all speech: phones allow it to play once the user has touched the screen */
let player = null, playerAn = null, playerGain = null, audioUnlocked = false;
/* loudness of all speech, 5-100% (the AI voices come out loud on many phones) */
const vol = () => Math.max(0.05, Math.min(1, settings.volume == null ? 0.6 : +settings.volume));
function applyVolume(){ if (clipGain) clipGain.gain.value = vol(); if (playerGain) playerGain.gain.value = vol(); if (player) player.volume = playerGain ? 1 : vol(); }
function getPlayer(){ if (!player){ player = new Audio(); player.preload = 'auto'; player.setAttribute('playsinline', ''); } return player; }
const SILENT = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=';
/* Phones and Bluetooth speakers switch the sound off after a few seconds of quiet and need about half a second
   to wake up, so the first word of the next sentence was lost. While Qumri speaks (and 25 s after) a hiss far
   too quiet to hear keeps the sound path awake. */
let warmSrc = null, warmGain = null, warmT = null, warmAt = 0;
function warmOn(){
  clearTimeout(warmT); warmT = setTimeout(warmOff, 25000);
  if (warmSrc || listening) return;
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)(); if (actx.state === 'suspended') actx.resume();
    const b = actx.createBuffer(1, actx.sampleRate, actx.sampleRate), d = b.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * 0.0005;
    warmSrc = actx.createBufferSource(); warmSrc.buffer = b; warmSrc.loop = true;
    warmGain = actx.createGain(); warmGain.gain.value = 1; warmSrc.connect(warmGain); warmGain.connect(actx.destination);
    warmSrc.start(); warmAt = Date.now();
  } catch(e){ warmSrc = null; }
}
function warmOff(){ clearTimeout(warmT); if (warmSrc){ try { warmSrc.stop(); warmSrc.disconnect(); } catch(e){} warmSrc = null; } }
/* wait until the sound path has been awake for 0.6 s */
const warmWait = () => { const w = warmAt + 600 - Date.now(); return w > 0 ? sleep(w) : Promise.resolve(); };
function unlockAudio(){
  if (audioUnlocked) return; audioUnlocked = true;
  const a = getPlayer(); a.src = SILENT; a.play().catch(() => { audioUnlocked = false; });
  try { actx = actx || new (window.AudioContext || window.webkitAudioContext)(); if (actx.state === 'suspended') actx.resume(); } catch(e){}
}
['pointerdown','touchend','keydown'].forEach(ev => document.addEventListener(ev, unlockAudio, { capture:true, passive:true }));
/* Android (Telegram's WebView): sound sent through Web Audio starts late and loses its first syllables,
   so there the plain audio element plays it (its own volume), and the mouth moves by a simple rhythm */
const PLAIN_AUDIO = /android/i.test(navigator.userAgent);
function lipSync(audio){
  if (PLAIN_AUDIO){
    applyVolume(); q.classList.add('lipsync'); const t0 = performance.now();
    const loop = () => {
      if (!audio || audio.paused || audio.ended){ q.style.setProperty('--open', 0); q.classList.remove('lipsync'); return; }
      const t = (performance.now() - t0) / 1000; q.style.setProperty('--open', Math.max(0, 0.35 + 0.35 * Math.sin(t * 13) * Math.sin(t * 3.1)).toFixed(2)); requestAnimationFrame(loop);
    };
    audio.addEventListener('playing', () => requestAnimationFrame(loop), { once: true });
    return;
  }
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)(); if (actx.state === 'suspended') actx.resume();
    if (!playerAn){ const src = actx.createMediaElementSource(audio); playerAn = actx.createAnalyser(); playerAn.fftSize = 512; playerGain = actx.createGain(); src.connect(playerGain); playerGain.connect(playerAn); playerAn.connect(actx.destination); }
    applyVolume();
    const an = playerAn;
    const buf = new Uint8Array(an.fftSize); q.classList.add('lipsync');
    const loop = () => {
      if (!audio || audio.paused || audio.ended){ q.style.setProperty('--open', 0); q.classList.remove('lipsync'); return; }
      an.getByteTimeDomainData(buf); let s = 0; for (let i = 0; i < buf.length; i++){ const v = (buf[i]-128)/128; s += v*v; }
      q.style.setProperty('--open', Math.min(1, Math.sqrt(s/buf.length)*6.5).toFixed(2)); requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  } catch(e){}
}
/* The voice is played through Web Audio: the clip is decoded first and then mixed, sample-exact, into a sound
   stream that is already running (the quiet hiss above). An <audio> element on Android starts its own stream
   and the phone lost the first word (the subject of the sentence) while that stream was starting. */
const decoded = new WeakMap();
let clip = null, clipGain = null, clipAn = null;
const decodeBlob = b => { if (!decoded.has(b)) decoded.set(b, b.arrayBuffer().then(ab => new Promise((res, rej) => actx.decodeAudioData(ab, res, rej)))); return decoded.get(b); };
function stopClip(){ if (clip){ const c = clip; clip = null; try { c.src.onended = null; c.src.stop(); } catch(e){} c.done(); } }
function playClip(buf, rate){
  return new Promise(res => {
    if (!clipGain){ clipGain = actx.createGain(); clipAn = actx.createAnalyser(); clipAn.fftSize = 512; clipGain.connect(clipAn); clipAn.connect(actx.destination); }
    clipGain.gain.value = vol();
    const src = actx.createBufferSource(); src.buffer = buf; src.playbackRate.value = rate; src.connect(clipGain);
    let fin = false, guard = null;
    const done = () => { if (fin) return; fin = true; clearTimeout(guard); if (clip && clip.src === src) clip = null; q.style.setProperty('--open', 0); q.classList.remove('lipsync'); res(); };
    clip = { src, done }; src.onended = done;
    guard = setTimeout(done, buf.duration * 1000 / rate + 2500);
    src.start(actx.currentTime + 0.06);
    const an = clipAn, a = new Uint8Array(an.fftSize); q.classList.add('lipsync');
    const loop = () => { if (fin) return; an.getByteTimeDomainData(a); let t = 0; for (let i = 0; i < a.length; i++){ const v = (a[i] - 128) / 128; t += v * v; } q.style.setProperty('--open', Math.min(1, Math.sqrt(t / a.length) * 6.5).toFixed(2)); requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
  });
}
function sayAI(text, uz, g, speed){
  return ttsBlob(text, uz, g, speed).then(async b => {
    /* the audio path must be awake before playing, or the start of the sentence is lost */
    try { if (actx && actx.state === 'suspended') await Promise.race([actx.resume(), sleep(400)]); } catch(e){}
    warmOn(); await warmWait();
    const pr = /wav/i.test(b.type || '') ? spd(speed) / spd(settings.rate) : 1;
    if (actx && actx.state === 'running' && warmSrc){
      let buf = null; try { buf = await decodeBlob(b); } catch(e){}
      if (buf) return playClip(buf, Math.max(0.6, Math.min(1.5, pr))).then(() => null);
    }
    return b;
  }).then(b => !b ? null : new Promise(res => {
    const url = URL.createObjectURL(b); audioEl = getPlayer(); audioEl.src = url;
    /* only a voice that could not be made at this speed (Gemini/Groq WAV) is slowed down on the phone */
    const pr = /wav/i.test(b.type || '') ? spd(speed) / spd(settings.rate) : 1;
    try { audioEl.playbackRate = Math.max(0.6, Math.min(1.5, pr)); audioEl.preservesPitch = true; } catch(e){}
    applyVolume();
    let fin = false, guard = setTimeout(() => done(), 25000);
    const done = () => { if (fin) return; fin = true; clearTimeout(guard); URL.revokeObjectURL(url); res(); };
    /* some phones never fire "ended": stop waiting a moment after the clip should be over */
    const a = audioEl; a.onloadedmetadata = () => { const d = a.duration; if (isFinite(d) && d > 0){ clearTimeout(guard); guard = setTimeout(done, d * 1000 / (a.playbackRate || 1) + 2500); } };
    audioEl.onended = audioEl.onerror = done;
    lipSync(audioEl);
    audioEl.play().catch(() => { status('', "Ovozni yoqish uchun ekranga bir marta bosing 🔊"); audioUnlocked = false; done(); });
  }));
}
/* Uzbek has no browser voice almost anywhere; a Turkish voice reads Uzbek Latin text understandably. */
/* browsers don't say whether a voice is a man or a woman: guess from well-known voice names */
const MALE_V = /(\bmale\b|david|daniel|guy|alex\b|fred|george|ryan|mark|james|thomas|christopher|eric|roger|steffan|brian|andrew|tolga|ahmet|tom\b|aaron|arthur|oliver|rishi)/i;
const FEMALE_V = /(female|zira|aria|jenny|libby|sonia|samantha|karen|moira|tessa|susan|hazel|emma|ava|michelle|natasha|emel|seda|yelda|victoria|allison|serena|kate|fiona|catherine)/i;
const isMaleV = v => MALE_V.test(v.name) && !/female/i.test(v.name), isFemaleV = v => FEMALE_V.test(v.name) && !isMaleV(v);
const wantMale = () => settings.gender === 'male' || (settings.gender !== 'female' && !!charDef().male);
function uzVoice(){
  const all = ('speechSynthesis' in window) ? speechSynthesis.getVoices() : [];
  const list = all.filter(v => /^uz/i.test(v.lang)).concat(all.filter(v => /^tr/i.test(v.lang)));
  if (settings.gender === 'auto' && !charDef().male) return list[0] || null;
  return list.find(wantMale() ? isMaleV : isFemaleV) || list[0] || null;
}
function enVoice(){
  const chosen = voices.find(v => v.name === $('voice').value);
  if (settings.gender === 'auto' && (settings.voice || !charDef().male)) return chosen;
  return voices.find(wantMale() ? isMaleV : isFemaleV) || chosen;
}
/* if no matching voice exists on the phone, the pitch still makes it sound lower or higher */
const voicePitch = (v, uz) => { const male = wantMale(); if (settings.gender === 'auto') return uz ? 1.05 : (charDef().pitch || 1.1); const ok = v && (male ? isMaleV(v) : isFemaleV(v)); return male ? (ok ? 1 : 0.7) : (ok ? 1.05 : 1.2); };
const hasBrowserVoice = () => ('speechSynthesis' in window) && speechSynthesis.getVoices().length > 0;
let noVoiceShown = false;
function noVoiceNote(){ if (noVoiceShown) return; noVoiceShown = true; addMsg('q', "🔇 Bu telefonda ovoz chiqarib bo'lmadi: serverda jonli ovoz ishlamayapti, Telegram esa telefon ovozini bermayapti. Javoblarni matn sifatida o'qing. Terminalda \"Jonli ovoz\" qatoriga qarang.").classList.add('sys'); }
/* a fixed man's or woman's voice (the two speakers of a dialogue) */
const genderVoice = g => voices.find(g === 'male' ? isMaleV : isFemaleV) || voices[0];
function sayBrowser(text, rate, uz, g){
  return new Promise(res => {
    if (!('speechSynthesis' in window) || !text) return res();
    const u = new SpeechSynthesisUtterance(text); const v = uz ? uzVoice() : g ? genderVoice(g) : enVoice();
    if (uz && !v) return setTimeout(res, Math.min(2500, 400 + text.length * 35));
    if (v) u.voice = v; u.lang = v ? v.lang : 'en-US'; u.rate = rate || +settings.rate; u.volume = vol(); u.pitch = g && !uz ? (g === 'male' ? (v && isMaleV(v) ? 1 : 0.7) : (v && isFemaleV(v) ? 1.05 : 1.25)) : voicePitch(v, uz);
    let done = false; const fin = () => { if (!done){ done = true; clearInterval(t); res(); } };
    u.onend = fin; u.onerror = fin; speechSynthesis.speak(u);
    const t = setInterval(() => { if (!speechSynthesis.speaking && !speechSynthesis.pending) fin(); }, 500); /* some browsers forget onend */
  });
}
/* parts: [{text, uz?}] in order; Uzbek parts only with the live AI voice */
async function speakParts(parts, opts){
  opts = opts || {};
  stopSpeaking(); const my = ++speakToken;
  parts = parts.filter(p => p.text && (!p.uz || p.force || settings.readUz) && !(p.opt && !useAIVoice() && !uzVoice()));
  if (!parts.length) return opts.after && opts.after();
  setTalking(true); activity(); warmOn();
  for (const p of parts){
    if (my !== speakToken) return;
    if (p.onStart) p.onStart();
    if (p.uz && uzAIDown > Date.now() && !uzVoice()){ if (p.onStart) await sleep(Math.min(1800, 300 + p.text.length * 25)); continue; }
    if (useAIVoice() && !(p.uz && uzAIDown > Date.now())){ try { await sayAI(p.text, p.uz, p.g, effRate(p.rate || opts.rate)); continue; } catch(e){ if (p.uz){ uzAIDown = Date.now() + 10 * 60000; if (!uzVoice()) continue; } else if (SERVER && e.code !== 'rate_limited' && e.code !== 'slow' && e.code !== 'net') serverVoice = false; } }
    if (SERVER && !hasBrowserVoice()){ noVoiceNote(); continue; }
    await warmWait(); await sayBrowser(p.text, effRate(p.rate || opts.rate), p.uz, p.g);
    if (p.pause) await sleep(p.pause);
  }
  if (my !== speakToken) return;
  setTalking(false); activity();
  if (opts.after) opts.after();
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const speak = (text, rate) => speakParts([{ text }], { rate, after: () => { if (!listening && !busy) status('', room === 'talk' ? 'Navbat sizda' : ''); } });

/* ================= voice in ================= */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const CAN_REC = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);
let micBlocked = SERVER ? !CAN_REC : !SR;
function micOff(reason){
  micBlocked = true; $('talk').disabled = true; $('hint').textContent = reason;
  $('typebar').hidden = false; $('handsfree').hidden = true;
}
let rec = null, live = null, listenOpts = null, emptyRuns = 0;
function liveBubble(text){
  if (listenOpts && listenOpts.silent) return;
  if (!live){ live = addMsg('me', ''); live.querySelector('.bubble').classList.add('live'); }
  live.querySelector('.bubble').textContent = text || '…'; scrollFeed();
}
function endListen(text, conf, dur){
  listening = false; $('talk').classList.remove('on','levels'); activity();
  const o = listenOpts || {}; listenOpts = null;
  if (live){ live.remove(); live = null; }
  text = (text||'').trim();
  if (text){ emptyRuns = 0; o.onDone && o.onDone(text, conf, dur); return; }
  if (o.onEmpty){ o.onEmpty(); return; }
  emptyRuns++; setEmo('happy');
  status('', emptyRuns >= 2 ? "Men shu yerdaman. Tayyor bo'lsangiz, tugmani bosing." : "Eshitmadim. Yana bir bor ayting-chi.");
  if (emptyRuns < 2 && o.retry) setTimeout(() => o.retry(), 500);
}
/* Browser speech recognition (Chrome): stops by itself after a pause. */
function listenWebSpeech(lang){
  rec = new SR(); rec.lang = lang === 'auto' ? 'uz-UZ' : 'en-US'; rec.interimResults = true; rec.continuous = !!(listenOpts && listenOpts.hold); rec.maxAlternatives = 1;
  let finalText = '', interim = '', conf = null;
  rec.onresult = ev => {
    interim = ''; finalText = '';
    for (const r of ev.results){ if (r.isFinal){ finalText += r[0].transcript; if (r[0].confidence) conf = r[0].confidence; } else interim += r[0].transcript; }
    liveBubble((finalText + ' ' + interim).trim());
  };
  rec.onerror = ev => { if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') micOff("Bu oynada mikrofon yopiq. Pastga yozib gaplashing."); };
  const t0 = Date.now();
  rec.onend = () => endListen(finalText || interim, conf, Math.max(0, (Date.now() - t0) / 1000 - 1.2));
  rec.start();
}
/* Telegram: record, detect the end of speech by loudness, our server writes it down. */
function releaseMic(){ try { if (mstream) mstream.getTracks().forEach(t => t.stop()); } catch(e){} mstream = null; }
let mstream = null, mrec = null, pendingStop = false; /* released before the microphone was ready */
async function listenRecorder(lang){
  try { mstream = mstream || await navigator.mediaDevices.getUserMedia({ audio:{ echoCancellation:true, noiseSuppression:true, autoGainControl:true } }); }
  catch(e){ listening = false; $('talk').classList.remove('on'); listenOpts = null; micOff("Mikrofonga ruxsat berilmadi. Telegram sozlamalaridan ruxsat bering yoki yozib gaplashing."); return; }
  const chunks = [], type = ['audio/webm;codecs=opus','audio/mp4','audio/webm'].find(t => MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(t)) || '';
  mrec = new MediaRecorder(mstream, type ? { mimeType:type, audioBitsPerSecond:32000 } : undefined);
  actx = actx || new (window.AudioContext || window.webkitAudioContext)(); if (actx.state === 'suspended') actx.resume();
  const src = actx.createMediaStreamSource(mstream), an = actx.createAnalyser(); an.fftSize = 1024; src.connect(an);
  const buf = new Uint8Array(an.fftSize), t0 = Date.now(), hold = !!(listenOpts && listenOpts.hold); let floor = 0.01, heard = false, lastVoice = 0;
  $('talk').classList.add('levels');
  const stop = () => { clearInterval(vad); try { src.disconnect(); } catch(e){} if (mrec.state !== 'inactive') mrec.stop(); };
  const vad = setInterval(() => {
    an.getByteTimeDomainData(buf); let s = 0; for (let i = 0; i < buf.length; i++){ const v = (buf[i]-128)/128; s += v*v; }
    const rms = Math.sqrt(s/buf.length), now = Date.now();
    $('talk').style.setProperty('--lvl', Math.min(1, rms*8).toFixed(2));
    if (now - t0 < 350){ floor = Math.max(floor, rms); return; }
    if (rms > Math.max(0.02, floor*2.6)){ heard = true; lastVoice = now; }
    /* push-to-talk: only the release (or 2 minutes) ends it, pauses to think are fine */
    if (hold){ if (now - t0 > 120000) stop(); return; }
    if ((heard && now - lastVoice > 1300) || (!heard && now - t0 > 8000) || now - t0 > 60000) stop();
  }, 60);
  mrec._stop = stop;
  if (pendingStop){ pendingStop = false; setTimeout(stop, 50); }
  mrec.ondataavailable = ev => { if (ev.data && ev.data.size) chunks.push(ev.data); };
  mrec.onstop = async () => {
    const blob = new Blob(chunks, { type: mrec.mimeType || 'audio/webm' });
    /* close the microphone right away: while it is open, Android stays in "call" mode and its echo
       canceller cuts the first words of everything the app plays */
    releaseMic();
    if ((!heard && !(hold && Date.now() - t0 > 700)) || blob.size < 1500) return endListen('');
    $('talk').classList.remove('on','levels'); status('thinking', 'Eshitganimni yozyapman…'); setEmo('thinking');
    try { const r = await api('/api/stt?' + new URLSearchParams({ lang: lang === 'auto' ? 'auto' : 'en', name: cname() }), blob, blob.type || 'audio/webm'); const j = await r.json(); endListen(j.text, j.conf, j.dur); }
    catch(e){ endListen(''); status('', errText(e)); }
  };
  mrec.start(500);
}
function startListen(opts){
  if (listening || busy || micBlocked) return false;
  stopSpeaking(); warmOff();
  listenOpts = opts || { onDone: (t, c, d) => send(t, d), retry: () => settings.handsfree && !settings.ptt && room === 'talk' && startListen() };
  listening = true; $('talk').classList.add('on'); setEmo('listening'); status('listening', listenOpts.hold ? "Eshityapman… tugmani qo'yib yuborsangiz, yuboriladi" : 'Eshityapman…'); activity();
  if (TG && TG.HapticFeedback) try { TG.HapticFeedback.impactOccurred('light'); } catch(e){}
  pendingStop = false; mrec = null;
  const lang = listenOpts.lang || (settings.lang !== 'en' && room === 'talk' ? 'auto' : undefined);
  try { SERVER ? listenRecorder(lang) : listenWebSpeech(lang); } catch(e){ endListen(''); }
  return true;
}
function stopListen(){
  if (!listening) return;
  if (SERVER){ if (mrec && mrec._stop && mrec.state !== 'inactive') mrec._stop(); else pendingStop = true; }
  else if (rec) rec.stop();
}

/* ================= talk room ================= */
let turns = [], topic = settings.topic, lastQ = null;
function scrollFeed(){ feed.scrollTop = feed.scrollHeight; }
function addMsg(who, text){
  const m = el('div', 'msg ' + who); m.append(el('div', 'bubble', text)); feed.append(m);
  $('room-talk').classList.toggle('chatting', feed.children.length > 2);
  scrollFeed(); return m;
}
function qMsg(r){
  const m = addMsg('q', r.reply || '');
  if (r.praise_uz) m.prepend(el('div','praise', r.praise_uz));
  if (r.reply_uz && settings.lang !== 'en') m.querySelector('.bubble').append(el('div','ruz', r.reply_uz));
  const tips = tipsOf(r);
  if (tips.length){
    const t = el('div','tip'); t.append(el('div','k', tips.length > 1 ? `Xatolar tahlili · ${tips.length} ta` : 'Xato tahlili'));
    tips.forEach(x => {
      const row = el('div','trow');
      if (x.said) row.append(el('div','said', x.said));
      const b = el('div','better'); b.append(el('span', null, x.better), btn('hear', 'Eshitish', () => speakParts([{ text:x.better, rate:0.85 }])));
      row.append(b);
      if (x.en) row.append(el('div','ten', x.en));
      if (x.uz) row.append(el('div','tuz', x.uz));
      t.append(row);
    });
    m.append(t);
  }
  if (r.upgrade && r.upgrade.en) m.append(upgradeCard(r.upgrade));
  if (r.explain && (r.explain.en || r.explain.uz)) m.append(explainCard(r.explain));
  (r._added||[]).forEach(w => { const tg = el('div','wordtag'); tg.append(el('span',null,"+ So'z:"), el('b',null,w.w), el('span',null,w.uz)); m.append(tg); });
  const mini = el('div','mini');
  mini.append(btn('chipbtn','Qayta eshitish', () => speakTurn(r, false)), btn('chipbtn','Sekinroq', () => speak(r.reply, 0.75)));
  const ideas = (Array.isArray(r.ideas) ? r.ideas : []).filter(x => typeof x === 'string' && x.trim()).slice(0, 3);
  if (ideas.length){
    const box = el('div','ideas'); box.hidden = true;
    box.append(el('div','k', "Shunday deyishingiz mumkin (bosing, eshiting, takrorlang):"));
    ideas.forEach(t => box.append(btn('idea', t, () => { if (!$('typebar').hidden){ $('input').value = t; autoSize(); $('input').focus(); } speakParts([{ text:t, rate:0.85 }], { after: () => status('', 'Endi o\'zingiz ayting') }); })));
    mini.append(btn('chipbtn','Javob g\'oyasi', e => { box.hidden = !box.hidden; e.target.setAttribute('aria-expanded', !box.hidden); if (!box.hidden) scrollFeed(); }));
    m.append(mini, box);
  } else m.append(mini);
  scrollFeed(); lastQ = r; return m;
}
function tipsOf(r){
  const a = Array.isArray(r.tips) ? r.tips : r.tip ? [r.tip] : [];
  return a.filter(x => x && typeof x.better === 'string' && x.better.trim()).slice(0, 3);
}
/* "say it better": the learner's own idea in fluent English, then they repeat it out loud */
function upgradeCard(u){
  const c = el('div','upgrade'); c.append(el('div','k','Yanada tabiiy aytish'));
  const en = el('div','uen', u.en); c.append(en);
  if (u.uz) c.append(el('div','uuz', u.uz));
  const res = el('div','ures'); res.hidden = true;
  const row = el('div','mini');
  row.append(btn('chipbtn','Eshitish', () => speakParts([{ text:u.en, rate:0.85 }])));
  if (!micBlocked) row.append(btn('chipbtn','Takrorlab ayting', async () => {
    await speakParts([{ text:u.en, rate:0.85, pause:200 }]);
    const t = await new Promise(res2 => { if (!startListen({ silent:true, lang:'en', onDone: x => res2(x), onEmpty: () => res2('') })) res2(''); });
    const sc = Math.round(similar(t, u.en) * 100);
    res.hidden = false; res.className = 'ures ' + (sc >= 75 ? 'ok' : 'no');
    res.textContent = !t ? "Eshitmadim. Yana bir bor bosing." : sc >= 75 ? `Zo'r! ${sc}% mos keldi 👏` : `${sc}% mos. Siz: "${t}". Yana bir bor urinib ko'ring.`;
    if (sc >= 75) emote('proud');
  }));
  c.append(row, res); return c;
}
function explainCard(x){
  const c = el('div','explain'); c.append(el('div','k','Tushuntirish'));
  if (x.en){ const p = el('p','en', x.en); c.append(p); }
  if (x.uz) c.append(el('p','uz', x.uz));
  const ex = (Array.isArray(x.examples) ? x.examples : []).filter(e => e && e.en).slice(0, 4);
  if (ex.length){ const ul = el('ul'); ex.forEach(e => { const li = el('li'); li.append(el('b', null, e.en)); if (e.uz) li.append(el('span', null, e.uz)); li.onclick = () => speakParts([{ text:e.en, rate:0.85 }]); ul.append(li); }); c.append(ul); }
  const row = el('div','mini');
  if (x.en) row.append(btn('chipbtn','Inglizchasini eshitish', () => speakParts([{ text:x.en }])));
  if (x.uz) row.append(btn('chipbtn',"O'zbekchasini eshitish", () => speakParts([{ text:x.uz, uz:true, force:true }])));
  c.append(row); return c;
}
function saveMistakes(tips){
  if (!tips.length) return;
  tips.forEach(x => {
    const key = x.better.trim().toLowerCase(); const old = mistakes.find(m => m.better.toLowerCase() === key);
    if (old){ old.n = (old.n||1) + 1; old.day = today(); return; }
    mistakes.push({ cat:P.CATS[x.cat] ? x.cat : undefined, said:String(x.said||'').slice(0,200), better:x.better.trim().slice(0,200), en:String(x.en||'').slice(0,200), uz:String(x.uz||'').slice(0,300), day:today(), n:1, ok:0 });
  });
  mistakes = mistakes.slice(-200); LS.set('mistakes', mistakes); renderBadge();
}
function speakTurn(r, thenListen){
  /* "Labbay!" is Uzbek: say it with the Uzbek voice, the rest in English */
  const m = String(r.reply || '').match(/^\s*labbay[!,.]?\s*/i);
  const parts = m ? [{ text:'Labbay!', uz:true, force:true, pause:120 }, { text:r.reply.slice(m[0].length) }] : [{ text:r.reply }];
  if (r.reply_uz && settings.lang !== 'en') parts.push({ text:r.reply_uz, uz:true, opt:true, pause:150 });
  const tips = tipsOf(r);
  if (tips[0]){ parts.push({ text:tips[0].better, rate:0.85, pause:150 }); if (tips[0].uz) parts.push({ text:tips[0].uz, uz:true }); }
  if (r.explain){ if (r.explain.en) parts.push({ text:r.explain.en }); if (r.explain.uz) parts.push({ text:r.explain.uz, uz:true, force:true }); }
  speakParts(parts, { after: () => {
    status('', micBlocked ? 'Javob yozing' : settings.ptt ? 'Navbat sizda: tugmani bosib turib gapiring' : settings.handsfree ? 'Gapiring, men tinglayman' : 'Navbat sizda');
    if (thenListen && settings.handsfree && !settings.ptt && !micBlocked && room === 'talk') setTimeout(() => startListen(), 350);
  }});
}
const rnd = a => a[Math.floor(Math.random() * a.length)];
function greet(){
  const h = new Date().getHours(), s = streak();
  const hi = h < 12 ? 'Good morning!' : h < 18 ? 'Hi there!' : 'Good evening!';
  const missed = LS.get('lastDay', null) && LS.get('lastDay') !== today() && s === 0;
  if (missed) return { emotion:'sad', praise_uz:"Sizni sog'indim!", reply:`${hi} I missed you! What have you been up to?` };
  const praise = s > 1 ? `${s} kun ketma-ket! Zo'r!` : '';
  if (settings.style !== 'samimiy') return { emotion: settings.style === 'jiddiy' || settings.style === 'faylasuf' ? 'thinking' : 'excited', praise_uz: praise, reply: styleDef().hi };
  return { emotion:'excited', praise_uz: praise, reply:`${hi} I'm ${cname()}. Let's just chat, like friends. How are you today?` };
}
/* the learner names their companion; that name is used everywhere and it answers "Labbay!" to it */
function setName(v, announce){
  const n = P.cleanName(v, '');
  if (!n){ status('', "Ism faqat harflardan iborat bo'lsin (1–20 ta)."); return false; }
  settings.char.name = n; LS.set('named', true); applyChar(false);
  if (announce){
    const r = { emotion:'love', reply:`Labbay! I love my new name. From now on, I'm ${n}. Just call my name, and I'll answer.`, praise_uz:`Endi ismim ${n}. "${n}!" deb chaqirsangiz, "Labbay!" deyman.` };
    turns.push({ role:'assistant', content: JSON.stringify({ emotion:r.emotion, reply:r.reply }) }); saveChat();
    qMsg(r); emote('love'); speakTurn(r, true);
  }
  return true;
}
function nameCard(){
  const m = el('div','msg q namecard'), c = el('div','explain');
  c.append(el('div','k','Hamrohingizga ism bering'), el('p', null, "Menga o'zingiz yoqtirgan ismni qo'ying. Keyin ismimni aytib chaqirsangiz, \"Labbay!\" deb javob beraman."));
  const inp = el('input'); inp.maxLength = 20; inp.placeholder = 'Masalan: Aziza, Sardor, Nilufar'; inp.autocomplete = 'off'; inp.setAttribute('aria-label', 'Hamroh ismi');
  const row = el('div','mini');
  const ok = btn('btn primary', 'Saqlash', () => { if (setName(inp.value, true)) m.remove(); });
  inp.addEventListener('keydown', e => { if (e.key === 'Enter') ok.click(); });
  row.append(ok, btn('chipbtn', 'Keyinroq', () => { LS.set('named', true); m.remove(); }));
  c.append(inp, row); m.append(c); feed.append(m); scrollFeed();
}
function startTalk(newChat){
  feed.innerHTML = ''; turns = [];
  if (!newChat && chat.length){
    chat.slice(-12).forEach(t => { turns.push(t); if (t.role === 'user') addMsg('me', t.content); else { const r = parseJSON(t.content, { reply:t.content }); addMsg('q', r.reply); lastQ = r; } });
    setEmo('happy'); status('', 'Davom etamiz! Tugmani bosing.'); renderTargets(); return;
  }
  const g = greet(); turns.push({ role:'assistant', content: JSON.stringify({ emotion:g.emotion, reply:g.reply }) }); saveChat();
  qMsg(g); emote(g.emotion); status('', micBlocked ? 'Javob yozing' : 'Tugmani bosing va javob bering'); renderTargets();
  if (!settings.char.name && !LS.get('named', false)) nameCard();
}
function saveChat(){ chat = turns.slice(-30); LS.set('chat', chat); }
const QUICK = ['free','standup','problem','site','engjob','airport','hotel','taxi','colleague','present','supplier','day','directions','wouldyou'];
function pickTopic(k){
  if (!P.pick(P.TOPICS, k)) return;
  const t = P.TOPICS[k];
  topic = k; settings.topic = k; if (spState.role){ spState.role = null; speakSave(); } saveSettings(); renderTopics(); stopListen(); stopSpeaking();
  $('topicSheet').classList.remove('open');
  const r = { emotion: t.game || t.rp ? 'excited' : 'happy', reply: rnd(t.open), praise_uz: t.game ? t.d + '.' : t.rp ? "Rol o'yini: hayotdagidek gaplashamiz." : '' };
  turns.push({ role:'assistant', content: JSON.stringify({ emotion:r.emotion, reply:r.reply }) }); saveChat();
  qMsg(r); emote(r.emotion); speakTurn(r, true);
}
function renderTopics(){
  const box = $('topics'); box.innerHTML = '';
  const all = btn('topic all', 'Barcha mavzular · ' + Object.keys(P.TOPICS).length, openTopics);
  const dice = btn('topic', '🎲 Tasodifiy', () => { const ks = Object.keys(P.TOPICS).filter(k => k !== topic && k !== 'free'); pickTopic(rnd(ks)); });
  box.append(all, dice);
  [topic].concat(QUICK.filter(k => k !== topic)).forEach(k => {
    const t = P.TOPICS[k]; const b = btn('topic', t.ic + ' ' + t.uz, () => pickTopic(k));
    b.setAttribute('aria-pressed', topic === k); box.append(b);
  });
}
function openTopics(){
  const box = $('topicCats'); box.innerHTML = '';
  Object.entries(P.TOPIC_CATS).forEach(([c, name]) => {
    const sec = el('div','sec'); sec.append(el('h3', null, name));
    const grid = el('div','tgrid');
    Object.entries(P.TOPICS).filter(([, t]) => t.cat === c).forEach(([k, t]) => {
      const b = el('button','tcard'); b.type = 'button'; b.setAttribute('aria-pressed', topic === k);
      b.append(el('span','ti', t.ic), el('b', null, t.uz));
      if (t.d || t.rp) b.append(el('small', null, t.d || "Rol o'yini"));
      b.onclick = () => pickTopic(k); grid.append(b);
    });
    sec.append(grid); box.append(sec);
  });
  $('topicSheet').classList.add('open');
}
/* today's target words for the conversation: due words first, then the ones still being learned (not used yet today) */
function targetWords(n){
  const t = today(), list = words.filter(w => w && w.w && (w.box||0) < LEARNED && w.usedDay !== t && w.src !== 'pattern' && w.w.length <= 30);
  const d = list.filter(w => (w.due||'') <= t).sort((a,b) => ((a.used||0) - (b.used||0)) || ((a.box||0) - (b.box||0)));
  const rest = list.filter(w => (w.due||'') > t && (w.box||0) >= 1).sort((a,b) => (a.box||0) - (b.box||0));
  return d.concat(rest).slice(0, n || 5);
}
let tgtNow = [];
function learningWords(){ tgtNow = targetWords(5); return tgtNow.map(w => w.w); }
const wordIn = (text, w) => new RegExp('(^|[^a-z])' + w.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g,'\\$&') + '([^a-z]|$)', 'i').test(text);
/* the AI says which target words were used correctly; a used word counts as a successful review (once a day) */
function usedLearning(text, aiList){
  const names = Array.isArray(aiList) ? aiList.map(x => String(x||'').toLowerCase().trim()) : null, t = today();
  const hit = tgtNow.filter(w => wordIn(text, w.w) && (!names || names.includes(w.w.toLowerCase())) && w.usedDay !== t);
  hit.forEach(w => { w.used = (w.used||0) + 1; w.usedDay = t; grade(w, true); });
  if (hit.length){ LS.set('words', words); renderBadge(); }
  return hit;
}
function renderTargets(){
  const box = $('targets'); if (!box) return;
  const list = targetWords(5), t = today(), usedToday = words.filter(w => w.usedDay === t).slice(-3);
  box.innerHTML = ''; box.hidden = !list.length && !usedToday.length; if (box.hidden) return;
  box.append(el('span', 'tl', '🎯 Bugun ishlating:'));
  usedToday.forEach(w => box.append(el('span', 'tw done', '✓ ' + w.w)));
  list.forEach(w => { const b = btn('tw', w.w, () => { status('', w.w + ' — ' + w.uz); speakParts([{ text:w.w }]); }); box.append(b); });
}
async function send(text, dur){
  text = (text||'').trim(); if (!text || busy) return;
  if (dur){ const ft = P.fluTurn(text, dur); if (ft){ flu = P.fluAdd(flu, today(), ft); LS.set('flu', flu); } }
  busy = true; $('input').value = ''; autoSize(); stopSpeaking();
  /* just the name ("Aziza!", "hey Aziza"): answer at once, no AI call */
  if (P.calledBy(text, cname()) === 'only'){
    addMsg('me', text); turns.push({ role:'user', content:text });
    const r = { emotion:'happy', reply:"Labbay! Yes, I'm here. I'm listening." };
    turns.push({ role:'assistant', content: JSON.stringify(r) }); saveChat(); activity();
    busy = false; qMsg(r); emote('happy'); lookAt(0, 0); speakTurn(r, true); return;
  }
  addMsg('me', text); setEmo('thinking'); status('thinking', cname() + " o'ylayapti…"); $('talk').classList.add('busy');
  turns.push({ role:'user', content:text }); activity();
  try {
    const raw = await ai('chat', { topic, style:settings.style, corrections:settings.corrections, lang:settings.lang, about:settings.about || '', weak:P.weakOf(mistakes).map(x => x.cat), level:settings.level, turns:turns.slice(-20), learning:learningWords(), character:settings.char.id, name:cname(), speakDay:speakChatDay(), roleplay:!!(spState.role && spState.role.day === today() && spState.role.d != null), workRole: spState.role && spState.role.day === today() && spState.role.w != null ? spState.role.w : undefined, roleTurn: spState.role && spState.role.w != null ? (spState.role.n || 0) + 1 : undefined });
    if (!String(raw).trim()) throw Object.assign(new Error('empty'), { code:'empty' });
    if (spState.role && spState.role.w != null) workTick();
    else if (spState.role){ spState.role.n = (spState.role.n || 0) + 1; if (spState.role.n >= 10 || spState.role.day !== today()) spState.role = null; speakSave(); }
    const phUsed = phUsedIn(text);
    const r = parseJSON(raw, { emotion:'happy', reply:raw.trim(), tip:null });
    if (!r.reply) r.reply = "Sorry, can you say that again?";
    const keep = { emotion:r.emotion, reply:r.reply }; if (r.memo && P.TOPICS[topic].game) keep.memo = String(r.memo).slice(0, 300);
    turns.push({ role:'assistant', content: JSON.stringify(keep) }); saveChat();
    LS.set('lastDay', today());
    const used = usedLearning(text, r.used_words);
    if (used.length){ r.praise_uz = (r.praise_uz ? r.praise_uz + ' ' : '') + `🎯 Bugungi so'zni to'g'ri ishlatdingiz: ${used.map(w => w.w).join(', ')}! Yodlandi deb belgiladim.`; feathers($('targets'), 8); }
    if (phUsed.length) r.praise_uz = (r.praise_uz ? r.praise_uz + ' ' : '') + `🚀 Tayyor iborani ishlatdingiz: «${phUsed.map(x => x.en).join('», «')}»!`;
    renderTargets(); lessonTalkTick();
    r._added = addWords(r.new_words, 'chat'); saveMistakes(tipsOf(r));
    busy = false; $('talk').classList.remove('busy');
    qMsg(r); emote(used.length ? 'proud' : r.emotion || 'happy'); speakTurn(r, true);
  } catch(e){
    turns.pop(); busy = false; $('talk').classList.remove('busy');
    emote('sad'); status('', errText(e)); addMsg('q', '⚠️ ' + errText(e)).classList.add('sys');
    if (e.code === 'no_key' || e.code === 'bad_key') openSheet();
    if (e.code === 'quota' && SERVER) offerPremium();
  }
}
function offerPremium(){
  const m = addMsg('q', "Premium bilan cheklovsiz gaplashamiz.");
  m.append(btn('btn primary', 'Premium olish', async () => {
    try { const r = await api('/api/invoice', {}); const { link } = await r.json(); TG.openInvoice(link, st => { if (st === 'paid'){ emote('love'); status('', 'Rahmat! Premium yoqildi.'); } }); }
    catch(e){ status('', "To'lov oynasini ochib bo'lmadi."); }
  }));
}
function autoSize(){ const t = $('input'); t.style.height = 'auto'; t.style.height = Math.min(100, t.scrollHeight) + 'px'; }
$('send').onclick = () => send($('input').value);
$('input').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey){ e.preventDefault(); send($('input').value); } });
$('input').addEventListener('input', autoSize);
$('kbBtn').onclick = () => { $('typebar').hidden = !$('typebar').hidden; if (!$('typebar').hidden) $('input').focus(); };
$('replayBtn').onclick = () => lastQ && speakTurn(lastQ, false);
/* Two ways to talk: tap (stops by itself after a pause) or push-to-talk: it hears only while the button is held,
   so the companion's own voice and the noise around are never recorded. */
let holdT0 = 0, holdOn = false;
function holdStart(e){
  if (!settings.ptt) return;
  if (e){ e.preventDefault(); try { $('talk').setPointerCapture(e.pointerId); } catch(x){} }
  if (busy || holdOn) return;
  stopSpeaking(); emptyRuns = 0; holdT0 = Date.now(); holdOn = true;
  $('talk').classList.add('hold');
  if (!startListen({ hold: true, onDone: (t, c, d) => send(t, d), onEmpty: () => status('', "Eshitmadim. Tugmani bosib turib gapiring, tugatgach qo'yib yuboring.") })){ holdOn = false; $('talk').classList.remove('hold'); }
}
function holdEnd(e){
  if (!holdOn) return; holdOn = false; $('talk').classList.remove('hold');
  if (e) e.preventDefault();
  /* a quick tap: the recording is too short, explain how it works */
  if (Date.now() - holdT0 < 450){ stopListen(); status('', "Tugmani bosib turing, gapiring, keyin qo'yib yuboring 🎙"); return; }
  setTimeout(stopListen, 250); /* the last word is not cut off */
}
$('talk').addEventListener('pointerdown', holdStart);
['pointerup', 'pointercancel', 'lostpointercapture'].forEach(ev => $('talk').addEventListener(ev, holdEnd));
$('talk').addEventListener('contextmenu', e => e.preventDefault());
$('talk').onclick = () => {
  if (settings.ptt) return;
  if (busy) return;
  if (listening) return stopListen();
  if (speaking) stopSpeaking();
  emptyRuns = 0; startListen();
};
function paintTalkMode(){
  $('ptt').setAttribute('aria-checked', !!settings.ptt); $('handsfree').setAttribute('aria-checked', settings.handsfree); $('handsfree').hidden = !!settings.ptt || micBlocked;
  if (!micBlocked) $('hint').textContent = settings.ptt ? 'Bosib turib gapiring' : 'Bosing va gapiring';
}
$('ptt').onclick = () => { settings.ptt = !settings.ptt; saveSettings(); if (listening) stopListen(); paintTalkMode(); };
$('handsfree').onclick = () => { settings.handsfree = !settings.handsfree; saveSettings(); paintTalkMode(); };
paintTalkMode();
document.addEventListener('keydown', e => {
  const tag = document.activeElement && document.activeElement.tagName;
  if (e.code === 'Space' && !e.repeat && !['TEXTAREA','INPUT','SELECT','BUTTON'].includes(tag) && room === 'talk'){ e.preventDefault(); settings.ptt ? holdStart() : $('talk').click(); }
});
document.addEventListener('keyup', e => { if (e.code === 'Space' && settings.ptt && holdOn) holdEnd(); });
if (micBlocked) micOff(SERVER ? "Bu Telegram versiyasida mikrofon yo'q. Yozib gaplashing." : "Bu yerda ovoz tanish yo'q. Pastga yozib gaplashing.");

/* ================= words: spaced repetition ================= */
/* "Yodlash zinapoyasi": 5 stars. A word goes up one star at most once a day (a right answer on the same day
   counts once), so a star means "remembered on a new day". 3 stars = learned (yodlangan): remembered on 3
   different days. 5 stars come back every week forever, so nothing is forgotten. A miss takes 2 stars away.
   Days until the next review, by stars: */
const STEPS = [0, 1, 2, 4, 7, 7];
const LEARNED = 3;
const stars = b => '★'.repeat(b || 0) + '☆'.repeat(5 - (b || 0));
const BOXNAME = ['yangi so\'z', stars(1), stars(2), stars(3) + ' yodlangan', stars(4) + ' yodlangan', stars(5) + ' mustahkam'];
const PACKS = {
  daily:  { uz:'Har kuni', items:"wake up|uyg'onmoq|I wake up at seven.;busy|band|I'm busy today.;tired|charchagan|I'm so tired!;in a hurry|shoshilib|Sorry, I'm in a hurry.;usually|odatda|I usually walk to work.;weekend|dam olish kunlari|What did you do at the weekend?;neighbour|qo'shni|My neighbour is very kind.;chores|uy ishlari|I do the chores on Sunday.;take a nap|bir oz uxlab olmoq|I take a nap after lunch.;on my way|yo'ldaman|I'm on my way!" },
  feel:   { uz:"His-tuyg'ular", items:"excited|hayajonlangan|I'm excited about the trip.;worried|xavotirda|Don't be worried.;proud|faxrlanmoq|I'm proud of you.;bored|zerikkan|I'm bored at home.;nervous|hayajonda, asabiy|I feel nervous before exams.;grateful|minnatdor|I'm grateful for your help.;upset|xafa|She was upset yesterday.;relaxed|xotirjam|I feel relaxed by the sea.;confused|chalkashgan|I'm a bit confused.;lonely|yolg'iz (his)|Sometimes I feel lonely." },
  food:   { uz:'Ovqat', items:"delicious|juda mazali|This plov is delicious!;spicy|achchiq|I don't like spicy food.;recipe|retsept|Can you share the recipe?;order|buyurtma bermoq|Can I order now?;the bill|hisob (to'lov)|Can we have the bill, please?;dessert|shirinlik|What's for dessert?;starving|juda och|I'm starving!;fresh|yangi, toza|The bread is fresh.;leftovers|qolgan ovqat|We ate the leftovers.;homemade|uyda tayyorlangan|I love homemade bread." },
  travel: { uz:'Sayohat', items:"trip|sayohat|We had a great trip.;luggage|yuk, chamadon|My luggage is heavy.;delay|kechikish|There's a delay.;abroad|chet elda|I want to study abroad.;sightseeing|diqqatga sazovor joylarni ko'rish|We went sightseeing.;souvenir|esdalik sovg'a|I bought a souvenir.;view|manzara|What a beautiful view!;book a room|xona band qilmoq|I booked a room.;journey|safar|The journey was long.;get lost|adashib qolmoq|We got lost in the city." },
  talk:   { uz:'Suhbat iboralari', items:"How's it going?|Ishlar qalay?|Hey! How's it going?;No way!|Bo'lishi mumkin emas!|No way! Really?;I guess so|Shunday bo'lsa kerak|I guess so.;It depends|Vaziyatga bog'liq|It depends on the weather.;To be honest|Rostini aytsam|To be honest, I'm tired.;Sounds good|Yaxshi fikr|Sounds good to me!;What do you mean?|Nima demoqchisiz?|Sorry, what do you mean?;By the way|Aytgancha|By the way, I saw Ali.;That makes sense|Tushunarli|Oh, that makes sense.;Never mind|Mayli, hechqisi yo'q|Never mind, it's okay." },
  work:   { uz:"Ish va o'qish", items:"deadline|oxirgi muddat|The deadline is Friday.;colleague|hamkasb|My colleague helped me.;salary|maosh|The salary is good.;improve|yaxshilamoq|I want to improve my English.;skill|ko'nikma|Speaking is an important skill.;goal|maqsad|My goal is to speak fluently.;schedule|jadval|My schedule is full.;experience|tajriba|I have two years of experience.;achieve|erishmoq|You can achieve it!;give up|taslim bo'lmoq|Don't give up!" }
};
Object.entries(window.QumriPacks || {}).forEach(([k, p]) => { if (!PACKS[k]) PACKS[k] = p; });
Object.entries(window.QumriPacks2 || {}).forEach(([k, p]) => { if (!PACKS[k]) PACKS[k] = p; });
/* ===== 3000-word course (by frequency, 6 levels) and sentence patterns ===== */
const CORE = (() => {
  const c = window.QumriCore || {};
  const list = c.words ? c.words.split('~').map((s, i) => { const [w, uz, ex] = s.split('|'); return { w, uz, ex, i }; }) : [];
  return { list, levels: c.levels || [], patterns: c.patterns || [] };
})();
(CORE.patterns || []).forEach((g, i) => { PACKS['pat' + i] = { uz: g.uz, list: g.list, pat: true }; });
const CORE_LV = ["1-bosqich · eng zarur", '2-bosqich', '3-bosqich', '4-bosqich', '5-bosqich', '6-bosqich'];
const levelOf = i => { let l = 0; while (l < CORE.levels.length && i >= CORE.levels[l]) l++; return l; };
const coreN = () => Math.max(0, Math.min(30, settings.coreN == null ? 10 : +settings.coreN));
const wordSet = () => new Set(words.map(x => String(x.w).toLowerCase()));
/* add today's new course words (once a day), but don't pile up unseen ones */
function coreDaily(force){
  if (!CORE.list.length || (!force && (!coreN() || settings.coreDay === today()))) return 0;
  const waiting = words.filter(w => w.src === 'core' && !w.box && !w.seen).length;
  const want = force ? (coreN() || 10) : Math.max(0, Math.min(coreN(), coreN() * 2 - waiting));
  const have = wordSet(); let n = 0;
  for (const x of coreSource()){
    if (n >= want) break;
    if (have.has(x.w.toLowerCase())) continue;
    words.push({ w:x.w, uz:x.uz, ex:x.ex, box:0, due:today(), src:'core' }); n++;
  }
  if (!force){ settings.coreDay = today(); saveSettings(); }
  if (n){ LS.set('words', words); queue = []; }
  return n;
}
const packItems = p => p.list || p.items.split(';').map(s => { const [w, uz, ex] = s.split('|'); return { w, uz, ex }; });
const hasWord = w => words.some(x => x.w.toLowerCase() === String(w).toLowerCase().trim());
function addWords(list, src, max){
  const added = [];
  (Array.isArray(list) ? list : []).slice(0, max || 3).forEach(w => {
    if (!w || !w.w) return; const key = String(w.w).toLowerCase().trim();
    if (key.length < 2 || key.length > 60 || hasWord(key)) return;
    const item = { w:String(w.w).trim(), uz:String(w.uz||'').trim(), ex:String(w.ex||'').trim(), box:0, due:today(), src:src||'' };
    words.push(item); added.push(item);
  });
  if (added.length){ LS.set('words', words); renderBadge(); }
  return added;
}
const due = () => words.filter(w => w.due <= today());
const weekly = w => w.box >= STEPS.length - 1;
const inDays = d => { const n = Math.round((new Date(d) - new Date(today())) / 864e5); return n <= 0 ? 'bugun' : n === 1 ? 'ertaga' : n + ' kundan keyin'; };
/* reviews planned under the old, longer steps (15 and 30 days) come no later than a week from now */
function capDue(){ const lim = addDays(7); let n = 0; words.forEach(w => { if ((w.box || 0) > 5){ w.box = 5; n++; } if (w.due > lim){ w.due = lim; n++; } }); if (n) LS.set('words', words); }
capDue();
function grade(w, ok){
  /* ok: true (bilaman), false (eslay olmadim), 'hard' (qiyin: same step, sooner), 'known' (already knew it) */
  const t = today(); w.box = Math.max(0, Math.min(5, +w.box || 0));
  if (ok === 'known'){ w.box = 5; w.due = addDays(7); w.up = t; }
  else if (ok === 'hard'){ w.box = Math.max(1, w.box); w.due = addDays(1); }
  else if (ok){ if (w.up !== t || !w.box){ w.box = Math.min(5, w.box + 1); w.up = t; } w.due = addDays(Math.max(1, STEPS[w.box])); }
  else { w.box = Math.max(w.box ? 1 : 0, w.box - 2); w.due = t; }
  w.seen = (w.seen||0) + 1; w.t = Date.now(); LS.set('words', words); activity();
}
let wmode = 'smart', queue = [], cur = null, sessionOk = 0;
function buildQueue(){ queue = due().sort((a,b) => (b.box - a.box) || 0).slice(0, 25); }
function renderPractice(){
  const box = $('practice'); box.innerHTML = '';
  if (wmode === 'mistakes'){ $('wSub').textContent = `${mistakes.length} ta xato · ${mistakes.filter(m => (m.ok||0) >= 2).length} tasi o'zlashtirildi`; return renderMistakes(box); }
  if (wmode !== 'voice') coreDaily();
  wSubPaint();
  if (!words.length){
    const d = el('div','done'); d.append(el('div','big',"Keling, so'z yig'amiz!"), el('div','note',"Pastdan to'plam tanlang yoki hamrohingiz bilan gaplashing: suhbatdagi yangi so'zlar shu yerga o'zi tushadi.")); box.append(d); return;
  }
  if (wmode === 'voice') return renderVoice(box);
  if (!queue.length) buildQueue();
  cur = queue[0];
  if (!cur){
    const d = el('div','done'); d.append(el('div','big', sessionOk ? `Barakalla! ${sessionOk} ta so'z takrorlandi` : "Bugungi takrorlash tugadi!"), el('div','note', "Ertaga yana eslataman. Hozir gaplashib, shu so'zlarni ishlatib ko'ring!"));
    d.append(btn('btn primary',"Gaplashishga o'tish", () => setRoom('talk'))); box.append(d);
    if (sessionOk){ setTimeout(() => feathers(d, 14), 100); sessionOk = 0; }
    return;
  }
  if (wmode === 'voice') return renderVoice(box);
  /* "Aqlli takrorlash": the exercise grows with the word's stars: see and hear it -> pick its meaning ->
     pick the English from the Uzbek -> write it yourself. Harder recall is what makes it stick. */
  if (wmode === 'smart'){
    const b = cur.box || 0;
    if (b <= 1 || words.length < 4) return renderCard(box);
    if (b === 2) return renderQuiz(box, false);
    if (b === 3 || cur.src === 'pattern' || isPhr(cur)) return renderQuiz(box, true);
    return renderWrite(box);
  }
  if (wmode === 'quiz' && words.length >= 4) return renderQuiz(box);
  if (wmode === 'write' && cur.src !== 'pattern') return renderWrite(box);
  renderCard(box);
}
function renderCard(box){
  let flipped = false;
  const deck = el('div','deck'), card = el('div','card'); card.tabIndex = 0; card.setAttribute('role','button'); card.setAttribute('aria-label','Kartochkani aylantirish');
  const front = el('div','face'), back = el('div','face back');
  front.append(el('div','box', (weekly(cur) ? '🔁 Haftalik takror · ' : '') + (BOXNAME[cur.box] || '')), el('div','big', cur.w), rdEl(cur.w, 'rd rdbig'));
  if (cur.sound) front.append(el('div','sound', '[' + cur.sound + ']'));
  front.append(el('div','hint',"Bosing va tarjimasini ko'ring"));
  back.append(el('div','big', cur.w), rdEl(cur.w), el('div','uz', cur.uz));
  if (cur.ex) back.append(el('div','ex', cur.ex), rdEl(cur.ex, 'rd rdex'));
  if (cur.trick) back.append(el('div','trick', cur.trick));
  card.append(front, back); deck.append(card); box.append(deck);
  const rate = el('div','rate'); rate.hidden = true;
  const flip = () => { flipped = !flipped; card.classList.toggle('flip', flipped); rate.hidden = !flipped; if (flipped && cur.ex) speak(cur.ex, 0.85); };
  card.onclick = flip; card.onkeydown = e => { if (e.key === 'Enter' || e.key === ' '){ e.preventDefault(); flip(); } };
  const tools = el('div','tools');
  tools.append(btn('tool','Tinglash', () => speak(cur.w, 0.8)));
  if (!cur.trick) tools.append(btn('tool','Yodlash hiylasi', () => getTrick(cur)));
  if (!micBlocked) tools.append(btn('tool',"Aytib ko'rish", () => sayIt(cur)));
  box.append(tools);
  rate.append(btn('no','Eslay olmadim', () => next(card, false)), btn('hard','Qiyin', () => next(card, 'hard')), btn('yes','Bilaman', () => next(card, true)));
  box.append(rate);
  if (!cur.box && !cur.seen){ const k = btn('knew', "Bu so'zni oldindan bilaman, o'tkazib yuborish", () => next(card, 'known')); box.append(k); }
  setTimeout(() => speak(cur.w, 0.85), 250);
  prefetchVoice([cur.ex, queue[1] && queue[1].w, queue[1] && queue[1].ex]);
}
/* the line under "So'zlar": counted fresh after every answer.
   takrorlash = seen before and due now, yangi = never studied yet, yodlangan = passed reviews over 5+ days (box 4+) */
function isLearned(w){ return (w.box || 0) >= LEARNED; }
function wSubPaint(){
  const d = due(), rev = d.filter(w => w.seen).length, neu = d.length - rev, wk = d.filter(weekly).length, learned = words.filter(isLearned).length;
  const sub = $('wSub'); sub.innerHTML = '';
  const part = (t, fn) => { const b = el('button', 'wsubl', t); b.type = 'button'; b.onclick = fn; return b; };
  sub.append(part(`${rev} ta takrorlash` + (wk ? ` (${wk} tasi haftalik)` : ''), () => { if (wmode === 'mistakes' || wmode === 'voice') wmode = 'smart'; paintWm(); queue = []; renderPractice(); }), document.createTextNode(' · '));
  if (neu) sub.append(part(`${neu} ta yangi`, () => { if (wmode === 'mistakes' || wmode === 'voice') wmode = 'smart'; paintWm(); queue = []; renderPractice(); }), document.createTextNode(' · '));
  sub.append(part(`${learned} ta yodlangan`, renderLearned));
}
/* the learned words, newest first, each can be heard; tapping the count opens this */
function renderLearned(){
  stopDrill && stopDrill();
  const box = $('practice'); box.innerHTML = '';
  const list = words.filter(isLearned).sort((a, b) => (b.t || 0) - (a.t || 0));
  const c = el('div', 'dcard');
  c.append(el('div', 'dstep', `✅ Yodlangan so'zlar · ${list.length} ta`), el('p', 'note', "3 ta turli kunda to'g'ri eslangan so'zlar (★★★ va undan yuqori). Ular unutilmasligi uchun vaqti-vaqti bilan qaytib keladi, ★★★★★ so'zlar haftada bir. So'zni bosing, eshiting."));
  const ul = el('div', 'lwords');
  list.forEach(w => { const r = btn('lword', '', () => speakParts([{ text: w.w, rate: 0.85 }])); r.append(el('b', null, w.w), el('span', null, ' — ' + w.uz), el('small', null, ' · ' + stars(w.box) + (w.due ? ' · keyingi: ' + inDays(w.due) : ''))); ul.append(r); });
  if (!list.length) ul.append(el('p', 'note', "Hali yodlangan so'z yo'q. Har kuni takrorlang: so'z 3 ta turli kunda to'g'ri topilgach shu yerga tushadi."));
  c.append(ul, btn('btn', '← Orqaga', () => { queue = []; renderPractice(); }));
  box.append(c);
}
function next(card, ok){
  grade(cur, ok); queue.shift(); if (!ok) queue.push(cur); else sessionOk++;
  status('', `${cur.w}: ${stars(cur.box)} · keyingi takror ${inDays(cur.due)}`);
  wSubPaint();
  if (ok && TG && TG.HapticFeedback) try { TG.HapticFeedback.notificationOccurred('success'); } catch(e){}
  if (card){ card.classList.add(ok ? 'out-r' : 'out-l'); setTimeout(renderPractice, 300); } else renderPractice();
  renderBadge(); renderWordList(); renderCourse();
}
function renderQuiz(box, rev){
  /* phrases are asked among phrases, words among words: mixed options gave away the answer and looked jumbled */
  const kind = isPhr(cur), same = x => x && x.w && x.uz && x.w !== cur.w && x.uz !== cur.uz && isPhr(x) === kind;
  let others = shuffle(words.filter(same)).slice(0, 3);
  if (others.length < 3) others = others.concat(shuffle((kind ? phraseBank() : CORE.list).filter(x => same(x) && !others.some(o => o.uz === x.uz))).slice(0, 3 - others.length));
  const reverse = rev != null ? rev : Math.random() < 0.4;
  const opts = others.concat([cur]).sort(() => Math.random() - 0.5);
  const qz = el('div','quiz');
  qz.append(el('div','box', (reverse ? 'Inglizchasini toping' : "Ma'nosini toping") + ' · ' + stars(cur.box)), el('div','qword', reverse ? cur.uz : cur.w));
  if (!reverse) qz.append(rdEl(cur.w));
  if (!reverse) setTimeout(() => speak(cur.w, 0.85), 250);
  prefetchVoice([queue[1] && queue[1].w]);
  let answered = false;
  opts.forEach(o => {
    const b = btn('opt', reverse ? o.w : o.uz, () => {
      if (answered) return; answered = true;
      const ok = o === cur; b.classList.add(ok ? 'right' : 'wrong');
      if (!ok) [...qz.querySelectorAll('.opt')].forEach(x => { if (x.textContent === (reverse ? cur.w : cur.uz)) x.classList.add('right'); });
      if (ok) feathers(b, 6);
      speak(cur.w + (cur.ex ? '. ' + cur.ex : ''), 0.9);
      setTimeout(() => next(null, ok), ok ? 1000 : 1800);
    });
    qz.append(b);
  });
  box.append(qz);
}
async function getTrick(w){
  status('thinking', cname() + " hiyla o'ylayapti…"); setEmo('thinking');
  try {
    const t = parseJSON(await ai('mnemonic', { w:w.w, uz:w.uz }), null);
    if (t && t.trick){ w.trick = t.trick; if (t.sound) w.sound = t.sound; if (!w.ex && t.ex) w.ex = t.ex; LS.set('words', words); emote('excited'); status('', 'Mana, endi oson eslab qolasiz!'); renderPractice(); }
  } catch(e){ status('', errText(e)); setEmo('sad'); }
}
const norm = s => ' ' + String(s).toLowerCase().replace(/[^a-z' ]+/g,' ').replace(/\s+/g,' ').trim() + ' ';
function sayIt(w){
  startListen({ silent:true, onDone: (t) => {
    if (norm(t).includes(norm(w.w))){ emote('excited'); status('', "Zo'r talaffuz! Aniq eshitdim."); }
    else { emote('gentle'); status('', `"${t}" deb eshitdim. Sekin tinglab, yana urinib ko'ring.`); speak(w.w, 0.7); }
  }});
}
/* "Yozish": see the Uzbek meaning (and the example with a gap), type the English. Active recall sticks best. */
const escRe = t => String(t).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const plain = t => String(t).toLowerCase().replace(/[’`]/g, "'").replace(/[^a-z' ]+/g, ' ').replace(/\s+/g, ' ').trim();
function near(a, b){
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, d = 0;
  while (i < a.length && j < b.length){ if (a[i] === b[j]){ i++; j++; continue; } if (++d > 1) return false; if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; } }
  return d + (a.length - i) + (b.length - j) <= 1;
}
function renderWrite(box){
  const w = cur, wr = el('div','quiz write');
  wr.append(el('div','box', w.box ? BOXNAME[w.box] + ' · inglizchasini yozing' : 'Inglizchasini yozing'), el('div','qword uzq', w.uz));
  const re = new RegExp('\\b' + escRe(w.w) + "[a-z']*", 'i');
  if (w.ex && re.test(w.ex)) wr.append(el('div','cloze', w.ex.replace(re, '_____')));
  const inp = el('input','winput'); inp.type = 'text'; inp.autocomplete = 'off'; inp.setAttribute('autocapitalize','off'); inp.spellcheck = false; inp.placeholder = 'Inglizcha…';
  const fb = el('div','wfb'); let shown = 0, done = false;
  const hint = btn('tool','Yordam (1 harf)', () => { shown = Math.min(w.w.length, shown + 1); inp.value = w.w.slice(0, shown); inp.focus(); });
  const go = btn('btn primary','Tekshirish', check);
  function check(){
    if (done){ return next(null, done.res); }
    const a = plain(inp.value), b = plain(w.w);
    if (!a){ inp.focus(); return; }
    const ok = a === b, close = !ok && b.length > 3 && near(a, b);
    const res = ok ? (shown ? 'hard' : true) : close ? 'hard' : false;
    done = { res };
    inp.disabled = true; hint.hidden = true;
    fb.className = 'wfb ' + (ok ? 'good' : close ? 'close' : 'bad');
    fb.textContent = ok ? (shown ? "To'g'ri (yordam bilan)." : "To'g'ri! Barakalla.") : close ? `Deyarli! To'g'risi: ${w.w}` : `To'g'risi: ${w.w}`;
    if (ok) feathers(fb, 6);
    if (w.ex) wr.append(el('div','ex', w.ex));
    speak(w.w + (w.ex ? '. ' + w.ex : ''), 0.85);
    go.textContent = 'Keyingisi';
  }
  inp.onkeydown = e => { if (e.key === 'Enter'){ e.preventDefault(); check(); } };
  const row = el('div','wrow2'); row.append(hint, go);
  wr.append(inp, row, fb); box.append(wr);
  setTimeout(() => { try { inp.focus(); } catch(e){} }, 200);
}

/* 3000-word course card: progress by level, words per day, quick "I already know these" check */
/* ===== vocabulary by level (CEFR): words by frequency band, sentence patterns and topic packs ===== */
const VLEVELS = ['A1', 'A2', 'B1', 'B2'];
const VL_INFO = {
  A1: "Boshlang'ich: eng zarur 500 so'z va oddiy gaplar. Tanishuv, raqamlar, kundalik ishlar.",
  A2: "Asosiy: kundalik hayot, xarid, yo'l, ish haqida oddiy suhbat.",
  B1: "O'rta: ishda va safarda erkin gaplashish, fikr bildirish, tajriba haqida gapirish.",
  B2: "Yuqori o'rta: yig'ilish, muzokara, murakkab fikrlarni aniq aytish."
};
/* frequency bands of the 3000 course -> level (1-513 A1, 514-1026 A2, 1027-2052 B1, 2053+ B2) */
const coreLevel = i => { const b = levelOf(i); return b === 0 ? 'A1' : b === 1 ? 'A2' : b <= 3 ? 'B1' : 'B2'; };
const PAT_LV = {};
['My name is ...', "I'm from ...", 'I work as ...', 'Do you ...?', 'Are you ...?', 'How much is/are ...?', 'Can I ...?', "I'd like ...", "Let's ...", 'I think (that) ...', 'I have to ...', '..., because ...', '... is bigger than ...', 'There is / There are ...', "I'm happy that ...", 'Sorry, could you repeat that?', 'How do you say ... in English?', 'I will ...', 'Is there a ... near here?', 'What time does ... start?', 'How do I get to ...?', "I'm looking for ...", 'Could you speak more slowly?', 'Let me think.', 'Could you ..., please?', 'May I ...?', 'Would you like ...?', 'In my free time, I ...']
  .forEach(w => PAT_LV[w] = 'A1');
["I've been ...ing for ...", 'How long have you ...?', 'Have you ever ...?', "Would you mind ...ing?", 'Do you want me to ...?', 'It seems (that) ...', 'The problem is (that) ...', 'It depends on ...', 'To be honest, ...', "I'm about to ...", "I've just ...", "I've already ...", "I haven't ... yet.", 'I used to ...', 'It takes ... to ...', "You'd better ...", "You mustn't ...", "If ..., I'll ...", "That's why ...", 'Although ..., ...', 'In order to ...', "... is the best ... I've ever ...", '... is as ... as ...', "It's too ... to ...", '... enough to ...', "I'm looking forward to ...ing", 'I feel like ...ing', "I'm tired of ...ing", "It's a pity (that) ...", "I'm responsible for ...", 'Let me check and get back to you.', 'We need to ... by ...', 'The main issue is ...', "What's the status of ...?", 'Can we schedule a meeting for ...?', 'I have a reservation under ...', 'Could you recommend ...?', 'What do you mean by ...?', 'What I mean is ...', 'Anyway, ...', "I'm worried about ...", "I can't wait to ...", 'Make sure (that) ...', "I don't agree because ...", 'In my opinion, ...', "It's important to ...", "I'll take care of it.", "I'm working on ...", 'How long does it take to ...?', 'Is breakfast included?', 'Can you show me on the map?', "I'd like to pay by ...", 'Excuse me, is this seat taken?']
  .forEach(w => PAT_LV[w] = 'B1');
['By the time ..., I had ...', 'If I had ..., I would ...', "If I were you, I'd ...", 'Unless ..., ...', 'The more ..., the more ...', 'The point is ...', 'As far as I know, ...', "As soon as ..., I'll ...", "I'm not sure if ..."]
  .forEach(w => PAT_LV[w] = 'B2');
const patLevel = w => PAT_LV[w] || 'A2';
const PACK_LV = { daily:'A1', food:'A1', travel:'A1', home:'A1', shopping:'A1', city:'A1', time:'A1', feel:'A2', talk:'A2', work:'A2', health:'A2', polite:'A2', trip:'A2', tech:'A2', phrasal:'B1', opinion:'B1', linkers:'B1', jobtalk:'B1', meetings:'B1', engineer:'B1', feelings2:'B2' };
Object.entries(window.QumriPacks2 || {}).forEach(([k, p]) => { if (!PACK_LV[k]) PACK_LV[k] = p.lv; });
const vlevel = () => VLEVELS.includes(settings.vlevel) ? settings.vlevel : ({ A2:'A2', B1:'B1', B2:'B2', C1:'B2' }[settings.level] || 'A2');
const levelWords = lv => CORE.list.filter(x => coreLevel(x.i) === lv);
/* new course words come from the chosen level first, then the next ones */
function coreSource(){ const i = VLEVELS.indexOf(vlevel()); return VLEVELS.slice(i).concat(VLEVELS.slice(0, i)).flatMap(levelWords); }
function addPackItems(items, src, b){
  let n = 0; items.forEach(i => { if (!hasWord(i.w)) words.push(Object.assign({ w:i.w, uz:i.uz, ex:i.ex, box:0, due:addDays(Math.floor(n++ / 8)), src }, i.trick ? { trick:i.trick } : {})); });
  LS.set('words', words); queue = []; renderWordsRoom(); emote('excited'); if (b) feathers(b, 8);
  status('', n ? `${n} ta qo'shildi: kuniga 8 tadan chiqadi.` : "Bular allaqachon bor.");
}
function packBtn(title, items, kind, src){
  const have = items.filter(i => hasWord(i.w)).length, full = have === items.length;
  const b = btn('pack' + (full ? ' added' : ''), '', () => { if (!full) addPackItems(items, src, b); });
  b.append(el('b', null, title), el('span', null, full ? "Qo'shilgan ✓" : `${items.length} ta ${kind}${have ? `, ${have} tasi bor` : ''}`));
  return b;
}
function renderCourse(){
  const box = $('course'); if (!box) return; box.innerHTML = '';
  if (!CORE.list.length){ box.hidden = true; return; }
  const map = new Map(words.map(w => [String(w.w).toLowerCase(), w])), cur = vlevel();
  /* overview: every level at a glance */
  const stat = {}; VLEVELS.forEach(l => stat[l] = { total:0, added:0, learned:0 });
  CORE.list.forEach(x => { const s = stat[coreLevel(x.i)]; s.total++; const w = map.get(x.w.toLowerCase()); if (w){ s.added++; if (isLearned(w)) s.learned++; } });
  const tabs = el('div', 'vtabs');
  VLEVELS.forEach(l => { const s = stat[l], b = btn('vtab' + (l === cur ? ' on' : ''), '', () => { settings.vlevel = l; saveSettings(); renderCourse(); renderPacks(); });
    const bar = el('i'); bar.style.setProperty('--p', (s.learned / s.total * 100).toFixed(1) + '%'); b.append(el('b', null, l), el('small', null, `${s.learned}/${s.total}`), bar); tabs.append(b); });
  box.append(tabs);
  const s = stat[cur];
  box.append(el('p', 'note', VL_INFO[cur]));
  const head = el('div','chead'); head.append(el('b', null, `${cur}: ${s.learned} ta yodlangan · ${s.added} / ${s.total} boshlangan`), el('span', null, "Shu darajaning eng ko'p ishlatiladigan so'zlari, chastota bo'yicha"));
  box.append(head);
  const bar = el('div','cbar'); const a = el('i','a'), b2 = el('i','b'); a.style.width = (s.added / s.total * 100).toFixed(1) + '%'; b2.style.width = (s.learned / s.total * 100).toFixed(1) + '%'; bar.append(a, b2); box.append(bar);
  const per = el('div','cper'); per.append(el('span', null, "Kuniga yangi so'z:"));
  const seg = el('div','seg');
  [0, 5, 10, 15, 20].forEach(n => { const b = btn('', n ? String(n) : "To'xtat", () => { settings.coreN = n; saveSettings(); renderCourse(); }); b.setAttribute('aria-pressed', coreN() === n); seg.append(b); });
  per.append(seg); box.append(per);
  const acts = el('div','cacts');
  acts.append(btn('btn', `+${coreN() || 10} ta ${cur} so'z hozir`, () => { const n = coreDaily(true); emote(n ? 'excited' : 'gentle'); status('', n ? `${n} ta yangi so'z qo'shildi. Kartochkadan boshlang!` : "Hamma so'zlar qo'shib bo'lingan!"); renderWordsRoom(); }));
  acts.append(btn('btn', "Bilganlarimni belgilash", () => renderKnown(box)));
  acts.append(btn('btn', '🎯 Darajamni aniqlash', () => renderPlacement(box)));
  box.append(acts);
}
/* show the next 40 words of the chosen level; tap the ones you already know */
function renderKnown(box){
  const have = wordSet(), next40 = levelWords(vlevel()).filter(x => !have.has(x.w.toLowerCase())).slice(0, 40), pick = new Set();
  const p = el('div','known');
  p.append(el('p','note',"Biladigan so'zlaringizni bosing. Ular yodlanganlar qatoriga o'tadi va bir oydan keyin bir marta tekshiriladi. Qolganlari navbat bilan o'rgatiladi."));
  const chips = el('div','chips');
  next40.forEach(x => { const c = btn('chip', x.w, () => { pick.has(x) ? pick.delete(x) : pick.add(x); c.classList.toggle('on', pick.has(x)); }); c.title = x.uz + (uzr(x.w) ? ' · o\'qilishi: ' + uzr(x.w) : ''); chips.append(c); });
  p.append(chips);
  const row = el('div','cacts');
  row.append(btn('btn primary', 'Saqlash', () => {
    pick.forEach(x => words.push({ w:x.w, uz:x.uz, ex:x.ex, box:5, due:addDays(30), src:'core', seen:1 }));
    if (pick.size){ LS.set('words', words); emote('proud'); status('', `${pick.size} ta so'z "bilaman" deb belgilandi.`); }
    renderWordsRoom();
  }), btn('btn', 'Bekor qilish', () => renderCourse()));
  p.append(row); box.innerHTML = ''; box.append(p);
}
/* one-minute placement: 8 random words from each level, tick the ones you know -> suggested level */
function renderPlacement(box){
  const have = wordSet(), sample = {}, pick = new Set();
  VLEVELS.forEach(l => { const pool = levelWords(l); sample[l] = shuffle(pool.slice(0, 500)).slice(0, 8); });
  box.innerHTML = '';
  const p = el('div','known');
  p.append(el('div', 'dtitle', '🎯 Darajani aniqlash'), el('p','note',"Ma'nosini aniq biladigan so'zlaringizni bosing (taxmin qilmang). 32 ta so'z, 1 daqiqa."));
  const chips = el('div','chips');
  shuffle(VLEVELS.flatMap(l => sample[l].map(x => [l, x]))).forEach(([l, x]) => { const c = btn('chip', x.w, () => { pick.has(x) ? pick.delete(x) : pick.add(x); c.classList.toggle('on', pick.has(x)); }); chips.append(c); });
  p.append(chips);
  const row = el('div','cacts');
  row.append(btn('btn primary', 'Natija', () => {
    const pct = {}; VLEVELS.forEach(l => pct[l] = Math.round(sample[l].filter(x => pick.has(x)).length / sample[l].length * 100));
    const lv = VLEVELS.find(l => pct[l] < 75) || 'B2';
    settings.vlevel = lv; saveSettings();
    pick.forEach(x => { if (!have.has(x.w.toLowerCase())) words.push({ w:x.w, uz:x.uz, ex:x.ex, box:5, due:addDays(30), src:'core', seen:1 }); });
    LS.set('words', words);
    box.innerHTML = '';
    const r = el('div','known'); r.append(el('div', 'dtitle', `Sizga mos daraja: ${lv}`));
    VLEVELS.forEach(l => { const row = el('div','clrow'); const bar = el('div','cbar'); const a = el('i','b'); a.style.width = pct[l] + '%'; bar.append(a); row.append(el('span', null, l), bar, el('small', null, pct[l] + '%')); r.append(row); });
    r.append(el('p','note', `${lv} darajasidagi so'zlarning taxminan ${100 - pct[lv]}% ini hali bilmaysiz: eng tez o'sish shu yerda. Bilgan so'zlaringiz "yodlangan" deb belgilandi, yangi so'zlar endi ${lv} darajasidan keladi.`));
    r.append(btn('btn primary', 'Boshlash', () => { coreDaily(true); renderWordsRoom(); }));
    box.append(r); emote('proud');
  }), btn('btn', 'Bekor qilish', () => renderCourse()));
  p.append(row); box.append(p);
}
function renderPacks(){
  const cur = vlevel(), boxP = $('patPacks'), box0 = $('packs'); if (boxP) boxP.innerHTML = ''; box0.innerHTML = '';
  $('patTitle').textContent = `Gap qoliplari · ${cur}`; $('packTitle').textContent = `Mavzuli so'zlar · ${cur}`;
  /* sentence patterns of this level, grouped by situation */
  (CORE.patterns || []).forEach(g => {
    const items = g.list.filter(x => patLevel(x.w) === cur); if (!items.length) return;
    boxP.append(packBtn(g.uz, items, 'qolip', 'pattern'));
  });
  if (!boxP.childElementCount) boxP.append(el('p', 'note', "Bu darajada qolip yo'q."));
  Object.entries(PACKS).forEach(([k, p]) => { if (p.pat || (PACK_LV[k] || 'A2') !== cur) return; box0.append(packBtn(p.uz, packItems(p), "so'z", 'pack')); });
  if (!box0.childElementCount) box0.append(el('p', 'note', "Bu darajada mavzuli to'plam yo'q: boshqa darajani tanlang."));
}
function renderWordList(){
  const box = $('wordList'); box.innerHTML = '';
  if (!words.length){ box.append(el('p','empty',"Hali so'z yo'q.")); return; }
  words.slice().reverse().slice(0, 80).forEach(w => {
    const r = el('div','wrow'); const left = el('div'); left.append(el('b', null, w.w)); left.append(rdEl(w.w, 'rdi'), el('small', null, ' — ' + w.uz));
    const lv = el('div','lv'); lv.title = BOXNAME[w.box]; for (let i = 1; i <= 5; i++) lv.append(el('i', w.box >= i ? 'on' : ''));
    r.append(left, lv); box.append(r);
  });
}
function renderBadge(){ const n = due().length; $('dueBadge').hidden = !n; $('dueBadge').textContent = n; }
/* a small lookup: type any English word or sentence, see how it reads and hear it */
function renderPronBox(){
  const box = $('pronBox'); if (!box || box.childElementCount) return;
  const inp = el('input', 'winput'); inp.type = 'text'; inp.placeholder = 'Inglizcha so\'z yoki gap…'; inp.setAttribute('autocapitalize', 'off'); inp.spellcheck = false; inp.maxLength = 200;
  const out = el('div', 'pronout'); let t = null;
  const show = () => { out.replaceChildren(); const v = inp.value.trim(); if (!v) return; const r = rdEl(v, 'rd rdbig'); out.append(r, btn('tool', '🔊 Tinglash', () => speakParts([{ text: v, rate: 0.85 }])));
    if (r.hidden && !SERVER) out.append(el('p', 'note', "Bu so'z ichki lug'atda yo'q: Telegram ilovasida to'liq lug'at (126 ming so'z) ishlaydi.")); };
  inp.oninput = () => { clearTimeout(t); t = setTimeout(show, 350); };
  box.append(inp, out, el('p', 'note', "O'qilishi taxminiy: inglizcha tovushlarni o'zbek harflari bilan yozdik. «th» — til uchi tishlar orasida (think, this); «w» — lablar dumaloq, qisqa «u» (what = wat); «r» yumshoq aytiladi."));
}
function renderWordsRoom(){ renderPronBox(); renderPractice(); renderCourse(); renderPacks(); renderWordList(); renderBadge(); }
function paintWm(){ document.querySelectorAll('[data-wm]').forEach(x => x.setAttribute('aria-pressed', x.dataset.wm === wmode)); }
document.querySelectorAll('[data-wm]').forEach(b => b.onclick = () => { stopDrill(); wmode = b.dataset.wm; document.querySelectorAll('[data-wm]').forEach(x => x.setAttribute('aria-pressed', x === b)); renderPractice(); });

/* ================= words by voice =================
   "Tinglab yodlash": a little audio lesson, hands-free: word, meaning in Uzbek, example, word again.
   "Gapirib yodlash": you repeat new words aloud; for words you know, you hear the meaning and say the English word. */
let drill = null;
function drillList(){
  const d = due().sort((a,b) => a.box - b.box);
  const learning = words.filter(w => !d.includes(w) && w.box < 4).sort((a,b) => (a.seen||0) - (b.seen||0));
  return d.concat(learning).slice(0, 15);
}
function stopDrill(){ if (!drill) return; drill.stop = true; drill = null; stopSpeaking(); stopListen(); const c = document.querySelector('.vcard'); if (c) c.classList.remove('playing'); }
function renderVoice(box){
  const list = drillList();
  const p = el('div','vpanel'), card = el('div','vcard');
  const bars = el('div','bars'); for (let i = 0; i < 5; i++) bars.append(el('i'));
  const step = el('div','step', list.length ? `${list.length} ta so'z tayyor` : "Hamma so'zlar yodlangan!");
  const big = el('div','big', list[0] ? list[0].w : '🎉'), uz = el('div','uz', list[0] ? list[0].uz : ''), ex = el('div','ex', list[0] ? list[0].ex : '');
  const rdw = el('div'); if (list[0]) rdw.append(rdEl(list[0].w));
  card.append(bars, step, big, rdw, uz, ex); p.append(card);
  const bl = el('button','vbtn listen'); bl.append(el('span',null,'Tinglab yodlash'), el('small',null,"Yo'lda, quloqchinda"));
  const bs = el('button','vbtn speak'); bs.append(el('span',null,'Gapirib yodlash'), el('small',null, micBlocked ? 'Mikrofon kerak' : 'Aytib, eslab qolish'));
  bl.disabled = bs.disabled = !list.length; if (micBlocked) bs.disabled = true;
  const stopB = btn('btn','To\'xtatish', () => { stopDrill(); renderPractice(); }); stopB.hidden = true;
  const btns = el('div','vbtns'); btns.append(bl, bs); p.append(btns, stopB);
  if (micBlocked) p.append(el('p','note',"Gapirib yodlash uchun mikrofon kerak: Telegram versiyasida yoki faylni Chrome'da oching. Tinglab yodlash hamma joyda ishlaydi."));
  box.append(p);
  const ui = { card, step, big, uz, ex, show(w, hideEn, label){ step.textContent = label; big.textContent = w.w; rdw.replaceChildren(rdEl(w.w)); rdw.classList.toggle('hide', !!hideEn); uz.textContent = w.uz; ex.textContent = w.ex || ''; big.classList.toggle('hide', !!hideEn); ex.classList.toggle('hide', !!hideEn); } };
  bl.onclick = () => { btns.hidden = true; stopB.hidden = false; runWordListen(list, ui); };
  bs.onclick = () => { btns.hidden = true; stopB.hidden = false; runSpeak(list, ui); };
}
const listenOnce = () => new Promise(res => { if (!startListen({ silent:true, onDone: t => res(t), onEmpty: () => res('') })) res(''); });
async function runWordListen(list, ui){
  stopDrill(); const me = drill = {}; ui.card.classList.add('playing'); setEmo('happy');
  for (let round = 0; round < 2 && !me.stop; round++){
    for (let i = 0; i < list.length && !me.stop; i++){
      const w = list[i]; ui.show(w, false, `${i+1} / ${list.length}${round ? ' · takror' : ''}`);
      await speakParts([{ text:w.w, rate:0.75, pause:500 }, { text:w.uz, uz:true, force:true, pause:400 }, { text:w.ex || w.w, rate:0.85, pause:500 }, { text:w.w, rate:0.75 }]);
      if (me.stop) return;
      w.heard = (w.heard||0) + 1; LS.set('words', words); activity(); await sleep(900);
    }
  }
  if (!me.stop){ ui.card.classList.remove('playing'); ui.step.textContent = 'Tugadi! Endi gapirib yodlab ko\'ring'; emote('proud'); drill = null; }
}
async function runSpeak(list, ui){
  stopDrill(); const me = drill = {}; ui.card.classList.add('playing'); let okCount = 0;
  for (let i = 0; i < list.length && !me.stop; i++){
    const w = list[i], fresh = w.box === 0;
    if (fresh){
      ui.show(w, false, `${i+1} / ${list.length} · Takrorlang`);
      await speakParts([{ text:w.uz, uz:true, force:true, pause:300 }, { text:'Say it with me: ' + w.w, rate:0.8 }]); if (me.stop) return;
      let t = await listenOnce(); if (me.stop) return;
      let ok = norm(t).includes(norm(w.w));
      if (!ok){ setEmo('gentle'); await speakParts([{ text:'Once more, slowly: ' + w.w, rate:0.7 }]); if (me.stop) return; t = await listenOnce(); if (me.stop) return; ok = norm(t).includes(norm(w.w)); }
      if (ok){ okCount++; emote('excited'); await speakParts([{ text: ['Perfect!','Great job!','Yes, exactly!','Lovely!'][i % 4] + ' ' + (w.ex || ''), rate:0.9 }]); }
      else { setEmo('gentle'); await speakParts([{ text:"No problem, we'll practise it again soon.", rate:0.9 }]); }
      grade(w, ok);
    } else {
      ui.show(w, true, `${i+1} / ${list.length} · Inglizchasi qanday?`);
      await speakParts([{ text:w.uz, uz:true, force:true, pause:200 }, { text:'How do you say it in English?', rate:0.9 }]); if (me.stop) return;
      const t = await listenOnce(); if (me.stop) return;
      const ok = norm(t).includes(norm(w.w));
      ui.show(w, false, ok ? "To'g'ri!" : "Mana bunday:");
      if (ok){ okCount++; emote('proud'); await speakParts([{ text:'Yes! ' + w.w + '. ' + (w.ex || ''), rate:0.9 }]); }
      else { setEmo('gentle'); await speakParts([{ text:'It\'s ' + w.w + '. ' + w.w + '.', rate:0.75 }]); }
      grade(w, ok);
    }
    renderBadge(); await sleep(400);
  }
  if (!me.stop){ ui.card.classList.remove('playing'); ui.step.textContent = `Tugadi! ${okCount} / ${list.length} to'g'ri`; if (okCount) feathers(ui.card, 14); drill = null; renderWordList(); }
}

/* ================= my mistakes =================
   Every mistake from the chats lands here with its explanation. "Gapirib mashq": you hear the Uzbek
   explanation, say the correct sentence, and it is checked. Two correct answers = learned. */
const words_of = t => norm(t).split(' ').filter(Boolean);
function similar(a, b){ const A = words_of(a), B = words_of(b); if (!B.length) return 0; let hit = 0; B.forEach(w => { if (A.includes(w)) hit++; }); return hit / Math.max(B.length, A.length * 0.8); }
function lastDays(n){ const out = [], d = new Date(); for (let i = 0; i < n; i++){ out.push(dkey(d)); d.setDate(d.getDate() - 1); } return out; }
function growthCard(){
  const c = el('div','growth'); c.append(el('div','k','Mening o\'sishim'));
  const w7 = P.wpm(flu, lastDays(7)), w14 = P.wpm(flu, lastDays(14).slice(7)), td = flu[today()];
  const row = el('div','gstats');
  const stat = (big, small) => { const s = el('div','gs'); s.append(el('b', null, big), el('span', null, small)); row.append(s); };
  stat(w7 ? String(w7) : '—', "so'z/daqiqa" + (w7 && w14 ? (w7 > w14 ? ` ⬆️ +${w7 - w14}` : '') : ''));
  stat(td ? String(td.w) : '0', "bugun aytilgan so'z");
  stat(String(mistakes.filter(m => (m.ok||0) >= 2).length), "o'zlashtirilgan xato");
  c.append(row);
  if (td && td.f >= 3) c.append(el('p','note', `Bugun ${td.f} marta "um/eee" dedingiz. To'xtab qolsangiz, "Let me think..." yoki "Well..." deb ko'ring.`));
  const weak = P.weakOf(mistakes).slice(0, 4);
  if (weak.length){
    const max = weak[0].n; const wl = el('div','weak'); wl.append(el('div','wk', 'Zaif tomonlar (hamroh suhbatda shularni ko\'proq mashq qildiradi)'));
    weak.forEach(x => { const r = el('div','wrow2'); const bar = el('i'); bar.style.width = Math.round(x.n / max * 100) + '%'; const tr = el('span','bar'); tr.append(bar); r.append(el('span','wl', x.label), tr, el('b', null, String(x.n))); wl.append(r); });
    c.append(wl);
  } else if (!w7) c.append(el('p','note', "Ovoz bilan gaplashganingiz sari bu yerda tezligingiz va zaif tomonlaringiz ko'rinadi."));
  return c;
}
function renderMistakes(box){
  const p = el('div','mpanel');
  if (!mistakes.length){
    const d = el('div','done'); d.append(el('div','big','Hozircha xato yo\'q'), el('div','note',"Gaplashganingizda qilgan xatolaringiz tushuntirishi bilan shu yerga yig'iladi. Keyin ularni ovoz chiqarib mashq qilasiz."));
    d.append(btn('btn primary',"Gaplashishga o'tish", () => setRoom('talk'))); box.append(d); return;
  }
  p.append(growthCard());
  const todo = mistakes.filter(m => (m.ok||0) < 2).slice(-10).reverse();
  const run = btn('btn primary', todo.length ? `Gapirib mashq qilish · ${todo.length} ta` : "Hammasi o'zlashtirilgan!", () => runMistakes(todo, p));
  run.disabled = !todo.length || micBlocked;
  p.append(run);
  if (micBlocked) p.append(el('p','note',"Gapirib mashq qilish uchun mikrofon kerak (Telegram yoki Chrome)."));
  const live = el('div','mlive'); live.hidden = true; p.append(live);
  const list = el('div','mlist');
  mistakes.slice().reverse().slice(0, 60).forEach(m => {
    const it = el('div','mitem' + ((m.ok||0) >= 2 ? ' learned' : ''));
    if (m.said) it.append(el('div','said', m.said));
    const b = el('div','better'); b.append(el('span', null, m.better), btn('hear','Eshitish', () => speakParts([{ text:m.better, rate:0.85 }]))); it.append(b);
    if (m.en) it.append(el('div','ten', m.en));
    if (m.uz) it.append(el('div','tuz', m.uz));
    const meta = el('div','mmeta'); meta.append(el('span', null, (m.n > 1 ? `${m.n} marta takrorlangan · ` : '') + ((m.ok||0) >= 2 ? "o'zlashtirildi" : `${m.ok||0}/2 to'g'ri`)));
    meta.append(btn('chipbtn',"O'chirish", () => { mistakes = mistakes.filter(x => x !== m); LS.set('mistakes', mistakes); renderPractice(); }));
    it.append(meta); list.append(it);
  });
  p.append(list); box.append(p);
}
async function runMistakes(list, panel){
  stopDrill(); const me = drill = {}; const live = panel.querySelector('.mlive'); live.hidden = false; panel.querySelector('.btn.primary').hidden = true;
  const stopB = btn('btn','To\'xtatish', () => { stopDrill(); renderPractice(); }); panel.insertBefore(stopB, live);
  let good = 0;
  for (let i = 0; i < list.length && !me.stop; i++){
    const m = list[i]; live.innerHTML = '';
    live.append(el('div','step', `${i+1} / ${list.length} · To'g'ri shaklini ayting`));
    if (m.said) live.append(el('div','said', m.said));
    if (m.uz) live.append(el('div','tuz', m.uz));
    const ans = el('div','better'); ans.textContent = '…'; live.append(ans);
    await speakParts([{ text:m.uz || 'Fix this sentence.', uz:true, force:true, pause:200 }, { text:'Say it correctly.', rate:0.9 }]); if (me.stop) return;
    let t = await listenOnce(); if (me.stop) return;
    let ok = similar(t, m.better) >= 0.75;
    if (!ok){
      ans.textContent = m.better; setEmo('gentle');
      await speakParts([{ text:m.better, rate:0.75, pause:200 }, { text:'Again, please.', rate:0.9 }]); if (me.stop) return;
      t = await listenOnce(); if (me.stop) return; ok = similar(t, m.better) >= 0.75;
    }
    ans.textContent = m.better; live.append(el('div', ok ? 'res ok' : 'res', ok ? "To'g'ri! " + (t ? '“' + t + '”' : '') : 'Siz: “' + (t || '…') + '”'));
    if (ok){ good++; m.ok = (m.ok||0) + 1; emote('proud'); await speakParts([{ text:'Perfect!', pause:300 }]); }
    else { m.ok = 0; setEmo('gentle'); await sleep(900); }
    LS.set('mistakes', mistakes); activity(); await sleep(400);
  }
  if (!me.stop){ drill = null; renderPractice(); status('', `Xatolar mashqi: ${good} / ${list.length} to'g'ri`); }
}

/* ================= companion picker ================= */
function openChar(){ LS.set('charSeen', true); renderCharSheet(); $('charSheet').classList.add('open'); }
function applyChar(newFriend){
  paintChar(); saveSettings(); CH.paint($('avatarSvg'), settings.char, true);
  if (newFriend){ stopListen(); stopSpeaking(); startTalk(true); } else setEmo('excited');
  feathers(q, 6);
}
function renderCharSheet(){
  const pick = $('charPick'); pick.innerHTML = '';
  Object.entries(CH.CHARS).forEach(([id, c]) => {
    const b = el('button','cp'); b.type = 'button'; b.setAttribute('aria-pressed', settings.char.id === id);
    const sv = document.createElementNS('http://www.w3.org/2000/svg','svg'); sv.setAttribute('viewBox','-10 0 260 240');
    CH.paint(sv, { id, acc: settings.char.id === id ? settings.char.acc : 'none', color: settings.char.id === id ? settings.char.color : '' }, true);
    b.append(sv, el('span', null, c.name), el('small', null, c.uz));
    b.onclick = () => { if (settings.char.id === id) return; settings.char = { id, color:'', acc:settings.char.acc, name:settings.char.name }; applyChar(true); renderCharSheet(); };
    pick.append(b);
  });
  const sw = $('swatches'); sw.innerHTML = '';
  const curColor = settings.char.color || charDef().color;
  [charDef().color].concat(CH.COLORS.filter(c => c !== charDef().color)).forEach(c => {
    const b = el('button','sw'); b.type = 'button'; b.style.background = c; b.setAttribute('aria-label', c); b.setAttribute('aria-pressed', c === curColor);
    b.onclick = () => { settings.char.color = c; applyChar(); renderCharSheet(); }; sw.append(b);
  });
  const ac = $('accs'); ac.innerHTML = '';
  Object.entries(CH.ACCS).forEach(([k, a]) => {
    const b = btn('acc-b', a.uz, () => { settings.char.acc = k; applyChar(); renderCharSheet(); }); b.setAttribute('aria-pressed', (settings.char.acc || 'none') === k); ac.append(b);
  });
  $('charName').value = settings.char.name || ''; $('charName').placeholder = charDef().name;
  renderStyles();
}
function renderStyles(){
  const box = $('styles'); box.innerHTML = '';
  Object.entries(P.STYLES).forEach(([k, st]) => {
    const b = el('button','stc'); b.type = 'button'; b.setAttribute('aria-pressed', settings.style === k);
    b.append(el('span','ti', st.ic), el('b', null, st.uz), el('small', null, st.d));
    b.onclick = () => applyStyle(k); box.append(b);
  });
}
const STYLE_EMO = { jiddiy:'thinking', faylasuf:'thinking', romantik:'love', gamxor:'gentle', hazilkash:'laughing', uyatchan:'gentle', ustoz:'thinking', ishbilarmon:'neutral' };
function applyStyle(k){
  if (!P.pick(P.STYLES, k) || settings.style === k) return;
  settings.style = k; saveSettings(); renderStyles();
  if (busy) return;
  stopListen(); stopSpeaking();
  const r = { emotion: STYLE_EMO[k] || 'excited', reply: P.STYLES[k].hi, praise_uz: P.STYLES[k].ic + ' ' + P.STYLES[k].uz + ' uslub yoqildi' };
  turns.push({ role:'assistant', content: JSON.stringify({ emotion:r.emotion, reply:r.reply }) }); saveChat();
  qMsg(r); emote(r.emotion); speakParts([{ text:r.reply }]);
}
$('charName').addEventListener('change', e => { setName(e.target.value, false); e.target.value = settings.char.name; });
$('openChar').onclick = openChar;
$('closeChar').onclick = () => $('charSheet').classList.remove('open');
$('hearChar').onclick = () => speakParts([{ text: settings.style === 'samimiy' ? `Hi! I'm ${cname()}. Let's practise English together!` : styleDef().hi }]);
CH.paint($('avatarSvg'), settings.char, true);

/* ================= rooms, settings ================= */
function setRoom(r){
  room = r; stopListen(); stopDrill(); stopFunAudio();
  document.querySelectorAll('.nav button').forEach(b => b.setAttribute('aria-selected', b.dataset.room === r));
  $('room-talk').hidden = r !== 'talk'; $('room-words').hidden = r !== 'words'; $('room-drill').hidden = r !== 'drill'; $('room-fun').hidden = r !== 'fun';
  if (r === 'drill'){ stopSpeaking(); renderDrill(); return; }
  if (r === 'fun'){ stopSpeaking(); renderFun(); return; }
  if (r === 'words'){ stopSpeaking(); queue = []; renderWordsRoom(); }
  else { status('', micBlocked ? 'Javob yozing' : 'Tugmani bosing va gapiring'); renderTargets(); }
}
document.querySelectorAll('.nav button').forEach(b => b.onclick = () => setRoom(b.dataset.room));
function openSheet(){ renderDays(); renderTestCard(); $('sheet').classList.add('open'); }
$('openSettings').onclick = openSheet; $('streakPill').onclick = openSheet;
$('closeSheet').onclick = () => $('sheet').classList.remove('open');
function renderDays(){
  const box = $('days'); box.innerHTML = '';
  for (let i = 13; i >= 0; i--){ const k = addDays(-i), m = mins(k); const c = el('i', (m >= +settings.goal ? 'l2' : m >= 1 ? 'l1' : '') + (i === 0 ? ' today' : '')); c.title = `${k}: ${m} daqiqa`; box.append(c); }
  const total = Math.floor(Object.values(days).reduce((a,b) => a+b, 0)/60000);
  $('statLine').textContent = `${streak()} kun ketma-ket · bugun ${mins(today())} daqiqa · jami ${total} daqiqa · ${words.filter(isLearned).length} ta so'z yodlangan`;
}
$('level').value = settings.level; $('goal').value = String(settings.goal); renderRate();
$('corrections').value = settings.corrections; $('calm').checked = settings.calm === false;
$('ansLang').value = settings.lang; $('gender').value = settings.gender; $('about').value = settings.about || '';
$('about').onchange = e => { settings.about = e.target.value.trim().slice(0, 200); saveSettings(); };
$('ansLang').onchange = e => { settings.lang = e.target.value === 'en' ? 'en' : 'both'; saveSettings(); };
$('gender').onchange = e => { settings.gender = ['female','male'].includes(e.target.value) ? e.target.value : 'auto'; ttsCache.clear(); saveSettings(); speakParts([{ text: settings.gender === 'male' ? "Hi! This is how I sound now." : settings.gender === 'female' ? "Hi! This is my new voice." : "Hi! This is my own voice." }]); };
$('corrections').onchange = e => { settings.corrections = e.target.value === 'main' ? 'main' : 'all'; saveSettings(); };
$('calm').onchange = e => { settings.calm = !e.target.checked; saveSettings(); applyCalm(); };
$('apikey').value = settings.key; $('oakey').value = settings.oakey; $('readUz').checked = settings.readUz;
$('level').onchange = e => { settings.level = e.target.value; saveSettings(); };
$('goal').onchange = e => { settings.goal = +e.target.value; saveSettings(); renderGoal(); renderDays(); };
function rateIdx(){ const r = +settings.rate || 0.85; let k = 0; RATES.forEach((x, i) => { if (Math.abs(x - r) < Math.abs(RATES[k] - r)) k = i; }); return k; }
function renderRate(){ const k = rateIdx(); $('rate').value = String(RATES[k]); const ic = RATES[k] < 0.9 ? '🐢' : RATES[k] > 1 ? '🐇' : '▶'; const t = $('qrateTop'); t.textContent = ic; t.append(el('small', null, RATES[k] + 'x')); t.title = "O'qish tezligi: " + RATE_NAMES[k]; document.querySelectorAll('.qrate').forEach(b => b.textContent = ic + ' ' + RATE_NAMES[k]); }
function setRate(r, test){ settings.rate = RATES[Math.max(0, RATES.indexOf(+r))] || 0.85; saveSettings(); renderRate(); if (test){ speakParts([{ text: 'This is my reading speed now.' }]); } }
/* quick button: cycles slow -> fast */
const nextRate = () => RATES[(rateIdx() + 1) % RATES.length];
function rateBtn(){ const b = btn('btn qrate', '', () => setRate(nextRate(), true)); b.title = "O'qish tezligi"; setTimeout(renderRate); return b; }
$('rate').onchange = e => setRate(+e.target.value, true);
$('qrateTop').onclick = () => setRate(nextRate(), true);
/* one time: everyone's voice becomes a little slower (the user asked for it); later choices are kept */
function migrateRate(final){ if (LS.get('rateV', 0) >= 2) return; if (+settings.rate >= 0.9 && +settings.rate <= 1) settings.rate = 0.85; if (final){ LS.set('rateV', 2); saveSettings(); } renderRate(); }
migrateRate(!SERVER);
function renderVolume(){ const v = Math.round(vol() * 100); $('volume').value = v; $('volVal').textContent = v + '%'; const ic = v < 35 ? '🔈' : v < 75 ? '🔉' : '🔊'; document.querySelectorAll('.qvol').forEach(b => b.textContent = ic + ' ' + v + '%'); const t = $('qvolTop'); t.textContent = ic; t.append(el('small', null, String(v))); }
function setVolume(v, test){ settings.volume = Math.max(5, Math.min(100, Math.round(v))) / 100; applyVolume(); renderVolume(); saveSettings(); if (test){ clearTimeout(setVolume.t); setVolume.t = setTimeout(() => speakParts([{ text: 'This is how loud I am now.' }]), 350); } }
$('volume').oninput = e => setVolume(+e.target.value, false);
$('volume').onchange = e => setVolume(+e.target.value, true);
/* quick button: 30% -> 50% -> 70% -> 100% */
const nextVol = () => { const v = Math.round(vol() * 100); return v < 30 ? 30 : v < 50 ? 50 : v < 70 ? 70 : v < 100 ? 100 : 30; };
function volBtn(){ const b = btn('btn qvol', '', () => setVolume(nextVol(), true)); b.title = 'Ovoz balandligi'; setTimeout(renderVolume); return b; }
$('qvolTop').onclick = () => setVolume(nextVol(), true);
renderVolume();
$('voice').onchange = e => { settings.voice = e.target.value; saveSettings(); };
$('apikey').onchange = e => { settings.key = e.target.value.trim(); saveSettings(); };
$('oakey').onchange = e => { settings.oakey = e.target.value.trim(); saveSettings(); };
$('readUz').onchange = e => { settings.readUz = e.target.checked; saveSettings(); };
$('newChat').onclick = () => { $('sheet').classList.remove('open'); stopListen(); stopSpeaking(); topic = 'free'; settings.topic = 'free'; saveSettings(); renderTopics(); startTalk(true); };
let armed = false;
$('resetAll').onclick = e => {
  if (!armed){ armed = true; e.target.textContent = "Ha, hammasini o'chir"; setTimeout(() => { armed = false; e.target.textContent = "Barcha natijalarni o'chirish"; }, 4000); return; }
  words = []; days = {}; chat = []; LS.set('words', []); LS.set('chat', []); LS.set('lastDay', null); LS.set('days', {});
  armed = false; e.target.textContent = "Barcha natijalarni o'chirish"; renderGoal(); renderDays(); renderWordsRoom(); startTalk(true);
};

/* reminder hours (Telegram): the bot writes first, with a question to answer by voice */
const REMIND_HOURS = [8, 9, 12, 15, 18, 20, 22];
let remindHours = [];
function renderRemind(h){
  remindHours = h; $('remindBox').hidden = false; const box = $('remindHours'); box.innerHTML = '';
  REMIND_HOURS.forEach(x => { const b = btn('acc-b', String(x).padStart(2,'0') + ':00', () => {
    const next = remindHours.includes(x) ? remindHours.filter(y => y !== x) : remindHours.concat(x).sort((a,b) => a-b);
    api('/api/remind', { hours:next }).then(r => r.json()).then(j => renderRemind(j.hours || next)).catch(e => status('', errText(e)));
  }); b.setAttribute('aria-pressed', remindHours.includes(x)); box.append(b); });
}

/* ================= Telegram Mini App ================= */
function applyTgTheme(){
  document.documentElement.setAttribute('data-theme', TG.colorScheme === 'dark' ? 'dark' : 'light');
  const c = TG.colorScheme === 'dark' ? '#0E2142' : '#DDF1F7';
  try { TG.setHeaderColor(c); TG.setBackgroundColor(c); TG.setBottomBarColor && TG.setBottomBarColor(TG.colorScheme === 'dark' ? '#081530' : '#F4F9FC'); } catch(e){}
}
async function initTelegram(){
  TG.ready(); TG.expand(); try { TG.disableVerticalSwipes && TG.disableVerticalSwipes(); } catch(e){}
  applyTgTheme(); TG.onEvent('themeChanged', applyTgTheme);
  $('keyBox').hidden = true;
  const back = TG.BackButton;
  const SHEETS = ['testSheet','askSheet','topicSheet','charSheet','sheet'];
  const sync = () => (SHEETS.some(id => $(id).classList.contains('open')) || room !== 'talk') ? back.show() : back.hide();
  ['topicSheet','askSheet','testSheet'].forEach(id => new MutationObserver(sync).observe($(id), { attributes:true, attributeFilter:['class'] }));
  new MutationObserver(sync).observe($('charSheet'), { attributes:true, attributeFilter:['class'] });
  new MutationObserver(sync).observe($('sheet'), { attributes:true, attributeFilter:['class'] });
  document.querySelectorAll('.nav button').forEach(b => b.addEventListener('click', sync));
  back.onClick(() => { const open = SHEETS.find(id => $(id).classList.contains('open')); if (open) $(open).classList.remove('open'); else setRoom('talk'); sync(); });
  try {
    await pushLeftover();
    const r = await api('/api/me'); const j = await r.json(); quota = j.quota; renderQuota(); renderRemind(j.remind || []); serverVoice = j.voice !== false; syncBase = +j.now || Date.now(); synced = true; try { localStorage.setItem('qumri__base', String(syncBase)); } catch(e){} if (j.admin) initAdmin();
    const s = j.state || {};
    if (s.flu) flu = s.flu; if (Array.isArray(s.tests)) tests = s.tests; if (s.story) story = s.story; if (s.lesson) lesson = s.lesson; if (s.speak) spState = spNorm(s.speak); if (s.gram) gram = gramNorm(s.gram); if (s.mistakes) mistakes = s.mistakes; if (s.words){ words = s.words; capDue(); } if (s.days) days = s.days; if (s.chat) chat = s.chat; if (s.settings){ Object.assign(settings, s.settings); applyCalm(); paintTalkMode(); $('corrections').value = settings.corrections; $('ansLang').value = settings.lang || 'both'; $('about').value = settings.about || ''; $('gender').value = settings.gender || 'auto'; $('calm').checked = settings.calm === false; settings.char = Object.assign({ id:'nur', color:'', acc:'none', name:'' }, settings.char || {}); if (!P.pick(P.STYLES, settings.style)) settings.style = 'samimiy'; if (!P.pick(P.TOPICS, settings.topic)) settings.topic = 'free'; topic = settings.topic; paintChar(); CH.paint($('avatarSvg'), settings.char, true); }
    SYNC_KEYS.forEach(k => { if (s[k] != null) try { localStorage.setItem('qumri_'+k, JSON.stringify(s[k])); } catch(e){} });
    $('level').value = settings.level; $('goal').value = String(settings.goal); migrateRate(true); renderRate();
    renderGoal(); renderBadge(); renderTopics(); startTalk(false); setTimeout(testNudge, 1200);
    const start = new URLSearchParams(location.search).get('room') || (TG.initDataUnsafe && TG.initDataUnsafe.start_param);
    if (start === 'words' || start === 'drill' || start === 'fun'){ setRoom(start); sync(); }
    if (start === 'audio'){ setRoom('drill'); renderEpisodes($('drill')); sync(); }
    if (start === 'speak'){ setRoom('drill'); renderSpeak($('drill')); sync(); }
    if (start === 'video'){ setRoom('drill'); renderVideo($('drill')); sync(); }
    if (start === 'gram'){ setRoom('drill'); renderGrammar($('drill')); sync(); }
  } catch(e){ status('', errText(e)); }
  window.addEventListener('pagehide', () => { if (syncT){ clearTimeout(syncT); pushState(); } });
  document.addEventListener('visibilitychange', () => { if (document.hidden && syncT){ clearTimeout(syncT); pushState(); } });
}

/* ================= ask a question (Uzbek or English), answer in both ================= */
function openAsk(){ stopListen(); stopSpeaking(); $('askSheet').classList.add('open'); setTimeout(() => $('askInput').focus(), 250); }
async function askQ(text){
  text = (text || '').trim(); if (!text || busy) return;
  $('askSheet').classList.remove('open'); $('askInput').value = '';
  if (room !== 'talk') setRoom('talk');
  busy = true; stopSpeaking();
  const mine = addMsg('me', text); mine.prepend(el('div','qlabel','Savol'));
  setEmo('thinking'); status('thinking', cname() + " javob tayyorlayapti…"); activity();
  try {
    const r = parseJSON(await ai('ask', { q:text, level:settings.level }), null);
    if (!r || !(r.en || r.uz)) throw new Error('bad');
    const m = el('div','msg q'); const card = explainCard(r); m.append(card);
    const tips = tipsOf(r);
    if (tips.length){ const t = el('div','tip'); t.append(el('div','k','Savolingizdagi xato')); tips.forEach(x => { const row = el('div','trow'); if (x.said) row.append(el('div','said', x.said)); row.append(el('div','better', x.better)); if (x.uz) row.append(el('div','tuz', x.uz)); t.append(row); }); m.append(t); saveMistakes(tips); }
    const added = addWords(r.words, 'ask');
    if (added.length){ added.forEach(w => { const tg = el('div','wordtag'); tg.append(el('span',null,"+ So'z:"), el('b',null,w.w), el('span',null,w.uz)); m.append(tg); }); }
    if (r.say_it){
      const pr = el('div','sayit'); pr.append(el('div','k','Ovoz chiqarib ayting'), el('b', null, r.say_it));
      const res = el('div','res');
      pr.append(btn('btn primary','Aytib ko\'rish', async () => {
        if (micBlocked) return status('', 'Mikrofon kerak');
        await speakParts([{ text:r.say_it, rate:0.85 }]); const t = await listenOnce();
        const ok = similar(t, r.say_it) >= 0.75; res.textContent = ok ? "Zo'r, to'g'ri aytdingiz!" : 'Siz: “' + (t || '…') + '”. Yana urinib ko\'ring.'; res.className = 'res' + (ok ? ' ok' : ''); emote(ok ? 'proud' : 'gentle');
      }), res);
      m.append(pr);
    }
    feed.append(m); $('room-talk').classList.add('chatting'); scrollFeed();
    turns.push({ role:'user', content:text }, { role:'assistant', content: JSON.stringify({ emotion:'happy', reply:(r.en || '').slice(0, 600) }) }); saveChat();
    busy = false; emote('happy'); status('', 'Yana savol bering yoki gaplashishni davom eting');
    speakParts([{ text:r.en || '' }, { text:r.uz || '', uz:true, force:true }]);
  } catch(e){ busy = false; emote('sad'); status('', e.code ? errText(e) : "Javob chiqmadi. Qayta urinib ko'ring."); }
}
$('askBtn').onclick = openAsk;
$('closeAsk').onclick = () => $('askSheet').classList.remove('open');
$('askSend').onclick = () => askQ($('askInput').value);
$('askInput').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey){ e.preventDefault(); askQ($('askInput').value); } });
$('askMic').onclick = () => {
  if (micBlocked) return status('', 'Bu yerda mikrofon ishlamaydi, savolni yozing.');
  if (listening) return stopListen();
  $('askMic').classList.add('on');
  startListen({ lang:'auto', silent:true, onDone: t => { $('askMic').classList.remove('on'); $('askInput').value = t; askQ(t); }, onEmpty: () => { $('askMic').classList.remove('on'); status('', "Eshitmadim, yana bir bor ayting yoki yozing."); } });
};

/* ================= chat recap ================= */
async function recap(){
  if (busy) return;
  const n = turns.filter(t => t.role === 'user').length;
  if (n < 2){ status('', "Xulosa uchun avval biroz gaplashing (kamida 2 ta javob)."); emote('gentle'); return; }
  busy = true; stopListen(); stopSpeaking(); setEmo('thinking'); status('thinking', cname() + " suhbatni tahlil qilyapti…");
  try {
    const r = parseJSON(await ai('recap', { level:settings.level, turns:turns.slice(-30) }), null);
    if (!r) throw new Error('bad');
    const c = el('div','recap');
    const stars = Math.max(1, Math.min(5, Math.round(+r.stars || 3)));
    c.append(el('div','k', 'Suhbat xulosasi'), el('div','stars', '★'.repeat(stars) + '☆'.repeat(5 - stars)));
    if (r.summary_uz) c.append(el('p', null, r.summary_uz));
    const list = (title, items, fn) => { items = (Array.isArray(items) ? items : []).slice(0, 3).filter(Boolean); if (!items.length) return; c.append(el('div','rh', title)); const ul = el('ul'); items.forEach(x => ul.append(fn(x))); c.append(ul); };
    list("Zo'r chiqdi", r.good, x => el('li','good', String(x)));
    list("Shunday desangiz yanada yaxshi", r.fix, x => { const li = el('li'); if (x.said) li.append(el('s', null, x.said), document.createTextNode(' → ')); li.append(el('b', null, x.better || '')); if (x.uz) li.append(el('div','tuz', x.uz)); return li; });
    saveMistakes((Array.isArray(r.fix) ? r.fix : []).filter(x => x && x.better).map(x => ({ said:x.said, better:String(x.better), uz:x.uz })));
    const added = addWords(r.words, 'recap');
    list("Keyingi safar uchun so'zlar", r.words, x => { const li = el('li'); li.append(el('b', null, x.w || ''), document.createTextNode(' — ' + (x.uz || ''))); return li; });
    if (added.length) c.append(el('div','note', `${added.length} ta so'z "So'zlar" bo'limiga qo'shildi.`));
    if (r.next_uz) c.append(el('div','next', r.next_uz));
    const m = el('div','msg q'); m.append(c); feed.append(m); scrollFeed();
    busy = false; emote(stars >= 4 ? 'proud' : 'happy'); if (stars >= 4) feathers(c, 10);
    status('', 'Davom etamizmi? Tugmani bosing.');
    speakParts([{ text: r.summary_uz || '', uz:true }, { text: r.next_uz || '', uz:true }]);
  } catch(e){ busy = false; emote('sad'); status('', e.code ? errText(e) : "Xulosa chiqmadi. Qayta urinib ko'ring."); }
}
$('recapBtn').onclick = recap;
$('closeTopics').onclick = () => $('topicSheet').classList.remove('open');

/* ================= Mashq: daily lesson, quick translation, shadowing, listening ================= */
const PAT_ITEMS = (CORE.patterns || []).flatMap(g => g.list.filter(x => x.ex && x.trick).map(x => ({ en:x.ex, uz:x.trick })));
let bank = LS.get('drillBank', []);
const shuffle = a => a.map(x => [Math.random(), x]).sort((p, q) => p[0] - q[0]).map(x => x[1]);
/* sentences for translation: AI-made ones (with today's words) first, then the pattern bank; recently used ones wait */
function pickPairs(n){
  const recent = new Set(LS.get('drillRecent', []));
  const pool = bank.concat(PAT_ITEMS).filter(x => x && x.en && x.uz);
  const fresh = pool.filter(x => !recent.has(x.en)), use = (fresh.length >= n ? fresh : pool);
  const out = shuffle(use.slice(0, 60)).slice(0, n);
  LS.set('drillRecent', [...recent].concat(out.map(x => x.en)).slice(-150));
  return out;
}
let refillAt = 0;
async function refillBank(){
  if (Date.now() - refillAt < 10 * 60000) return; refillAt = Date.now();
  if (bank.filter(x => !LS.get('drillRecent', []).includes(x.en)).length >= 12) return;
  try {
    const r = parseJSON(await ai('sentences', { level:settings.level, about:settings.about || '', words:targetWords(8).map(w => w.w) }), null);
    const items = (r && Array.isArray(r.items) ? r.items : []).filter(x => x && x.en && x.uz && String(x.en).length < 140).map(x => ({ en:String(x.en).trim(), uz:String(x.uz).trim() }));
    if (items.length){ bank = items.concat(bank).slice(0, 200); LS.set('drillBank', bank); }
  } catch(e){ /* the pattern bank is enough */ }
}
/* shadowing sentences: examples of today's words first, then patterns */
function shadowItems(n){
  const ex = targetWords(8).filter(w => w.ex && w.ex.split(' ').length >= 3).map(w => ({ en:w.ex, uz:w.w + ' — ' + w.uz }));
  return ex.concat(shuffle(PAT_ITEMS.slice())).slice(0, n);
}
function markWords(box, res){
  const line = el('div', 'dmark');
  res.words.forEach(x => line.append(el('span', x.ok ? 'ok' : 'miss', x.w), document.createTextNode(' ')));
  box.append(line);
}
/* one spoken try: mic (or typing when there is no mic) -> callback with the text */
function sayBox(box, onText, label){
  const row = el('div', 'drow');
  const mic = btn('btn primary', '🎙 ' + (label || 'Ayting'), () => {
    if (listening){ stopListen(); return; }
    stopSpeaking(); mic.classList.add('on'); mic.textContent = '⏹ Tugatish';
    const ok = startListen({ lang:'en', silent:true, onDone: t => { mic.classList.remove('on'); mic.textContent = '🎙 Yana'; onText(t); }, onEmpty: () => { mic.classList.remove('on'); mic.textContent = '🎙 ' + (label || 'Ayting'); dnote(box, "Eshitmadim. Yana bosing yoki yozing."); } });
    if (!ok){ mic.classList.remove('on'); mic.textContent = '🎙 ' + (label || 'Ayting'); }
  });
  const inp = el('input', 'winput'); inp.placeholder = 'yoki yozing…'; inp.autocomplete = 'off'; inp.setAttribute('autocapitalize', 'off');
  inp.onkeydown = e => { if (e.key === 'Enter' && inp.value.trim()){ onText(inp.value.trim()); inp.value = ''; } };
  if (!micBlocked) row.append(mic);
  row.append(inp);
  box.append(row);
  return row;
}
function dnote(box, t){ let n = box.querySelector('.dnote'); if (!n){ n = el('div', 'dnote'); box.append(n); } n.textContent = t; }
function drillDone(box, title, ok, n, onDone, again){
  box.innerHTML = '';
  const c = el('div', 'dcard done');
  c.append(el('div', 'dbig', ok + '/' + n), el('div', null, title + (ok === n ? ' · ajoyib! 🔥' : ok >= n / 2 ? ' · yaxshi 👍' : " · ertaga yana mashq qilamiz 💪")));
  const row = el('div', 'drow');
  if (onDone) row.append(btn('btn primary', 'Davom etish →', onDone));
  else { if (again) row.append(btn('btn primary', 'Yana', again)); row.append(btn('btn', 'Orqaga', renderDrill)); }
  c.append(row); box.append(c);
  if (ok === n) feathers(c, 10);
}
/* ---- quick translation: Uzbek sentence, say it in English within 5 seconds ---- */
function runTranslate(box, n, onDone, given, onItem){
  const items = given || pickPairs(n); let i = 0, ok = 0;
  refillBank();
  const step = () => {
    if (i >= items.length) return drillDone(box, 'Tez tarjima', ok, items.length, onDone, () => runTranslate(box, n));
    const it = items[i]; box.innerHTML = '';
    const c = el('div', 'dcard');
    c.append(el('div', 'dstep', `⚡ Tez tarjima · ${i + 1}/${items.length}`), el('div', 'duz', it.uz));
    const bar = el('div', 'dtimer'); bar.append(el('i')); c.append(bar);
    let answered = false;
    const check = t => {
      if (answered) return; answered = true;
      const r = P.compareSpoken(it.en, t); const good = r.score >= 75; if (good) ok++;
      if (onItem) onItem(it, good, r.score);
      c.querySelectorAll('.drow').forEach(x => x.remove());
      c.append(el('div', 'dsaid', '🗣 ' + t), el('div', good ? 'dres good' : 'dres bad', (good ? "✅ To'g'ri! " : '🔁 ') + r.score + '%'));
      markWords(c, r); c.append(rdEl(it.en, 'rd rdex'));
      speakParts([{ text: it.en, rate: 0.95 }]);
      const row = el('div', 'drow'); row.append(btn('btn', '🔊', () => speakParts([{ text: it.en }])), btn('btn primary', i + 1 < items.length ? 'Keyingisi →' : 'Natija', () => { i++; step(); })); c.append(row);
    };
    sayBox(c, check, 'Inglizcha ayting');
    const giveUp = btn('tool', "Bilmayman, ko'rsat", () => check(''));
    c.append(giveUp);
    box.append(c);
    requestAnimationFrame(() => bar.classList.add('run'));
  };
  step();
}
/* ---- shadowing: listen to a sentence, repeat it right away ---- */
function runShadow(box, items, onDone){
  let i = 0, ok = 0;
  const step = () => {
    if (i >= items.length) return drillDone(box, 'Soya mashqi', ok, items.length, onDone, () => runShadow(box, shadowItems(items.length)));
    const it = items[i]; box.innerHTML = '';
    const c = el('div', 'dcard');
    let hide = LS.get('shadowHide', false);
    const txt = el('div', 'den' + (hide ? ' blur' : ''), it.en);
    c.append(el('div', 'dstep', `🦜 Soya mashqi · ${i + 1}/${items.length} · eshiting va xuddi shunday takrorlang`), txt, rdEl(it.en, 'rd rdex' + (hide ? ' blur' : '')), el('div', 'tquz', it.uz || ''));
    const play = r => speakParts([{ text: it.en, rate: r }]);
    const tools = el('div', 'drow');
    tools.append(btn('btn', '🔊 Eshitish', () => play(0.95)), btn('btn', '🐢 Sekin', () => play(0.7)), btn('tool', hide ? "Matnni ko'rsat" : 'Matnsiz (qiyinroq)', e => { hide = !hide; LS.set('shadowHide', hide); txt.classList.toggle('blur', hide); const rx = c.querySelector('.rdex'); if (rx) rx.classList.toggle('blur', hide); e.target.textContent = hide ? "Matnni ko'rsat" : 'Matnsiz (qiyinroq)'; }));
    c.append(tools);
    let tries = 0;
    sayBox(c, t => {
      tries++; const r = P.compareSpoken(it.en, t);
      c.querySelectorAll('.dmark,.dres,.dsaid,.dnext').forEach(x => x.remove());
      c.append(el('div', 'dsaid', '🗣 ' + t), el('div', r.score >= 85 ? 'dres good' : 'dres bad', (r.score >= 85 ? '✅ Zo\'r! ' : 'Yana bir marta: ') + r.score + '%'));
      markWords(c, r); txt.classList.remove('blur');
      if (r.score >= 85 || tries >= 3){ if (r.score >= 85) ok++; const nx = btn('btn primary dnext', i + 1 < items.length ? 'Keyingisi →' : 'Natija', () => { i++; step(); }); c.append(nx); }
      else play(0.8);
    }, 'Takrorlash');
    c.append(btn('tool', "⏭ O'tkazib yuborish", () => { stopListen(); stopSpeaking(); i++; step(); }));
    box.append(c); play(0.95);
    prefetchVoice([items[i + 1] && items[i + 1].en], 0.95);
  };
  step();
}
/* ---- word step of the lesson: quick 4-option check of due words ---- */
function runWordCheck(box, n, onDone){
  const list = shuffle(due().filter(w => w.uz && w.src !== 'pattern')).slice(0, n);
  if (!list.length) return onDone && onDone();
  let i = 0, ok = 0;
  const poolW = words.concat(CORE.list).filter(x => x && x.uz && !isPhr(x)), poolP = words.filter(x => x && x.uz && isPhr(x)).concat(phraseBank());
  const step = () => {
    if (i >= list.length) return drillDone(box, "So'z takrorlash", ok, list.length, onDone);
    const w = list[i]; box.innerHTML = '';
    const c = el('div', 'dcard quiz');
    c.append(el('div', 'dstep', `📚 So'zlar · ${i + 1}/${list.length}`), el('div', 'qword', w.w), rdEl(w.w));
    setTimeout(() => speakParts([{ text: w.w, rate: 0.85 }]), 200);
    const pool = isPhr(w) ? poolP : poolW;
    const opts = new Set([w.uz]); for (let k = 0; k < 40 && opts.size < 4 && pool.length; k++) opts.add(pool[Math.floor(Math.random() * pool.length)].uz);
    let done = false;
    shuffle([...opts]).forEach(u => { const b = btn('opt', u, () => {
      if (done) return; done = true; const good = u === w.uz; if (good) ok++;
      b.classList.add(good ? 'right' : 'wrong'); if (!good) c.querySelectorAll('.opt').forEach(x => { if (x.textContent === w.uz) x.classList.add('right'); });
      grade(w, good); speakParts([{ text: w.w + (w.ex ? '. ' + w.ex : ''), rate: 0.9 }]);
      setTimeout(() => { i++; step(); }, good ? 900 : 1700);
    }); c.append(b); });
    box.append(c);
  };
  step();
}
/* ---- listening: a one-minute story (the same one the bot sends in the morning) ---- */
let story = LS.get('story', null);
async function getStory(fresh){
  if (!fresh && story && story.day === today() && story.en) return story;
  const r = parseJSON(await ai('story', { level:settings.level, about:settings.about || '', words:targetWords(5).map(w => w.w), seed: Math.floor(Math.random() * 100) }), null);
  if (!r || !r.en) throw new Error('bad');
  story = { day:today(), title:String(r.title || 'Story').slice(0, 80), en:String(r.en).slice(0, 1500), uz:String(r.uz || '').slice(0, 2000), questions:(Array.isArray(r.questions) ? r.questions : []).slice(0, 3).filter(q => q && q.q).map(q => ({ q:String(q.q).slice(0, 200), uz:String(q.uz || '').slice(0, 200) })), words:(Array.isArray(r.words) ? r.words : []).slice(0, 3) };
  LS.set('story', story); return story;
}
async function runListen(box, onDone, fresh){
  box.innerHTML = ''; const c = el('div', 'dcard'); c.append(el('div', 'dstep', '🎧 Hikoya tayyorlanmoqda…')); box.append(c);
  let s;
  try { s = await getStory(fresh); } catch(e){ c.innerHTML = ''; c.append(el('div', 'dres bad', e.code ? errText(e) : "Hikoya chiqmadi. Qayta urinib ko'ring."), btn('btn primary', 'Qayta', () => runListen(box, onDone, fresh))); return; }
  c.innerHTML = '';
  c.append(el('div', 'dstep', '🎧 Tinglash · avval matnsiz tinglang'), el('div', 'dtitle', s.title));
  const play = r => speakParts([{ text: s.en, rate: r }]);
  const tools = el('div', 'drow'); tools.append(btn('btn primary', '▶ Tinglash', () => play(0.95)), btn('btn', '🐢 Sekin', () => play(0.75)), btn('btn', '⏹', stopSpeaking));
  const txt = el('div', 'dstory'); txt.hidden = true; txt.append(el('p', null, s.en), el('p', 'tquz', s.uz));
  const show = btn('tool', "Matnni ko'rsatish", () => { txt.hidden = !txt.hidden; show.textContent = txt.hidden ? "Matnni ko'rsatish" : 'Matnni yashirish'; });
  c.append(tools, show, txt);
  if (s.questions.length){
    c.append(el('div', 'rh', 'Savollar (ovoz bilan javob bering)'));
    const ul = el('ol', 'dqs'); s.questions.forEach(q => { const li = el('li'); li.append(el('b', null, q.q), el('div', 'tquz', q.uz)); ul.append(li); }); c.append(ul);
    c.append(btn('btn primary', "🗣 Suhbatda javob berish", () => {
      const q1 = s.questions[0];
      turns.push({ role:'assistant', content: JSON.stringify({ emotion:'happy', reply: q1.q, story: s.en.slice(0, 1100), note: 'Ask the other story questions one by one after this: ' + s.questions.slice(1).map(x => x.q).join(' | ') }) }); saveChat();
      setRoom('talk'); qMsg({ emotion:'happy', reply:q1.q, reply_uz:q1.uz, praise_uz:'🎧 «' + s.title + '» hikoyasi bo\'yicha savol' }); speakTurn({ reply:q1.q }, true);
      lessonMark('listen');
    }));
  }
  const added = addWords(s.words, 'story'); if (added.length) c.append(el('div', 'note', `${added.length} ta yangi so'z daftaringizga qo'shildi.`));
  if (onDone) c.append(btn('btn', 'Davom etish →', onDone));
  play(0.95);
}
/* ---- audio lesson: a 2-3 minute dialogue or story made from the words you have studied ---- */
let episodes = LS.get('episodes', []);
/* studied words: the ones reviewed lately first, then today's targets, then the rest being learned */
function studiedWords(n){
  const week = Date.now() - 7 * 864e5, ok = w => w && w.w && w.src !== 'pattern' && w.w.length <= 30;
  const recent = words.filter(w => ok(w) && (w.box||0) >= 1 && (w.t||0) > week).sort((a,b) => (b.t||0) - (a.t||0));
  const out = [], seen = new Set();
  recent.concat(targetWords(8), words.filter(w => ok(w) && (w.box||0) >= 1 && (w.box||0) <= 4)).forEach(w => { const k = w.w.toLowerCase(); if (!seen.has(k) && out.length < n){ seen.add(k); out.push(w); } });
  return out;
}
async function makeEpisode(kind){
  const ws = studiedWords(12);
  const r = parseJSON(await ai('episode', { level:settings.level, about:settings.about || '', words:ws.map(w => w.w), kind, seed: Math.floor(Math.random() * 1000) }), null);
  const lines = (r && Array.isArray(r.lines) ? r.lines : []).filter(l => l && l.en).slice(0, 40).map(l => ({ s:String(l.s || 'N').slice(0, 1).toUpperCase(), en:String(l.en).slice(0, 400), uz:String(l.uz || '').slice(0, 500) }));
  if (lines.length < 6) throw new Error('bad');
  const names = (r.names && typeof r.names === 'object') ? r.names : {};
  const ep = { id: Date.now().toString(36), day: today(), kind: kind === 'story' ? 'story' : 'dialog', title: String(r.title || 'Audio dars').slice(0, 80),
    names: { A: String(names.A || 'Anna').slice(0, 20), B: String(names.B || 'Tom').slice(0, 20), N: 'Narrator' }, male: names.male === 'A' ? 'A' : 'B',
    lines, words: ws.map(w => ({ w: w.w, uz: w.uz })), questions: (Array.isArray(r.questions) ? r.questions : []).slice(0, 3).filter(x => x && x.q).map(x => ({ q:String(x.q).slice(0, 200), uz:String(x.uz || '').slice(0, 200), a:String(x.a || '').slice(0, 200) })), plays: 0 };
  episodes = [ep].concat(episodes).slice(0, 15); LS.set('episodes', episodes);
  return ep;
}
/* the studied words inside a line become tappable (meaning + pronunciation) */
function lineHtml(text, ep){
  const span = el('span'); let rest = text;
  const list = ep.words.map(x => x.w).filter(Boolean).sort((a,b) => b.length - a.length);
  if (!list.length){ span.textContent = text; return span; }
  const re = new RegExp('\\b(' + list.map(escRe).join('|') + ")(s|es|ed|d|ing)?\\b", 'gi');
  let last = 0, m;
  while ((m = re.exec(rest))){
    span.append(document.createTextNode(rest.slice(last, m.index)));
    const w1 = m[1], base = ep.words.find(x => x.w.toLowerCase() === w1.toLowerCase());
    const b = el('b', 'kw', m[0]); b.title = base ? base.uz : '';
    b.onclick = e => { e.stopPropagation(); dnote(b.closest('.dcard'), w1 + ' — ' + (base ? base.uz : '')); speakParts([{ text: w1, rate: 0.85 }]); };
    span.append(b); last = m.index + m[0].length;
  }
  span.append(document.createTextNode(rest.slice(last)));
  return span;
}
let epRate = LS.get('epRate', 0.9);
/* "🔤 O'qilishi" shows the Uzbek-letter reading under every line (remembered) */
function rdBtn(getList){
  let on = LS.get('showRd', false);
  const b = btn('btn' + (on ? ' on2' : ''), "🔤 O'qilishi", () => { on = !on; LS.set('showRd', on); b.classList.toggle('on2', on); getList().classList.toggle('showrd', on); });
  setTimeout(() => { const l = getList(); if (l) l.classList.toggle('showrd', on); }, 0);
  return b;
}
function runEpisode(box, ep, back){
  box.innerHTML = '';
  const c = el('div', 'dcard ep'), tale = ep.kind === 'tale';
  const narr = wantMale() ? 'male' : 'female';
  const gOf = s => (ep.g && ep.g[s]) || (s === 'N' || ep.kind === 'story' ? narr : s === ep.male ? 'male' : 'female');
  c.append(el('div', 'dstep', (tale ? '📖 Ertak' + (ep.lv ? ' · ' + ep.lv : '') : ep.kind === 'story' ? '📖 Hikoya' : '💬 Dialog') + ` · ${ep.lines.length} gap · ~${Math.max(1, Math.round(ep.lines.reduce((a, l) => a + l.en.split(' ').length, 0) / 120))} daqiqa`), el('div', 'dtitle', (ep.ic ? ep.ic + ' ' : '') + ep.title));
  if (ep.focus) c.append(el('div', 'focus', '📚 Dars: ' + ep.focus));
  if (ep.words.length) { const kw = el('div', 'epwords'); kw.append(el('span', 'tl', tale ? "Yangi so'zlar:" : "O'rgangan so'zlaringiz:")); ep.words.forEach(x => { const t = btn('tw', x.w, () => { dnote(c, x.w + ' — ' + (x.uz || '')); speakParts([{ text: x.w, rate: 0.85 }]); }); kw.append(t); });
    if (tale) kw.append(btn('tool', "➕ Lug'atga", () => { const a = addWords(ep.words, 'tale', 10); dnote(c, a.length ? `${a.length} ta so'z lug'atingizga qo'shildi.` : "Bu so'zlar lug'atingizda bor."); }));
    c.append(kw); }
  const ctl = el('div', 'drow epctl');
  let playing = false, run = 0, from = 0, repeatMode = LS.get('epRepeat', false), showUz = false;
  const playBtn = btn('btn primary', '▶ Tinglash', () => playing ? stop() : play(from));
  const speedBtn = btn('btn', '🐢 ' + epRate + 'x', () => { epRate = epRate >= 1 ? 0.75 : epRate >= 0.9 ? 1 : 0.9; LS.set('epRate', epRate); speedBtn.textContent = '🐢 ' + epRate + 'x'; });
  const repBtn = btn('btn' + (repeatMode ? ' on2' : ''), '🔁 Takrorlab', () => { repeatMode = !repeatMode; LS.set('epRepeat', repeatMode); repBtn.classList.toggle('on2', repeatMode); dnote(c, repeatMode ? "Har gapdan keyin pauza bo'ladi: ovoz chiqarib takrorlang (soya mashqi)." : 'Uzluksiz tinglash.'); });
  const uzBtn = btn('btn', '🇺🇿 Tarjima', () => { showUz = !showUz; list.classList.toggle('showuz', showUz); });
  ctl.append(playBtn, speedBtn, repBtn, uzBtn, rdBtn(() => list), volBtn()); c.append(ctl);
  const list = el('div', 'eplines');
  const rows = ep.lines.map((l, i) => {
    const r = el('div', 'epl ' + (ep.kind === 'story' || l.s === 'N' ? 'n' : l.s === 'A' ? 'a' : 'b'));
    if (ep.kind !== 'story' && l.s !== 'N') r.append(el('div', 'who', ep.names[l.s] || l.s));
    const t = el('div', 'en'); t.append(lineHtml(l.en, ep)); r.append(t, rdEl(l.en, 'rdl'), el('div', 'uz', l.uz));
    r.onclick = () => { stop(); from = i; play(i, true); };
    list.append(r); return r;
  });
  c.append(list);
  const mark = i => { rows.forEach((r, k) => r.classList.toggle('cur', k === i)); if (rows[i]) rows[i].scrollIntoView({ block: 'nearest', behavior: 'smooth' }); };
  function stop(){ playing = false; run++; stopSpeaking(); playBtn.textContent = '▶ Davom ettirish'; }
  async function play(i, one){
    const my = ++run; playing = true; playBtn.textContent = '⏸ To\'xtatish';
    for (let k = i; k < ep.lines.length; k++){
      if (run !== my) return;
      from = k; mark(k);
      await speakParts([{ text: ep.lines[k].en, rate: epRate, g: gOf(ep.lines[k].s) }]);
      if (run !== my) return;
      await sleep(repeatMode ? Math.min(6000, 1200 + ep.lines[k].en.split(' ').length * 450) : 250);
      if (run !== my) return;
      if (one && !repeatMode) { playing = false; playBtn.textContent = '▶ Davom ettirish'; from = k + 1; return; }
    }
    playing = false; from = 0; mark(-1); playBtn.textContent = '▶ Yana tinglash';
    ep.plays = (ep.plays || 0) + 1; if (ep.save) ep.save(); else LS.set('episodes', episodes);
    showQs();
  }
  const qs = el('div', 'epqs'); c.append(qs);
  function showQs(){
    if (!ep.questions.length || qs.childElementCount) return;
    qs.append(el('div', 'rh', '❓ Tushundingizmi? (ovoz bilan javob bering)'));
    ep.questions.forEach(x => {
      const d = el('div', 'epq'); d.append(el('b', null, x.q), el('div', 'tquz', x.uz));
      const a = el('div', 'epa', '💡 ' + x.a); a.hidden = true;
      d.append(btn('tool', 'Javob namunasi', () => { a.hidden = !a.hidden; if (!a.hidden) speakParts([{ text: x.a }]); }), a); qs.append(d);
    });
    qs.append(btn('btn primary', '🗣 Suhbatda javob berish', () => {
      stop(); const q1 = ep.questions[0];
      turns.push({ role:'assistant', content: JSON.stringify({ emotion:'happy', reply:q1.q, story: ep.lines.map(l => (ep.names[l.s] || '') + ': ' + l.en).join(' ').slice(0, 1100), note:'Then ask: ' + ep.questions.slice(1).map(x => x.q).join(' | ') }) }); saveChat();
      setRoom('talk'); qMsg({ emotion:'happy', reply:q1.q, reply_uz:q1.uz, praise_uz:'🎧 «' + ep.title + '» bo\'yicha savol' }); speakTurn({ reply:q1.q }, true);
    }));
  }
  if (ep.plays) showQs();
  const foot = el('div', 'drow'); foot.append(btn('btn', '← Orqaga', () => { stop(); back ? back() : renderEpisodes(box); })); c.append(foot);
  box.append(c);
}
async function newEpisode(box, kind){
  box.innerHTML = ''; const c = el('div', 'dcard');
  c.append(el('div', 'dstep', '🎙 Audio dars tayyorlanmoqda… (20-40 soniya)'), el('p', 'note', "O'rgangan so'zlaringiz: " + (studiedWords(12).map(w => w.w).join(', ') || "hali yo'q, oddiy foydali so'zlar ishlatiladi")));
  box.append(c);
  try { const ep = await makeEpisode(kind); runEpisode(box, ep); }
  catch(e){ c.append(el('div', 'dres bad', e.code ? errText(e) : "Tayyorlab bo'lmadi. Qayta urinib ko'ring."), btn('btn primary', 'Qayta', () => newEpisode(box, kind)), btn('btn', 'Orqaga', () => renderEpisodes(box))); }
}
function renderEpisodes(box){
  box.innerHTML = '';
  const c = el('div', 'dcard');
  c.append(el('div', 'dtitle', '🎙 Audio dars · 2-3 daqiqa'), el('p', 'note', "Siz o'rgangan so'zlardan dialog yoki hikoya tuziladi. Avval matnsiz tinglang, keyin \"Tarjima\" bilan tekshiring, so'ng \"Takrorlab\" rejimida har gapni ovoz chiqarib qaytaring. Bir darsni 2-3 kun qayta tinglash eng tez natija beradi."));
  const row = el('div', 'drow'); row.append(btn('btn primary', '💬 Yangi dialog', () => newEpisode(box, 'dialog')), btn('btn primary', '📖 Yangi hikoya', () => newEpisode(box, 'story'))); c.append(row);
  box.append(c);
  if (episodes.length){
    box.append(el('div', 'rh', 'Avvalgi darslar (qayta tinglang)'));
    episodes.forEach(ep => { const b = btn('dpick', '', () => runEpisode(box, ep)); b.append(el('span', 'dic', ep.kind === 'story' ? '📖' : '💬'), el('b', null, ep.title), el('small', null, `${ep.day} · ${ep.plays || 0} marta tinglangan · ${ep.words.slice(0, 5).map(x => x.w).join(', ')}`)); box.append(b); });
  }
  box.append(btn('btn', '← Mashqlarga', renderDrill));
}
/* ================= Ertak · Qo'shiq: tales and songs by level ================= */
let funDone = LS.get('funDone', {}), funMine = LS.get('funMine', []), funTab = LS.get('funTab2', 'pop'), funLv = null;
const funLevel = () => funLv || vlevel();
const funMark = id => { funDone[id] = (funDone[id] || 0) + 1; LS.set('funDone', funDone); };
function openExt(url){ try { if (TG && TG.openLink) return TG.openLink(url); } catch(e){} window.open(url, '_blank', 'noopener'); }
const ytLink = q => 'https://www.youtube.com/results?search_query=' + encodeURIComponent(q);
/* ---- real recordings: a YouTube player inside the app with listening tools ---- */
let ytApi = null, ytPlayer = null, ytTimer = null;
function loadYT(){
  if (ytApi) return ytApi;
  ytApi = new Promise((res, rej) => {
    if (window.YT && window.YT.Player) return res(window.YT);
    const prev = window.onYouTubeIframeAPIReady; window.onYouTubeIframeAPIReady = () => { if (prev) prev(); res(window.YT); };
    const sc = document.createElement('script'); sc.src = 'https://www.youtube.com/iframe_api'; sc.onerror = () => { ytApi = null; rej(new Error('yt')); }; document.head.append(sc);
    setTimeout(() => { if (!(window.YT && window.YT.Player)){ ytApi = null; rej(new Error('yt')); } }, 15000);
  });
  return ytApi;
}
function stopYT(){ if (ytBig) ytFull(ytBig, false); clearInterval(ytTimer); ytTimer = null; try { if (ytPlayer) ytPlayer.destroy(); } catch(e){} ytPlayer = null; }
/* big screen for the video: real fullscreen where the webview allows it, otherwise the box covers the
   whole screen (turned sideways when the phone is upright), so it works inside Telegram on Android too */
var ytBig = null, ytTgFs = false;
function ytFit(){
  if (!ytBig) return; const f = ytBig, W = window.innerWidth, H = window.innerHeight, rot = H > W;
  f.classList.toggle('rot', rot);
  if (rot){ f.style.width = H + 'px'; f.style.height = W + 'px'; } else { f.style.width = W + 'px'; f.style.height = H + 'px'; }
}
function ytFull(frame, on){
  if (on){
    ytBig = frame; frame.classList.add('ytfull'); document.body.classList.add('noscroll'); ytFit();
    try { if (TG && TG.requestFullscreen && TG.isVersionAtLeast && TG.isVersionAtLeast('8.0') && !TG.isFullscreen){ TG.requestFullscreen(); ytTgFs = true; } } catch(e){}
    try { const r = frame.requestFullscreen || frame.webkitRequestFullscreen; if (r && (document.fullscreenEnabled || document.webkitFullscreenEnabled)){
      const pr = r.call(frame); if (pr && pr.then) pr.then(() => { try { screen.orientation.lock('landscape').catch(() => {}); } catch(e){} }).catch(() => {}); } } catch(e){}
  } else {
    if (ytBig){ ytBig.classList.remove('ytfull', 'rot'); ytBig.style.width = ytBig.style.height = ''; }
    ytBig = null; document.body.classList.remove('noscroll');
    try { if (document.fullscreenElement || document.webkitFullscreenElement) (document.exitFullscreen || document.webkitExitFullscreen).call(document); } catch(e){}
    try { screen.orientation.unlock(); } catch(e){}
    try { if (ytTgFs && TG && TG.exitFullscreen) TG.exitFullscreen(); } catch(e){} ytTgFs = false;
  }
}
window.addEventListener('resize', () => setTimeout(ytFit, 60));
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && ytBig && ytBig.dataset.fs === '1'){ ytBig.dataset.fs = ''; ytFull(ytBig, false); } else if (document.fullscreenElement && ytBig) ytBig.dataset.fs = '1'; });
function realSong(c, q, onWatched){
  const box = el('div', 'ytwrap'); box.append(el('div', 'dstep', '🎬 Haqiqiy ijro'));
  const open = btn('btn', "▶ YouTube'da ochish", () => openExt(ytLink(q)));
  if (!SERVER){ box.append(el('p', 'note', "Video Telegram ichidagi ilovada shu yerning o'zida ochiladi. Bu ko'rinishda YouTube'da oching."), open); c.append(box); return; }
  const frame = el('div', 'ytbox'), slot = el('div'); slot.id = 'yt' + Date.now(); frame.append(slot);
  const shut = btn('ytx', '✕', e => { e.stopPropagation(); ytFull(frame, false); }); shut.title = 'Kichraytirish'; frame.append(shut);
  const big = btn('btn', '⛶ Katta ekran', () => ytFull(frame, !frame.classList.contains('ytfull')));
  const cover = el('div', 'ytcover'); cover.append(el('b', null, '👂'), el('span', null, "Faqat quloq bilan: ekranga qaramay tinglang")); cover.hidden = true; frame.append(cover);
  const st = el('div', 'note', 'Video qidirilmoqda…');
  let ids = [], idx = 0, rate = 1, phrase = false, segA = 0, segEnd = 0, watched = 0, told = false, lastT = 0;
  const P2 = () => ytPlayer && ytPlayer.getCurrentTime ? ytPlayer : null;
  const back = btn('btn', '⏪ 5 s', () => { const p = P2(); if (p) p.seekTo(Math.max(0, p.getCurrentTime() - 5), true); });
  const again = btn('btn', '🔁 Yana', () => { const p = P2(); if (!p) return; const t = phrase ? segA : Math.max(0, p.getCurrentTime() - 8); p.seekTo(t, true); segA = t; segEnd = t + 8; p.playVideo(); });
  const sp = btn('btn', '🐢 1x', () => { rate = rate === 1 ? 0.75 : rate === 0.75 ? 0.5 : 1; sp.textContent = '🐢 ' + rate + 'x'; const p = P2(); if (p) p.setPlaybackRate(rate); });
  const eyes = btn('btn', "👂 Ko'rmasdan", () => { cover.hidden = !cover.hidden; eyes.classList.toggle('on2', !cover.hidden); });
  const ph = btn('btn', "✂️ Bo'lib-bo'lib", () => { phrase = !phrase; ph.classList.toggle('on2', phrase); const p = P2(); if (p){ segA = p.getCurrentTime(); segEnd = segA + 8; }
    st.textContent = phrase ? "Har 8 soniyada to'xtaydi: eshitganingizni ovoz chiqarib takrorlang, tushunmasangiz 🔁 Yana bosing, keyin ▶." : ''; });
  const pl = btn('btn primary', '▶ / ⏸', () => { const p = P2(); if (!p) return; if (p.getPlayerState() === 1) p.pauseVideo(); else { if (phrase){ segA = p.getCurrentTime(); segEnd = segA + 8; } p.playVideo(); } });
  const row = el('div', 'drow'); row.append(pl, big, back, again, sp, eyes, ph);
  const tips = el('ol', 'popsteps');
  ["👂 Ko'rmasdan rejimida bir marta tinglang: nechta so'z tanidingiz?", "Endi so'zlari ekranda chiqadigan video bilan kuzating.", "✂️ Bo'lib-bo'lib rejimida har qatorni qaytaring, qiyin joyda 🐢 0.75x.", "Oxirida yana ko'rmasdan tinglang: farqni sezasiz."].forEach(t => tips.append(el('li', null, t)));
  box.append(frame, st, row, tips, open); c.append(box);
  const tryNext = () => { idx++; if (idx < ids.length && ytPlayer){ ytPlayer.loadVideoById(ids[idx]); st.textContent = 'Boshqa video ochilmoqda…'; } else { st.textContent = "Bu qo'shiqni ilova ichida ochib bo'lmadi. YouTube'da oching."; frame.hidden = true; row.hidden = true; } };
  api('/api/yt?' + new URLSearchParams({ q })).then(r => r.json()).then(j => { ids = j.ids || []; if (!ids.length) throw new Error('none'); return loadYT(); }).then(YT => {
    stopYT();
    ytPlayer = new YT.Player(slot.id, { videoId: ids[0], width: '100%', height: '100%', host: 'https://www.youtube-nocookie.com',
      playerVars: { playsinline: 1, fs: 1, rel: 0, modestbranding: 1, cc_load_policy: 1, cc_lang_pref: 'en', hl: 'en', origin: location.origin },
      events: {
        onReady: e => { try { const f = e.target.getIframe(); f.setAttribute('allowfullscreen', ''); if (!/fullscreen/.test(f.allow || '')) f.allow = (f.allow ? f.allow + '; ' : '') + 'fullscreen'; } catch(x){} try { e.target.setVolume(Math.round(vol() * 100)); } catch(x){} st.textContent = "Tayyor: ▶ ni bosing. Avval 👂 Ko'rmasdan tinglab ko'ring."; },
        onError: tryNext
      } });
    ytTimer = setInterval(() => {
      const p = P2(); if (!p || !p.getPlayerState || p.getPlayerState() !== 1) return;
      const t = p.getCurrentTime(); if (t > lastT && t - lastT < 2) watched += t - lastT; lastT = t;
      if (!told && watched > 60){ told = true; if (onWatched) onWatched(); }
      if (phrase && t >= segEnd){ p.pauseVideo(); segA = t; segEnd = t + 8; st.textContent = "⏸ Takrorlang. 🔁 Yana yoki ▶ davom."; }
    }, 250);
  }).catch(() => { st.textContent = "Videoni ilova ichida ochib bo'lmadi. YouTube'da oching."; frame.hidden = true; row.hidden = true; });
}
/* a tale from the library (or one the AI wrote) in the audio-lesson player format */
function taleEp(t){
  return { id: t.id, kind: 'tale', lv: t.lv, ic: t.ic, title: t.t, focus: t.focus, names: Object.assign({ N: 'Narrator' }, t.names || {}), g: t.g || {},
    lines: t.lines.map(([s, en, uz]) => ({ s, en, uz })), words: (t.words || []).map(([w, uz]) => ({ w, uz })),
    questions: (t.qs || []).map(([q, uz, a]) => ({ q, uz, a })), plays: funDone[t.id] || 0, save(){ funMark(t.id); } };
}

/* ---- a tiny synthesizer: melodies for sing-along and a drum beat for chants (volume follows the volume setting) ---- */
let synthOut = null, tuneNodes = [], beatT = null, noiseBuf = null;
function synthBus(){
  actx = actx || new (window.AudioContext || window.webkitAudioContext)(); if (actx.state === 'suspended') actx.resume();
  if (!synthOut){ synthOut = actx.createGain(); synthOut.connect(actx.destination); }
  synthOut.gain.value = vol() * 0.55; return synthOut;
}
function stopTune(){ tuneNodes.forEach(n => { try { n.stop(); } catch(e){} }); tuneNodes = []; }
function stopBeat(){ clearInterval(beatT); beatT = null; }
function stopFunAudio(){ stopTune(); stopBeat(); stopYT(); }
/* plays one line of notes, resolves when it ends; returns its length in seconds too */
function playTune(notes, bpm){
  const out = synthBus(), ns = FUN.parseNotes(notes), spb = 60 / bpm; let t = actx.currentTime + 0.06;
  ns.forEach(n => {
    const d = n.d * spb;
    if (n.f){
      const o = actx.createOscillator(), o2 = actx.createOscillator(), g = actx.createGain(), g2 = actx.createGain();
      o.type = 'triangle'; o.frequency.value = n.f; o2.type = 'sine'; o2.frequency.value = n.f * 2; g2.gain.value = 0.18;
      g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.55, t + 0.02); g.gain.exponentialRampToValueAtTime(0.28, t + Math.max(0.05, d * 0.5)); g.gain.linearRampToValueAtTime(0.0001, t + d * 0.95);
      o.connect(g); o2.connect(g2); g2.connect(g); g.connect(out); o.start(t); o2.start(t); o.stop(t + d); o2.stop(t + d); tuneNodes.push(o, o2);
    }
    t += d;
  });
  const len = t - actx.currentTime;
  return { len, done: sleep(len * 1000) };
}
function noise(){ if (!noiseBuf){ noiseBuf = actx.createBuffer(1, actx.sampleRate * 0.3, actx.sampleRate); const d = noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; } const s = actx.createBufferSource(); s.buffer = noiseBuf; return s; }
function drum(kind, t, out){
  if (kind === 'kick'){ const o = actx.createOscillator(), g = actx.createGain(); o.frequency.setValueAtTime(130, t); o.frequency.exponentialRampToValueAtTime(42, t + 0.14); g.gain.setValueAtTime(0.9, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.22); o.connect(g); g.connect(out); o.start(t); o.stop(t + 0.25); return; }
  const s = noise(), f = actx.createBiquadFilter(), g = actx.createGain(), hat = kind === 'hat';
  f.type = hat ? 'highpass' : 'bandpass'; f.frequency.value = hat ? 7000 : 1800;
  g.gain.setValueAtTime(hat ? 0.12 : 0.38, t); g.gain.exponentialRampToValueAtTime(0.001, t + (hat ? 0.04 : 0.13));
  s.connect(f); f.connect(g); g.connect(out); s.start(t); s.stop(t + 0.15);
}
function startBeat(bpm){
  stopBeat(); const out = synthBus(), step8 = 60 / bpm / 2; let next = actx.currentTime + 0.08, k = 0;
  beatT = setInterval(() => {
    while (next < actx.currentTime + 0.25){
      drum('hat', next, out); if (k === 0 || k === 4 || k === 5) drum('kick', next, out); if (k === 2 || k === 6) drum('snare', next, out);
      next += step8; k = (k + 1) % 8;
    }
  }, 60);
}

/* ---- the room ---- */
function renderFun(){
  if (room !== 'fun') return;
  const box = $('fun'); box.innerHTML = ''; stopFunAudio(); stopSpeaking();
  const lv = funLevel(), done = id => (funDone[id] || 0) > 0;
  const nDone = FUN.TALES.concat(FUN.SONGS).filter(x => done(x.id)).length;
  $('fSub').textContent = nDone ? `${nDone} ta ertak va qo'shiq tinglangan` : "Darajangizga mos ertak va qo'shiqlar";
  const tabs = el('div', 'vtabs');
  VLEVELS.forEach(l => { const all = FUN.TALES.concat(FUN.SONGS).filter(x => x.lv === l), d = all.filter(x => done(x.id)).length;
    const b = btn('vtab' + (l === lv ? ' on' : ''), '', () => { funLv = l; renderFun(); }); const bar = el('i'); bar.style.setProperty('--p', (d / all.length * 100).toFixed(0) + '%');
    b.append(el('b', null, l), el('small', null, `${d}/${all.length}`), bar); tabs.append(b); });
  box.append(tabs);
  if (lv !== vlevel()) box.append(el('p', 'note', `Sizning darajangiz: ${vlevel()}. Bu yerda ${lv} darajadagilar.`));
  /* today's pick: the first tale and song at this level not heard yet */
  const t1 = FUN.TALES.find(x => x.lv === lv && !done(x.id)), s1 = FUN.SONGS.find(x => x.lv === lv && !done(x.id));
  if (t1 || s1){
    const c = el('div', 'dcard funpick'); c.append(el('div', 'dstep', '⭐ Bugungi tavsiya'));
    const row = el('div', 'drow');
    if (t1) row.append(btn('btn primary', t1.ic + ' ' + t1.t, () => runEpisode(box, taleEp(t1), renderFun)));
    if (s1) row.append(btn('btn', s1.ic + ' ' + s1.t, () => runSong(box, songOf(s1), renderFun)));
    c.append(row); box.append(c);
  }
  const seg = el('div', 'fseg');
  [['pop', "🎧 Haqiqiy qo'shiqlar"], ['tales', "📖 Ertaklar"], ['songs', "🎵 O'quv qo'shiqlar"], ['mine', '✨ Meniki']].forEach(([id, t]) => seg.append(btn('segb' + (funTab === id ? ' on' : ''), t, () => { funTab = id; LS.set('funTab2', id); renderFun(); })));
  box.append(seg);
  const item = (ic, t, sub, fn, isDone, fun) => { const b = btn('dpick' + (isDone ? ' done' : ''), '', fn); b.append(el('span', 'dic', ic), el('b', null, t + (fun ? ' 😄' : '') + (isDone ? ' ✓' : '')), el('small', null, sub)); box.append(b); };
  if (funTab === 'tales'){
    box.append(el('p', 'note', "Avval matnsiz tinglang, keyin 🇺🇿 Tarjima bilan tekshiring. 🔁 Takrorlab rejimida har gapni qaytaring. Oxirida 3 ta savolga ovoz bilan javob bering."));
    FUN.TALES.filter(x => x.lv === lv).forEach(t => item(t.ic, t.t, `${t.focus} · ${t.lines.length} gap` + (funDone[t.id] ? ` · ${funDone[t.id]} marta` : ''), () => runEpisode(box, taleEp(t), renderFun), done(t.id), t.fun));
    box.append(btn('btn primary', "✨ So'zlarimdan yangi ertak", () => newFun(box, 'tale')));
  } else if (funTab === 'songs'){
    box.append(el('p', 'note', "🎵 Kuy: ohang chalinadi, siz qo'shilib kuylaysiz. 🥁 Ritm: baraban ostida o'qiladi. 🎤 Navbat: bir qator men, bir qator siz."));
    FUN.SONGS.filter(x => x.lv === lv).forEach(s => item(s.ic, s.t, s.focus + (s.lines.some(l => l[2]) ? ' · 🎵 kuy bor' : ' · 🥁 ritm'), () => runSong(box, songOf(s), renderFun), done(s.id), s.fun));
    box.append(btn('btn primary', "✨ So'zlarimdan yangi qo'shiq", () => newFun(box, 'song')));
  } else if (funTab === 'pop'){
    box.append(el('p', 'note', "Asl ijrochilar kuylagan haqiqiy qo'shiqlar ilova ichida ochiladi: sekinlatish, 5 soniya orqaga, bo'lib-bo'lib tinglash va ko'rmasdan tinglash rejimi bilan. Kuniga bitta qo'shiq — eshitish qobiliyati uchun eng yoqimli mashq."));
    const list = FUN.POP.filter(x => x[2] === lv); (list.length ? list : FUN.POP).forEach(p => { const id = 'pop:' + p[0]; item(p[3] ? '🔥' : '🎧', p[0], p[1] + ' · ' + p[4], () => runPop(box, p, renderFun), done(id)); });
  } else {
    box.append(el('p', 'note', "Bu yerda AI siz o'rgangan so'zlardan yozgan ertak va qo'shiqlar saqlanadi (oxirgi 20 ta)."));
    const row = el('div', 'drow'); row.append(btn('btn primary', '✨ Yangi ertak', () => newFun(box, 'tale')), btn('btn primary', "✨ Yangi qo'shiq", () => newFun(box, 'song'))); box.append(row);
    funMine.forEach(m => item(m.type === 'song' ? '🎤' : '📖', m.t, `${m.lv} · ${m.day || ''} · ${m.focus || ''}`, () => m.type === 'song' ? runSong(box, songOf(m), renderFun) : runEpisode(box, taleEp(m), renderFun), done(m.id)));
  }
}
const songOf = s => ({ id: s.id, t: s.t, ic: s.ic, lv: s.lv, focus: s.focus, bpm: s.bpm || 104, ai: s.ai, words: (s.words || []).map(([w, uz]) => ({ w, uz })), lines: s.lines.map(([en, uz, notes]) => ({ en, uz, notes })) });

let funRate = LS.get('funRate', 1);
function runSong(box, s, back){
  box.innerHTML = ''; stopFunAudio(); stopSpeaking();
  const hasTune = s.lines.some(l => l.notes), c = el('div', 'dcard ep song');
  c.append(el('div', 'dstep', `🎵 Qo'shiq · ${s.lv}` + (s.ai ? ' · ✨ AI yozgan' : '')), el('div', 'dtitle', s.ic + ' ' + s.t));
  if (s.focus) c.append(el('div', 'focus', '📚 Dars: ' + s.focus));
  if (s.words.length){ const kw = el('div', 'epwords'); kw.append(el('span', 'tl', "So'zlar:")); s.words.forEach(x => kw.append(btn('tw', x.w, () => { dnote(c, x.w + ' — ' + (x.uz || '')); speakParts([{ text: x.w, rate: 0.85 }]); })));
    kw.append(btn('tool', "➕ Lug'atga", () => { const a = addWords(s.words, 'song', 10); dnote(c, a.length ? `${a.length} ta so'z lug'atingizga qo'shildi.` : "Bu so'zlar lug'atingizda bor."); })); c.append(kw); }
  let mode = hasTune ? 'tune' : 'beat', run = 0, playing = false, showUz = false;
  const modes = el('div', 'fseg');
  const MODES = [['tune', '🎵 Kuy'], ['beat', '🥁 Ritm'], ['turn', '🎤 Navbat'], ['slow', "🐢 Sekin o'qish"]].filter(m => m[0] !== 'tune' || hasTune);
  const paintModes = () => modes.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.m === mode));
  MODES.forEach(([m, t]) => { const b = btn('segb', t, () => { mode = m; paintModes(); stop(); play(0); }); b.dataset.m = m; modes.append(b); });
  c.append(modes); paintModes();
  const ctl = el('div', 'drow epctl');
  const playBtn = btn('btn primary', '▶ Boshlash', () => playing ? stop() : play(0));
  const rateBtn = btn('btn', '⏱ ' + funRate + 'x', () => { funRate = funRate >= 1.2 ? 0.8 : funRate >= 1 ? 1.2 : 1; LS.set('funRate', funRate); rateBtn.textContent = '⏱ ' + funRate + 'x'; });
  const uzBtn = btn('btn', '🇺🇿 Tarjima', () => { showUz = !showUz; list.classList.toggle('showuz', showUz); });
  ctl.append(playBtn, rateBtn, uzBtn, rdBtn(() => list), volBtn()); c.append(ctl);
  const list = el('div', 'eplines');
  const rows = s.lines.map((l, i) => { const r = el('div', 'epl n sl'); r.append(el('div', 'en', l.en), rdEl(l.en, 'rdl'), el('div', 'uz', l.uz), el('i', 'sbar')); r.onclick = () => { stop(); play(i, true); }; list.append(r); return r; });
  c.append(list);
  const your = el('div', 'yourturn', '🎤 Endi siz kuylang!'); your.hidden = true; c.append(your);
  const mark = (i, len) => rows.forEach((r, k) => { r.classList.toggle('cur', k === i); const b = r.querySelector('.sbar'); b.style.transition = 'none'; b.style.width = '0';
    if (k === i){ r.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); if (len){ void b.offsetWidth; b.style.transition = `width ${len}s linear`; b.style.width = '100%'; } } });
  function stop(){ run++; playing = false; stopFunAudio(); stopSpeaking(); your.hidden = true; playBtn.textContent = '▶ Boshlash'; }
  async function sayLine(l, rate){ await speakParts([{ text: l.en.replace(/\(.*?\)/g, ''), rate }]); }
  async function play(i, one){
    const my = ++run; playing = true; playBtn.textContent = '⏸ To\'xtatish';
    const bpm = s.bpm * funRate;
    try { synthBus(); } catch(e){}
    if (mode === 'beat') startBeat(bpm);
    for (let k = i; k < s.lines.length; k++){
      if (run !== my) return; const l = s.lines[k];
      if ((mode === 'tune' || mode === 'turn') && l.notes){
        const t = playTune(l.notes, bpm); mark(k, t.len); await t.done;
        if (mode === 'turn'){ if (run !== my) return; your.hidden = false; mark(k, t.len); await sleep(t.len * 1000 + 400); your.hidden = true; }
      } else {
        mark(k); await sayLine(l, mode === 'slow' ? 0.7 : 0.92 * funRate);
        if (run !== my) return;
        if (mode === 'turn'){ your.hidden = false; await sleep(Math.min(7000, 1000 + l.en.split(' ').length * 480)); your.hidden = true; }
        else await sleep(mode === 'slow' ? 700 : mode === 'beat' ? 120 : 250);
      }
      if (one) break;
    }
    if (run !== my) return;
    stop(); mark(-1);
    if (!one){ funMark(s.id); dnote(c, "👏 Barakalla! Endi 🎤 Navbat rejimida o'zingiz kuylab ko'ring yoki YouTube'da asl ijroni tinglang."); }
  }
  if (!s.ai) realSong(c, s.t + ' song with lyrics', null);
  const foot = el('div', 'drow');
  foot.append(btn('btn', '← Orqaga', () => { stop(); back(); }));
  c.append(foot); box.append(c);
}
function runPop(box, p, back){
  box.innerHTML = ''; stopFunAudio(); stopSpeaking();
  const [title, artist, lv, hot, learn] = p, id = 'pop:' + title, c = el('div', 'dcard');
  c.append(el('div', 'dstep', `${hot ? "🔥 Sho'x" : '🎧 Sokin'} · ${lv} daraja`), el('div', 'dtitle', title), el('div', 'note', artist), el('div', 'focus', '📚 Nima o\'rganasiz: ' + learn));
  box.append(c);
  realSong(c, title + ' ' + artist + ' lyrics', () => funMark(id));
  const row = el('div', 'drow');
  row.append(btn('btn', funDone[id] ? '✓ Tinglandi' : '✓ Tingladim', e => { funMark(id); e.target.textContent = '✓ Tinglandi'; }),
    btn('btn', '🗣 Suhbatda gaplashish', () => {
      const qq = `Let's talk about the song "${title}" by ${artist}. Have you listened to it? What is it about, and how does it make you feel?`;
      turns.push({ role:'assistant', content: JSON.stringify({ emotion:'happy', reply: qq }) }); saveChat();
      setRoom('talk'); qMsg({ emotion:'happy', reply: qq, praise_uz: '🎵 «' + title + '» haqida suhbat' }); speakTurn({ reply: qq }, true);
    }));
  c.append(row, btn('btn', '← Orqaga', () => { stopYT(); back(); }));
}
async function newFun(box, kind){
  box.innerHTML = ''; stopFunAudio(); const c = el('div', 'dcard'), lv = funLevel(), ws = studiedWords(10);
  c.append(el('div', 'dstep', (kind === 'song' ? "✨ Qo'shiq yozilmoqda…" : '✨ Ertak yozilmoqda…') + ' (15-40 soniya)'), el('p', 'note', `Daraja: ${lv}. So'zlaringiz: ` + (ws.map(w => w.w).join(', ') || "hali yo'q, oddiy foydali so'zlar")));
  box.append(c);
  try {
    const r = parseJSON(await ai(kind, { level: lv, words: ws.map(w => w.w), seed: Math.floor(Math.random() * 1000) }), null);
    if (!r || !Array.isArray(r.lines)) throw new Error('bad');
    const str = (v, n) => String(v || '').slice(0, n);
    const words = (Array.isArray(r.words) ? r.words : []).filter(x => x && x.w).slice(0, 8).map(x => [str(x.w, 40), str(x.uz, 80)]);
    const base = { id: 'ai' + Date.now().toString(36), ai: 1, type: kind, lv, day: today(), ic: '✨', t: str(r.title || (kind === 'song' ? 'My Song' : 'My Tale'), 80), focus: str(r.focus, 60), words };
    let m;
    if (kind === 'song'){
      const lines = r.lines.filter(l => l && l.en).slice(0, 24).map(l => [str(l.en, 160), str(l.uz, 200)]);
      if (lines.length < 6) throw new Error('bad');
      m = Object.assign(base, { bpm: 92 + Math.floor(Math.random() * 30), lines });
    } else {
      const lines = r.lines.filter(l => l && l.en).slice(0, 30).map(l => [/^[NAB]$/.test(String(l.s || '').toUpperCase()) ? String(l.s).toUpperCase() : 'N', str(l.en, 400), str(l.uz, 500)]);
      if (lines.length < 6) throw new Error('bad');
      const nm = r.names && typeof r.names === 'object' ? r.names : {};
      m = Object.assign(base, { names: { A: str(nm.A || 'Ali', 20), B: str(nm.B || 'Zara', 20) }, g: { A: nm.male === 'B' ? 'female' : 'male', B: nm.male === 'B' ? 'male' : 'female' }, lines,
        qs: (Array.isArray(r.questions) ? r.questions : []).filter(x => x && x.q).slice(0, 3).map(x => [str(x.q, 200), str(x.uz, 200), str(x.a, 200)]) });
    }
    funMine = [m].concat(funMine).slice(0, 20); LS.set('funMine', funMine);
    if (kind === 'song') runSong(box, songOf(m), renderFun); else runEpisode(box, taleEp(m), renderFun);
  } catch(e){
    c.append(el('div', 'dres bad', e.code ? errText(e) : "Tayyorlab bo'lmadi. Qayta urinib ko'ring."), btn('btn primary', 'Qayta', () => newFun(box, kind)), btn('btn', 'Orqaga', renderFun));
  }
}

/* ================= 🚀 Tez gapirish: 300 ready-made spoken phrases, 10 a day =================
   Listen → repeat (shadowing) → say it from Uzbek → a role-play in the chat where the companion
   creates moments for exactly these phrases. The chat also nudges today's phrases in every talk. */
const SPK = window.QumriSpeak || { days: [] };
function spNorm(v){ const o = Object.assign({ done: [], role: null }, v || {}); ['ph', 'act'].forEach(k => { if (!o[k] || typeof o[k] !== 'object') o[k] = {}; }); if (!Array.isArray(o.wd)) o.wd = []; if (!Array.isArray(o.done)) o.done = []; return o; }
var spState = spNorm(LS.get('speak', {}));
const myName = () => { const n = TG && TG.initDataUnsafe && TG.initDataUnsafe.user && TG.initDataUnsafe.user.first_name; return /^[A-Za-z' -]{2,20}$/.test(n || '') ? n : 'Alex'; };
const spkItems = d => SPK.days[d].list.map((x, i) => { const [en, uz] = x.split('|'); return { en: en.replace('{name}', myName()), uz: uz.replace('{name}', myName()), k: d + '.' + i }; });
/* a ready phrase (3+ words) rather than a single word */
function isPhr(w){ return !!w && (w.src === 'phrase' || String(w.w || w.en || '').trim().split(/\s+/).length >= 3); }
let PHB = null;
function phraseBank(){ if (!PHB) PHB = SPK.days.flatMap((d, i) => spkItems(i).map(x => ({ w: x.en, uz: x.uz, src: 'phrase' }))); return PHB; }
const speakCur = () => { for (let d = 0; d < SPK.days.length; d++) if (!spState.done.includes(d)) return d; return -1; };
/* the day the chat should nudge: today's unfinished one, or the last one finished */
function speakChatDay(){ if (!spState.done.length) return undefined; const c = speakCur(); return spState.role && spState.role.day === today() && spState.role.d != null ? spState.role.d : c >= 0 && spState.started ? c : spState.done[spState.done.length - 1]; }
/* ---- results of each phrase: tries, right answers, uses in the chat; activity per day for the weekly report ---- */
function actAdd(f, n){ const t = today(), a = spState.act[t] = spState.act[t] || { r:0, ok:0, u:0, p:0 }; a[f] = (a[f] || 0) + (n || 1);
  const keys = Object.keys(spState.act).sort(); while (keys.length > 60) delete spState.act[keys.shift()]; }
function phMark(k, good){ const v = spState.ph[k] = spState.ph[k] || { n:0, ok:0, u:0 }; v.n++; if (good) v.ok++; v.last = today(); actAdd('r'); if (good) actAdd('ok'); speakSave(); }
/* every phrase of the finished days, with its results */
function phAll(){ return spState.done.flatMap(spkItems).map(x => Object.assign(x, { s: spState.ph[x.k] || { n:0, ok:0, u:0 } })); }
const phScore = s => (s.ok + (s.u || 0) + 1) / (s.n + (s.u || 0) + 2);
/* the hardest first; ones not seen for a long time come back too */
function phPick(n){
  const t = today(), all = phAll().filter(x => x.s.last !== t);
  const age = x => x.s.last ? Math.min(14, (Date.parse(t) - Date.parse(x.s.last)) / 864e5) : 14;
  return all.map(x => [phScore(x.s) - age(x) * 0.03 + Math.random() * 0.05, x]).sort((a, b) => a[0] - b[0]).slice(0, n).map(x => x[1]);
}
function runPhraseReview(box, n, onDone){
  const items = phPick(n);
  if (!items.length) return onDone ? onDone() : renderSpeak(box);
  runTranslate(box, items.length, onDone || (() => renderSpeak(box)), items, (it, good) => phMark(it.k, good));
}
/* a finished phrase said in the chat counts as "used freely" */
const phNorm = t => ' ' + String(t || '').toLowerCase().replace(/[’`]/g, "'").replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ').trim() + ' ';
function phUsedIn(text){
  const said = phNorm(text), out = [];
  for (const x of phAll()){
    const core = phNorm(x.en.split('…')[0]);
    if (core.trim().split(' ').length < 3 || !said.includes(core)) continue;
    const v = spState.ph[x.k] = spState.ph[x.k] || { n:0, ok:0, u:0 };
    v.u = (v.u || 0) + 1; v.lu = today(); actAdd('u'); out.push(x);
    if (out.length >= 2) break;
  }
  if (out.length) speakSave();
  return out;
}
function weekReport(){
  const from = addDays(-6), days = Object.keys(spState.act).filter(d => d >= from);
  const sum = f => days.reduce((a, d) => a + (spState.act[d][f] || 0), 0);
  const all = phAll().filter(x => x.s.n || x.s.u);
  const free = all.filter(x => (x.s.u && x.s.lu >= from) || (x.s.n >= 2 && x.s.ok / x.s.n >= 0.8)).sort((a, b) => phScore(b.s) - phScore(a.s));
  const hard = all.filter(x => x.s.n >= 1 && x.s.ok / x.s.n < 0.6 && !free.includes(x)).sort((a, b) => phScore(a.s) - phScore(b.s));
  return { r: sum('r'), ok: sum('ok'), u: sum('u'), p: sum('p'), days: days.length, free, hard, learned: spState.done.length * 10 };
}
function weekCard(box){
  const w = weekReport(), c = el('div', 'dcard');
  c.append(el('div', 'dstep', "📈 Haftalik natija · so'nggi 7 kun"));
  const pct = w.r ? Math.round(w.ok / w.r * 100) : 0;
  c.append(el('div', 'note', `🔁 Takrorlangan: ${w.r} ta (${pct}% to'g'ri) · 💬 Suhbatda ishlatilgan: ${w.u} ta · 💼 Rolli suhbat: ${w.p} ta · 📅 Faol kunlar: ${w.days}/7`));
  if (w.free.length){ c.append(el('b', null, "✅ Erkin ishlatayotganlaringiz:")); w.free.slice(0, 5).forEach(x => c.append(el('div', 'note', '• ' + x.en))); }
  if (w.hard.length){ c.append(el('b', null, "🎯 Qiyin bo'layotganlari:")); w.hard.slice(0, 5).forEach(x => c.append(el('div', 'note', '• ' + x.en + ' — ' + x.uz)));
    c.append(btn('btn', "Qiyinlarini mashq qilish →", () => runTranslate(box, Math.min(5, w.hard.length), () => renderSpeak(box), w.hard.slice(0, 5), (it, good) => phMark(it.k, good)))); }
  if (!w.r && !w.u && !w.p) c.append(el('div', 'note', "Bu hafta hali mashq yo'q. Yuqoridagi «5 ta iborani takrorlash»dan boshlang."));
  return c;
}
/* ---- "Ishdagi vaziyatlar": about one minute, 5 answers, the companion plays the other person ---- */
const WORK = SPK.work || [];
function renderWork(box, w){
  box.innerHTML = ''; stopSpeaking();
  const sc = WORK[w], c = el('div', 'dcard ep');
  const items = sc.list.map((x, i) => { const [en, uz] = x.split('|'); return { en, uz }; });
  c.append(el('div', 'dstep', `💼 Ishdagi vaziyat · 1 daqiqa · 5 ta javob`), el('div', 'dtitle', sc.ic + ' ' + sc.t), el('p', 'note', sc.uz + ` ${cname()} ikkinchi odam rolini o'ynaydi. Avval kalit iboralarni tinglang.`));
  const list = el('div', 'eplines showuz');
  items.forEach(x => { const r = el('div', 'epl n'); r.append(el('div', 'en', x.en), rdEl(x.en, 'rd rdex'), el('div', 'uz', x.uz)); r.onclick = () => speakParts([{ text: x.en, rate: 0.85 }]); list.append(r); });
  c.append(list);
  const row = el('div', 'drow');
  row.append(btn('btn primary', "🗣 Suhbatni boshlash", () => {
    stopSpeaking(); spState.role = { w, day: today(), n: 0 }; speakSave();
    const r = { emotion: 'happy', reply: sc.go };
    turns.push({ role: 'assistant', content: JSON.stringify(r) }); saveChat();
    setRoom('talk'); qMsg(Object.assign({ praise_uz: `💼 ${sc.t} · 5 ta javob bering` }, r)); speakTurn(r, true);
  }), btn('btn', '← Orqaga', () => { stopSpeaking(); renderSpeak(box); }));
  c.append(row); box.append(c);
}
/* called after each chat answer during a work role-play */
function workTick(){
  const r = spState.role; if (!r || r.w == null) return;
  r.n = (r.n || 0) + 1;
  if (r.n >= 5 || r.day !== today()){
    if (r.n >= 5){ if (!spState.wd.includes(r.w)) spState.wd.push(r.w); actAdd('p'); setTimeout(() => addMsg('q', "✅ Rolli suhbat tugadi! «Mashq → Tez gapirish»da boshqa vaziyatni tanlang.").classList.add('sys'), 300); }
    spState.role = null;
  }
  speakSave();
}
function speakSave(){ LS.set('speak', spState); }
function speakFinish(d){
  if (!spState.done.includes(d)){ spState.done.push(d); spState.done.sort((a, b) => a - b); }
  speakSave();
  addWords(spkItems(d).map(x => ({ w: x.en, uz: x.uz })), 'phrase', 10);
}
function renderSpeak(box){
  box.innerHTML = ''; stopSpeaking();
  const cur = speakCur(), c = el('div', 'dcard');
  c.append(el('div', 'dstep', `🚀 Tez gapirish · ${spState.done.length}/${SPK.days.length} kun · ${spState.done.length * 10} ta ibora`), el('div', 'dtitle', "Eng kerakli 300 ta tayyor ibora"));
  c.append(el('p', 'note', "Gapirishni so'z yodlashdan emas, tayyor iboralardan boshlash eng tez yo'l. Har kuni 10 ta: eshiting, takrorlang, o'zbekchadan ayting, keyin hamroh bilan rolli suhbatda ishlating. Ish, muhandislik va sayohat uchun tanlangan."));
  const bar = el('div', 'spbar'); const fill = el('i'); fill.style.width = (spState.done.length / SPK.days.length * 100) + '%'; bar.append(fill); c.append(bar);
  if (cur >= 0){ const d = SPK.days[cur]; c.append(btn('btn primary big', `${d.ic} ${cur + 1}-kun: ${d.t} →`, () => runSpeakDay(box, cur))); }
  else c.append(el('div', 'dres good', "🎉 Hamma 30 kun tugadi! Istalgan kunni qayta takrorlang."));
  box.append(c);
  if (spState.done.length){
    const rv = el('div', 'dcard');
    rv.append(el('div', 'dstep', "🔁 Iboralarni takrorlash · eng qiyinlari birinchi"), el('p', 'note', `O'zbekchasini ko'rasiz, inglizchasini ovoz bilan aytasiz. O'tilgan ${spState.done.length * 10} ta iboradan 5 tasi.`));
    rv.append(btn('btn primary', "🔁 5 ta iborani takrorlash →", () => runPhraseReview(box, 5)));
    box.append(rv, weekCard(box));
  }
  if (WORK.length){
    box.append(el('div', 'dstep', `💼 Ishdagi vaziyatlar · ${spState.wd.length}/${WORK.length} · 1 daqiqalik rolli suhbatlar`));
    const wg = el('div', 'spgrid');
    WORK.forEach((x, i) => { const b = btn('spd' + (spState.wd.includes(i) ? ' done' : ''), '', () => renderWork(box, i)); b.append(el('span', null, x.ic), el('b', null, x.t)); wg.append(b); });
    box.append(wg);
  }
  box.append(el('div', 'dstep', "📅 30 kunlik iboralar"));
  const grid = el('div', 'spgrid');
  SPK.days.forEach((d, i) => { const b = btn('spd' + (spState.done.includes(i) ? ' done' : '') + (i === cur ? ' cur' : ''), '', () => runSpeakDay(box, i)); b.append(el('span', null, d.ic), el('b', null, (i + 1) + '. ' + d.t)); grid.append(b); });
  box.append(grid);
  const foot = el('div', 'drow'); foot.append(btn('btn', '← Orqaga', renderDrill)); box.append(foot);
}
/* one day; inLesson: the role-play becomes the lesson's own "talk" step */
function runSpeakDay(box, d, onDone){
  box.innerHTML = ''; stopSpeaking();
  const day = SPK.days[d], items = spkItems(d), c = el('div', 'dcard ep');
  spState.started = true; speakSave();
  c.append(el('div', 'dstep', `🚀 ${d + 1}-kun · 10 ta ibora · 1) tinglang 2) takrorlang 3) o'zbekchadan ayting 4) suhbatda ishlating`), el('div', 'dtitle', day.ic + ' ' + day.t));
  let run = 0;
  const playAll = async () => { const my = ++run; for (let i = 0; i < items.length && run === my; i++){ mark(i); prefetchVoice([items[i + 1] && items[i + 1].en]); await speakParts([{ text: items[i].en, rate: 0.85, pause: 350 }, { text: items[i].uz, uz: true, force: true, pause: 350 }, { text: items[i].en, rate: 0.85 }]); if (run === my) await sleep(700); } mark(-1); };
  const ctl = el('div', 'drow epctl');
  ctl.append(btn('btn', '▶ Hammasini tinglash', playAll), btn('btn', '⏹', () => { run++; stopSpeaking(); mark(-1); }), rateBtn(), volBtn()); c.append(ctl);
  const list = el('div', 'eplines showuz');
  const rows = items.map((x, i) => { const r = el('div', 'epl n'); r.append(el('div', 'en', x.en), rdEl(x.en, 'rd rdex'), el('div', 'uz', x.uz)); r.onclick = () => { run++; mark(i); speakParts([{ text: x.en, rate: 0.85 }]); }; list.append(r); return r; });
  const mark = i => rows.forEach((r, k) => r.classList.toggle('cur', k === i));
  prefetchVoice(items.slice(0, 4).map(x => x.en));
  c.append(list);
  const go = el('div', 'drow');
  const stop = () => { run++; stopSpeaking(); };
  go.append(btn('btn primary', "🦜 Mashqni boshlash →", () => { stop(); speakDrill(box, d, onDone); }));
  if (!onDone) go.append(btn('btn', '← Orqaga', () => { stop(); renderSpeak(box); }));
  c.append(go); box.append(c);
}
function speakDrill(box, d, onDone){
  const items = spkItems(d);
  runShadow(box, items, () => runTranslate(box, 5, () => speakRolePlay(box, d, onDone), shuffle(items.slice()).slice(0, 5)));
}
function speakRolePlay(box, d, onDone){
  box.innerHTML = ''; const day = SPK.days[d], c = el('div', 'dcard');
  c.append(el('div', 'dstep', `🗣 ${d + 1}-kun · rolli suhbat`), el('div', 'dtitle', day.ic + ' ' + day.t));
  c.append(el('p', null, `${cname()} bilan qisqa rolli suhbat: bugungi iboralarni o'z gapingizda ishlating. 4-5 marta javob bering. Ishlatgan iborangizni ${cname()} maqtaydi, qiynalsangiz javob g'oyasini ko'rsatadi.`));
  const start = () => {
    speakFinish(d); spState.role = { d, day: today() }; speakSave();
    if (onDone) lessonMark('phrases');
    const r = { emotion: 'happy', reply: day.go };
    turns.push({ role: 'assistant', content: JSON.stringify(r) }); saveChat();
    setRoom('talk'); qMsg(Object.assign({ praise_uz: `🚀 Rolli suhbat: ${day.t}` }, r)); speakTurn(r, true);
  };
  const row = el('div', 'drow');
  row.append(btn('btn primary', "🗣 Suhbatni boshlash", start), btn('tool', "Keyinroq", () => { speakFinish(d); onDone ? onDone() : renderSpeak(box); }));
  c.append(row); box.append(c);
}
/* ---- grammar course: 42 topics A1-B2, Uzbek rule, 8 gap exercises, 2 spoken translations ---- */
const GR = window.QumriGrammar || [];
const GR_LV = ['A1', 'A2', 'B1', 'B2'];
/* chat mistakes (by kind) point to the topics that fix them */
const GR_WEAK = { tense:['pres','past','perfpast','perf','cont','since','pastcont','plans','will','going'], article:['art'], preposition:['time','place'], verb_form:['ing','do','did','can','must','usedto'], word_order:['indirect','freq'], plural:['many'], pronoun:['pron','poss','relative'], question:['do','did','indirect'] };
const gramNorm = g => { g = g && typeof g === 'object' ? g : {}; return { done: g.done && typeof g.done === 'object' && !Array.isArray(g.done) ? g.done : {}, day: typeof g.day === 'string' ? g.day : '', cur: typeof g.cur === 'string' ? g.cur : '' }; };
let gram = gramNorm(LS.get('gram', null));
const gramSave = () => LS.set('gram', gram);
const grPassed = t => (gram.done[t.id] || 0) >= 75;
const grById = id => GR.find(t => t.id === id);
/* today's topic: one a day; a topic not passed comes back the next day */
function gramToday(){
  if (gram.day === today() && grById(gram.cur)) return grById(gram.cur);
  const weak = P.weakOf(mistakes).map(x => x.cat);
  let t = null;
  for (const c of weak){ t = (GR_WEAK[c] || []).map(grById).find(x => x && !grPassed(x)); if (t) break; }
  if (!t){ const lv = { A2:0, B1:1, B2:2, C1:3 }[settings.level] || 0; t = GR.find(x => !grPassed(x) && GR_LV.indexOf(x.lv) >= lv) || GR.find(x => !grPassed(x)); }
  if (!t) t = GR.slice().sort((a, b) => (gram.done[a.id] || 0) - (gram.done[b.id] || 0))[0];
  if (t){ gram.cur = t.id; gram.day = today(); gramSave(); }
  return t;
}
const grFill = (q, w) => q[0].replace('___', w);
function runGrammar(box, t, onDone, short){
  if (!t) return onDone ? onDone() : renderDrill();
  stopSpeaking(); box.innerHTML = '';
  const c = el('div', 'dcard gram');
  c.append(el('div', 'dstep', `📘 Grammatika · ${t.lv} · ${GR.indexOf(t) + 1}/${GR.length}`), el('div', 'dtitle', t.t), el('div', 'gsub', t.uz), el('p', 'grule', t.rule), el('div', 'gform', t.f));
  const ul = el('div', 'gex');
  t.ex.forEach(x => { const [en, uz] = x.split('|'); const r = btn('gexl', '', () => speakParts([{ text: en, rate: 0.85 }])); r.append(el('b', null, '🔊 ' + en), el('span', null, uz)); ul.append(r); });
  c.append(ul);
  const row = el('div', 'drow');
  row.append(btn('btn', '▶ Misollarni tinglash', () => speakParts(t.ex.flatMap(x => { const [en, uz] = x.split('|'); return [{ text: en, rate: 0.85, pause: 300 }, { text: uz, uz: true, opt: true, pause: 500 }]; }))),
    btn('btn primary', 'Mashqqa o\'tish →', () => grammarQuiz(box, t, onDone, short)));
  c.append(row);
  if (!onDone) c.append(btn('tool', '← Mavzular ro\'yxati', () => renderGrammar(box)));
  box.append(c);
  speakParts([{ text: t.ex[0].split('|')[0], rate: 0.85 }]);
}
function grammarQuiz(box, t, onDone, short){
  const all = shuffle(t.q.slice()), qs = short ? all.slice(0, 5) : all;
  const queue = qs.map(q => ({ q, again: false })); let i = 0, first = 0; const wrong = [];
  const step = () => {
    if (i >= queue.length) return finish();
    const it = queue[i], q = it.q; box.innerHTML = '';
    const c = el('div', 'dcard gram');
    c.append(el('div', 'dstep', `📘 ${t.t} · ${Math.min(i + 1, qs.length)}/${qs.length}${it.again ? ' · qayta' : ''}`));
    const sent = el('div', 'gq'); sent.textContent = q[0]; c.append(sent);
    const opts = el('div', 'gopts'); let done = false;
    shuffle([q[1]].concat(q[2].split('|'))).forEach(o => {
      const b = btn('btn gopt', o, () => {
        if (done) return; done = true; const ok = o === q[1];
        b.classList.add(ok ? 'good' : 'bad'); if (!ok) opts.querySelectorAll('.gopt').forEach(x => { if (x.textContent === q[1]) x.classList.add('good'); });
        sent.textContent = grFill(q, q[1]);
        if (ok){ if (!it.again) first++; emote('happy'); } else { setEmo('gentle'); if (!it.again){ queue.push({ q, again: true }); wrong.push(q); } }
        c.append(el('div', ok ? 'dres good' : 'dres bad', (ok ? "✅ To'g'ri! " : '❌ ') + q[3]));
        speakParts([{ text: grFill(q, q[1]), rate: 0.85 }]);
        const r = el('div', 'drow'); r.append(btn('btn', '🔊', () => speakParts([{ text: grFill(q, q[1]), rate: 0.85 }])), btn('btn primary', 'Keyingisi →', () => { i++; step(); })); c.append(r);
        activity();
      });
      opts.append(b);
    });
    c.append(opts); box.append(c);
  };
  const finish = () => {
    const score = Math.round(first / qs.length * 100);
    gram.done[t.id] = Math.max(gram.done[t.id] || 0, score); gramSave();
    /* wrong answers go to the mistakes notebook, so they come back in reviews and drive the next topics */
    if (wrong.length){
      const cat = Object.keys(GR_WEAK).find(k => GR_WEAK[k].includes(t.id));
      saveMistakes(wrong.slice(0, 3).map(q => ({ cat, said: grFill(q, q[2].split('|')[0]), better: grFill(q, q[1]), en: t.t, uz: q[3] })));
    }
    const sayIt = () => runTranslate(box, 2, () => result(score), t.say.map(x => { const [uz, en] = x.split('|'); return { uz, en }; }));
    if (short) return result(score);
    box.innerHTML = ''; const c = el('div', 'dcard gram');
    c.append(el('div', 'dbig', first + '/' + qs.length), el('div', null, "Endi qoidani og'zaki ishlating: o'zbekcha gapni inglizcha ayting."), btn('btn primary', "🗣 Og'zaki mashq →", sayIt));
    box.append(c);
  };
  const result = score => {
    box.innerHTML = ''; const c = el('div', 'dcard done');
    c.append(el('div', 'dbig', score + '%'), el('div', null, score >= 75 ? `✅ «${t.t}» o'zlashtirildi!` : `«${t.t}»: ertaga yana takrorlaymiz 💪 (75% dan o'tish kerak)`));
    const row = el('div', 'drow');
    if (onDone) row.append(btn('btn primary', 'Davom etish →', onDone));
    else row.append(btn('btn primary', 'Yana', () => runGrammar(box, t)), btn('btn', 'Mavzular', () => renderGrammar(box)));
    c.append(row); box.append(c); if (score >= 75) feathers(c, 10);
  };
  step();
}
function renderGrammar(box){
  stopSpeaking(); box.innerHTML = '';
  const passed = GR.filter(grPassed).length, td = gramToday();
  const c = el('div', 'dcard lesson');
  c.append(el('div', 'dtitle', `📘 Grammatika kursi · ${passed}/${GR.length}`), el('p', null, "Har mavzu: o'zbekcha qoida, misollar, 8 ta mashq va og'zaki tarjima. 75% dan o'tsangiz mavzu o'zlashtirilgan hisoblanadi. Kunlik dars har kuni bitta mavzuni beradi; suhbatdagi xatolaringizga mos mavzu birinchi keladi."));
  if (td) c.append(btn('btn primary big', `Bugungi mavzu: ${td.t}`, () => runGrammar(box, td)));
  c.append(btn('tool', '← Orqaga', renderDrill));
  box.append(c);
  GR_LV.forEach(lv => {
    const list = GR.filter(t => t.lv === lv); if (!list.length) return;
    box.append(el('div', 'rh', `${lv} · ${list.filter(grPassed).length}/${list.length}`));
    list.forEach(t => { const sc = gram.done[t.id]; const b = btn('dpick gpick' + (grPassed(t) ? ' on' : ''), '', () => runGrammar(box, t)); b.append(el('span', 'dic', grPassed(t) ? '✅' : sc != null ? '🔁' : '📘'), el('b', null, t.t), el('small', null, t.uz + (sc != null ? ` · ${sc}%` : ''))); box.append(b); });
  });
}

/* ---- Kunlik video: a real short English video or podcast, then say what it was about ---- */
const VID = window.QumriVideo || { items: [], cats: {}, asks: [], today(){ return null; } };
let vidSt = LS.get('vid', { cat: 'work', skip: 0, day: '', seen: [] });
const vidSave = () => LS.set('vid', vidSt);
function vidToday(){ if (vidSt.day !== today()){ vidSt.day = today(); vidSt.skip = 0; vidSave(); } return VID.today(vidSt.cat, today(), vidSt.skip); }
function renderVideo(box, onDone){
  stopSpeaking(); stopFunAudio(); box.innerHTML = '';
  const v = vidToday(); const c = el('div', 'dcard');
  c.append(el('div', 'dstep', '📺 Kunlik video · 5-10 daqiqa'));
  const tabs = el('div', 'llen');
  Object.entries(VID.cats).forEach(([k, x]) => tabs.append(btn('chip' + (vidSt.cat === k ? ' on' : ''), x.ic + ' ' + x.t, () => { vidSt.cat = k; vidSt.skip = 0; vidSave(); renderVideo(box, onDone); })));
  c.append(tabs);
  if (!v){ box.append(c); return; }
  c.append(el('div', 'dtitle', v.t), el('div', 'gsub', `Daraja: ${v.lv} · inglizcha subtitr bilan ko'ring`));
  const how = el('ol', 'popsteps');
  ["Avval subtitrsiz, ekranga qaramay tinglang: qancha tushundingiz?", "Endi inglizcha subtitr bilan ko'ring. ✂️ Bo'lib-bo'lib rejimida 2-3 gapni ovoz chiqarib takrorlang.", "Oxirida pastdagi 3 savolga ovoz chiqarib javob bering: shu eng muhim qadam."].forEach(t => how.append(el('li', null, t)));
  c.append(how);
  let done = false;
  const mark = () => { if (done) return; done = true; if (!vidSt.seen.includes(v.id)){ vidSt.seen.push(v.id); vidSt.seen = vidSt.seen.slice(-200); vidSave(); } activity(); };
  realSong(c, v.q, mark);
  const qs = el('ol', 'dqs'); VID.asks.forEach(([en, uz]) => { const li = el('li'); li.append(el('b', null, en), el('div', 'tquz', uz)); qs.append(li); });
  c.append(el('div', 'rh', "Ko'rib bo'lgach, ovoz chiqarib javob bering"), qs);
  const row = el('div', 'drow');
  row.append(btn('btn primary', '🗣 Javob berish (suhbatda)', () => {
    mark(); stopFunAudio();
    const q1 = VID.asks[0];
    turns.push({ role: 'assistant', content: JSON.stringify({ emotion: 'happy', reply: q1[0], note: `The learner just watched a short English video called "${v.t}" (you have not seen it). Ask these questions one by one after this one: ` + VID.asks.slice(1).map(x => x[0]).join(' | ') + '. Correct their English and help them say it better.' }) }); saveChat();
    setRoom('talk'); qMsg({ emotion: 'happy', reply: q1[0], reply_uz: q1[1], praise_uz: '📺 «' + v.t + '» videosi bo\'yicha savol' }); speakTurn({ reply: q1[0] }, true);
    if (onDone) lessonMark('video');
  }), btn('tool', '🔀 Boshqa video', () => { vidSt.skip++; vidSave(); renderVideo(box, onDone); }));
  if (onDone) row.append(btn('tool', "O'tkazib yuborish", onDone)); else row.append(btn('tool', '← Orqaga', () => { stopFunAudio(); renderDrill(); }));
  c.append(row);
  c.append(el('div', 'note', `Ko'rilgan videolar: ${vidSt.seen.length} ta. Bot ham /video buyrug'i bilan bugungi videoni yuboradi.`));
  box.append(c);
}

/* ---- the daily lesson: 10, 20 or 30 minutes ---- */
const LESSON_STEPS = {
  phrases:   { ic:'🚀', t:'Iboralar' },
  grammar:   { ic:'📘', t:'Grammatika' },
  words:     { ic:'📚', t:"So'zlar" },
  translate: { ic:'⚡', t:'Tez tarjima' },
  shadow:    { ic:'🦜', t:'Soya mashqi' },
  listen:    { ic:'🎧', t:'Tinglash' },
  talk:      { ic:'🗣', t:'Suhbat' },
  mistakes:  { ic:'🔁', t:'Xatolarim' },
  video:     { ic:'📺', t:'Video' }
};
/* how much of each step for each length */
const LESSON_PLAN = {
  10: { steps:['phrases','grammar','words','talk','mistakes'], words:6, tr:0, talk:3, gshort:true },
  20: { steps:['phrases','grammar','words','translate','listen','talk','mistakes'], words:10, tr:5, talk:5 },
  30: { steps:['phrases','grammar','words','translate','video','listen','talk','mistakes'], words:15, tr:8, talk:8, shadow:6 }
};
const lessonLen = () => [10, 20, 30].includes(+settings.lessonLen) ? +settings.lessonLen : 20;
let lesson = LS.get('lesson', null);
function lessonNow(){ if (!lesson || lesson.day !== today()) lesson = { day:today(), done:[], talk:0, len:lessonLen() }; if (!LESSON_PLAN[lesson.len]) lesson.len = lessonLen(); return lesson; }
const lessonPlan = l => LESSON_PLAN[(l || lessonNow()).len] || LESSON_PLAN[20];
const lessonSteps = l => lessonPlan(l).steps.map(id => Object.assign({ id }, LESSON_STEPS[id]));
function lessonMark(id){ const l = lessonNow(); if (!l.done.includes(id)){ l.done.push(id); LS.set('lesson', l); lessonStreakTick(); } }
function lessonFull(l){ return lessonSteps(l).every(s => l.done.includes(s.id)); }
function lessonStreakTick(){
  const l = lessonNow(); if (!lessonFull(l)) return;
  const hist = LS.get('lessonDays', []); if (!hist.includes(l.day)){ hist.push(l.day); LS.set('lessonDays', hist.slice(-400)); }
}
function lessonStreak(){ const h = new Set(LS.get('lessonDays', [])); let n = 0, d = 0; if (!h.has(addDays(0))) d = -1; while (h.has(addDays(d))){ n++; d--; } return n; }
/* counted from the talk room: N replies in a day = the talk step */
function lessonTalkTick(){ const l = lessonNow(), need = lessonPlan(l).talk; l.talk = (l.talk || 0) + 1; LS.set('lesson', l); if (l.talk >= need && !l.done.includes('talk')){ lessonMark('talk'); addMsg('q', "✅ Bugungi darsning suhbat qismi bajarildi! «Mashq» bo'limida davom eting.").classList.add('sys'); } }
function runLesson(box){
  const l = lessonNow(), plan = lessonPlan(l), next = lessonSteps(l).find(s => !l.done.includes(s.id));
  const go = () => runLesson(box);
  if (!next){ renderDrill(); return; }
  const fin = () => { lessonMark(next.id); go(); };
  if (next.id === 'words'){ if (!due().length){ lessonMark('words'); return go(); } return runWordCheck(box, plan.words, fin); }
  if (next.id === 'grammar') return runGrammar(box, gramToday(), fin, plan.gshort);
  if (next.id === 'phrases'){
    const d = speakCur();
    /* first a short review of earlier phrases (once a day), then the new day */
    const a = spState.act[today()];
    if (phAll().length >= 10 && !(a && a.r)) return runPhraseReview(box, 5, () => d >= 0 ? runSpeakDay(box, d, fin) : fin());
    if (d >= 0) return runSpeakDay(box, d, fin);
    const pool = shuffle(spState.done.flatMap(spkItems)).slice(0, 6); /* all 30 days done: repeat a mix */
    return runShadow(box, pool, fin);
  }
  if (next.id === 'shadow') return runShadow(box, shadowItems(plan.shadow || 3), fin);
  if (next.id === 'translate') return runTranslate(box, plan.tr || 3, fin);
  if (next.id === 'listen') return runListen(box, fin);
  if (next.id === 'video') return renderVideo(box, fin);
  if (next.id === 'talk'){
    box.innerHTML = ''; const c = el('div', 'dcard');
    const tw = targetWords(3).map(w => w.w), left = Math.max(1, plan.talk - (l.talk || 0));
    c.append(el('div', 'dstep', `🗣 Suhbat · ${left} ta javob bering`), el('p', null, `Hamroh bilan ${left} marta gaplashing.` + (tw.length ? ' Shu so\'zlarni ishlatishga harakat qiling: ' + tw.join(', ') + '.' : '')));
    const row = el('div', 'drow'); row.append(btn('btn primary', 'Suhbatga o\'tish', () => setRoom('talk')), btn('tool', "O'tkazib yuborish", fin)); c.append(row); box.append(c); return;
  }
  if (next.id === 'mistakes'){
    const ms = mistakes.filter(m => (m.ok || 0) < 2 && m.better && m.better.split(' ').length >= 2).slice(-(plan.talk >= 5 ? 4 : 2)).map(m => ({ en:m.better, uz:(m.said ? '❌ ' + m.said + ' · ' : '') + (m.uz || ''), m }));
    if (!ms.length){ lessonMark('mistakes'); return go(); }
    return runShadow(box, ms, () => { ms.forEach(x => { x.m.ok = (x.m.ok || 0) + 1; }); LS.set('mistakes', mistakes); fin(); });
  }
}
function renderDrill(){
  if (room !== 'drill') return;
  const box = $('drill'); box.innerHTML = ''; stopSpeaking();
  const l = lessonNow(), full = lessonFull(l), st = lessonStreak();
  $('dSub').textContent = st ? `🔥 ${st} kun ketma-ket dars` : `Har kuni ${lessonLen()} daqiqa: eng tez yo'l`;
  const c = el('div', 'dcard lesson');
  c.append(el('div', 'dtitle', `📅 Bugungi dars · ${l.len} daqiqa`));
  /* length: chosen before the lesson starts (changing it later starts today's plan anew, done steps stay done) */
  const lens = el('div', 'llen');
  [10, 20, 30].forEach(n => { const b = btn('chip' + (l.len === n ? ' on' : ''), n + ' daq', () => { settings.lessonLen = n; saveSettings(); l.len = n; LS.set('lesson', l); lessonStreakTick(); renderDrill(); }); lens.append(b); });
  c.append(lens);
  const steps = el('div', 'lsteps'); steps.style.gridTemplateColumns = `repeat(${lessonSteps(l).length},1fr)`;
  lessonSteps(l).forEach(s => { const x = el('div', 'lstep' + (l.done.includes(s.id) ? ' on' : '')); x.append(el('span', null, l.done.includes(s.id) ? '✓' : s.ic), el('small', null, s.t)); steps.append(x); });
  c.append(steps);
  c.append(full ? el('div', 'dres good', "✅ Bugungi dars tugadi! Bonus sifatida bitta ertak yoki qo'shiq tinglang 🎵") : btn('btn primary big', l.done.length ? 'Davom ettirish' : 'Boshlash', () => runLesson(box)));
  box.append(c);
  const sc = speakCur(), sp = btn('dpick hot', '', () => renderSpeak(box));
  sp.append(el('span', 'dic', '🚀'), el('b', null, `Tez gapirish · ${spState.done.length * 10}/300 ibora`), el('small', null, sc >= 0 ? `Bugun: ${SPK.days[sc].t}. Eng kerakli tayyor iboralar va ular bilan rolli suhbat.` : 'Hammasi tugadi! Qayta takrorlang.'));
  box.append(sp);
  const gt = gramToday(), gp = btn('dpick hot', '', () => renderGrammar(box));
  gp.append(el('span', 'dic', '📘'), el('b', null, `Grammatika kursi · ${GR.filter(grPassed).length}/${GR.length} mavzu`), el('small', null, gt ? `Bugun: ${gt.t}. O'zbekcha qoida, misollar, mashqlar va og'zaki tarjima.` : ''));
  box.append(gp);
  const vt = vidToday(), vp = btn('dpick hot', '', () => renderVideo(box));
  vp.append(el('span', 'dic', '📺'), el('b', null, 'Kunlik video va podkast'), el('small', null, vt ? `Bugun: ${vt.t}. Haqiqiy inglizcha video, keyin 3 savolga ovozli javob.` : ''));
  box.append(vp);
  const cards = [
    ['🎙', 'Audio dars (2-3 daqiqa)', "O'rgangan so'zlaringizdan dialog yoki hikoya: ikki xil ovoz, gapma-gap tarjima, takrorlab tinglash rejimi.", () => renderEpisodes(box)],
    ['⚡', 'Tez tarjima', "O'zbekcha gapni 5 soniyada inglizcha ayting. Gapni tarjima qilmasdan, to'g'ridan-to'g'ri aytishga o'rgatadi.", () => runTranslate(box, 8)],
    ['🦜', 'Soya mashqi', 'Eshiting va darhol takrorlang. Talaffuz va ravonlik uchun eng tez usul.', () => runShadow(box, shadowItems(6))],
    ['🎧', 'Tinglash', "1 daqiqalik hikoya va 2 ta savol. Bot ham har kuni ertalab yuboradi.", () => runListen(box)],
    ['🎵', "Ertak va qo'shiqlar", "Darajangizga mos sho'x ertaklar, kuy bilan qo'shiqlar va mashhur qo'shiqlar ro'yxati.", () => setRoom('fun')]
  ];
  cards.forEach(([ic, t, d, fn]) => { const b = btn('dpick', '', fn); b.append(el('span', 'dic', ic), el('b', null, t), el('small', null, d)); box.append(b); });
  refillBank();
}

/* ================= monthly speaking test ================= */
const TEST_SETS = [
  [["Tell me about yourself: your work, your city and what you do in your free time.", "O'zingiz haqingizda gapiring: ishingiz, shahringiz, bo'sh vaqtingiz."],
   ["What did you do last weekend? Tell me the whole story.", "O'tgan dam olish kunlari nima qildingiz? Batafsil gapiring."],
   ["Describe a technical problem you solved at work. What did you do step by step?", "Ishda hal qilgan texnik muammoingizni tasvirlang. Qadam-baqadam nima qildingiz?"],
   ["What are your plans for the next five years, and why?", "Keyingi besh yilga rejalaringiz qanday va nega?"],
   ["You are at the airport and your bag is lost. Talk to the airline staff.", "Aeroportdasiz, sumkangiz yo'qoldi. Aviakompaniya xodimi bilan gaplashing."]],
  [["Introduce yourself to a new foreign colleague.", "Yangi xorijlik hamkasbingizga o'zingizni tanishtiring."],
   ["Tell me about the best trip you have ever had.", "Eng yaxshi sayohatingiz haqida gapirib bering."],
   ["Explain your job to someone who knows nothing about engineering.", "Ishingizni muhandislikdan bexabar odamga tushuntiring."],
   ["Is it better to work in a big company or a small one? Give your reasons.", "Katta kompaniyada ishlash yaxshimi yoki kichigidami? Sabablarini ayting."],
   ["You booked a hotel room but they say there is no booking. What do you say?", "Mehmonxonada xona band qilgansiz, ular bron yo'q deyishyapti. Nima deysiz?"]],
  [["What does a normal working day look like for you?", "Oddiy ish kuningiz qanday o'tadi?"],
   ["Tell me about a mistake you made and what you learned from it.", "Qilgan bir xatoingiz va undan nima o'rganganingiz haqida gapiring."],
   ["Describe a project you are proud of. What was your role?", "Faxrlanadigan loyihangizni tasvirlang. Sizning rolingiz nima edi?"],
   ["How will technology change our lives in the next ten years?", "Texnologiya keyingi o'n yilda hayotimizni qanday o'zgartiradi?"],
   ["You need to ask your manager for a day off next week. Ask politely.", "Keyingi haftaga rahbaringizdan bir kunlik javob so'rashingiz kerak. Xushmuomala so'rang."]]
];
let T = null; /* running test: { set, i, answers:[{q,a,sec}] } */
const monthAgo = () => addDays(-30);
const testDue = () => !tests.length || tests[tests.length - 1].day < monthAgo();
function renderTestCard(){
  const box = $('testCard'); if (!box) return; box.innerHTML = '';
  const last = tests[tests.length - 1], prev = tests[tests.length - 2];
  if (last){
    const r = el('div', 'tres');
    r.append(el('div', 'tlv', last.level), el('div', null, `${last.day} · ${last.score}/100` + (last.wpm ? ` · ${last.wpm} so'z/daqiqa` : '')));
    if (prev){ const d = last.score - prev.score; r.append(el('div', d >= 0 ? 'good' : 'bad', (d >= 0 ? '⬆️ +' : '⬇️ ') + d + ` (o'tgan safar ${prev.level}, ${prev.score})`)); }
    box.append(r);
    if (tests.length > 1){ const h = el('div', 'thist'); tests.slice(-6).forEach(x => { const c = el('i'); c.style.height = Math.max(6, x.score * 0.5) + 'px'; c.title = x.day + ': ' + x.level + ' ' + x.score; h.append(c); }); box.append(h); }
  }
  box.append(el('p', 'note', testDue() ? "5 ta savolga ovoz bilan javob berasiz (har biriga 1 daqiqacha). Darajangiz (A1–C2), ballar va shu oy nimaga e'tibor berish kerakligi chiqadi. Har oy takrorlab, o'sishingizni ko'rasiz." : `Keyingi test: ${addDaysFrom(last.day, 30)} dan keyin. Hozir ham topshirishingiz mumkin.`));
  box.append(btn('btn primary', testDue() ? 'Testni boshlash' : 'Yana topshirish', startTest));
}
function addDaysFrom(day, n){ const d = new Date(day + 'T12:00:00'); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); }
function startTest(){
  $('sheet').classList.remove('open'); stopListen(); stopSpeaking();
  T = { set: TEST_SETS[(new Date().getMonth()) % TEST_SETS.length], i: 0, answers: [] };
  $('testSheet').classList.add('open'); testStep();
}
function testStep(){
  const box = $('testBody'); box.innerHTML = '';
  const [en, uz] = T.set[T.i];
  T.cur = T.answers[T.i] || { q: en, a: '', sec: 0 };
  box.append(el('div', 'tstep', `Savol ${T.i + 1}/${T.set.length}`), el('div', 'tq', en), el('div', 'tquz', uz));
  const ans = el('textarea'); ans.rows = 4; ans.maxLength = 1500; ans.placeholder = "Mikrofonni bosib gapiring (yoki yozing). To'xtab qolsangiz, yana bosing: davomi qo'shiladi."; ans.value = T.cur.a;
  ans.oninput = () => { T.cur.a = ans.value; };
  const mic = btn('btn primary', '🎙 Javob berish', () => {
    if (listening){ stopListen(); return; }
    mic.classList.add('on'); mic.textContent = '⏹ Tugatish';
    const ok = startListen({ lang:'en', silent:true,
      onDone: (t, c, d) => { mic.classList.remove('on'); mic.textContent = '🎙 Davom ettirish'; T.cur.a = (T.cur.a ? T.cur.a + ' ' : '') + t; T.cur.sec += +d || Math.max(2, t.split(/\s+/).length / 2); ans.value = T.cur.a; },
      onEmpty: () => { mic.classList.remove('on'); mic.textContent = '🎙 Javob berish'; status('', "Eshitmadim, yana bosing."); } });
    if (!ok){ mic.classList.remove('on'); mic.textContent = '🎙 Javob berish'; }
  });
  const row = el('div', 'trow2');
  row.append(btn('btn', '🔊', () => speakParts([{ text: en }])), mic, btn('btn', T.i + 1 < T.set.length ? 'Keyingisi →' : 'Baholash ✓', () => {
    T.cur.a = ans.value.trim();
    if (T.cur.a.split(/\s+/).filter(Boolean).length < 3){ status('', "Kamida bir-ikki gap ayting."); ans.focus(); return; }
    if (!T.cur.sec) T.cur.sec = Math.max(5, T.cur.a.split(/\s+/).length / 1.6);
    T.answers[T.i] = T.cur; T.i++;
    if (T.i < T.set.length) testStep(); else gradeTest();
  }));
  box.append(ans, row);
  speakParts([{ text: en }]);
}
async function gradeTest(){
  const box = $('testBody'); box.innerHTML = ''; box.append(el('div', 'tstep', 'Baholanmoqda… (20 soniyagacha)'));
  const nw = T.answers.reduce((a, x) => a + x.a.split(/\s+/).filter(Boolean).length, 0), secs = T.answers.reduce((a, x) => a + (x.sec || 0), 0);
  const wpm = secs >= 20 ? Math.round(nw / (secs / 60)) : 0;
  try {
    const r = parseJSON(await ai('test', { level: settings.level, answers: T.answers }), null);
    if (!r || !r.level) throw new Error('bad');
    const n = (v, a, b) => Math.max(a, Math.min(b, Math.round(+v || 0)));
    const res = { day: today(), at: Date.now(), level: String(r.level).toUpperCase().slice(0, 2), score: n(r.score, 0, 100), f: n(r.fluency, 0, 10), g: n(r.grammar, 0, 10), v: n(r.vocab, 0, 10), c: n(r.coherence, 0, 10), wpm, words: nw };
    const prev = tests[tests.length - 1];
    tests = tests.concat([res]).slice(-24); LS.set('tests', tests);
    saveMistakes((Array.isArray(r.fix) ? r.fix : []).filter(x => x && x.better).map(x => ({ said:x.said, better:String(x.better), uz:x.uz })));
    box.innerHTML = '';
    const c = el('div', 'recap');
    c.append(el('div', 'k', 'Gapirish testi natijasi'), el('div', 'tbig', res.level + ' · ' + res.score + '/100'));
    if (prev) c.append(el('div', res.score >= prev.score ? 'good' : 'bad', (res.score >= prev.score ? '⬆️ +' : '⬇️ ') + (res.score - prev.score) + ` ball (${prev.day}: ${prev.level}, ${prev.score})`));
    const bars = el('div', 'tbars');
    [['Ravonlik', res.f], ['Grammatika', res.g], ["So'z boyligi", res.v], ['Bog\'lanish', res.c]].forEach(([k, v]) => { const b = el('div', 'tbar'); b.append(el('span', null, k), el('i'), el('b', null, v + '/10')); b.querySelector('i').style.setProperty('--w', v * 10 + '%'); bars.append(b); });
    c.append(bars);
    if (wpm) c.append(el('div', 'note', `Gapirish tezligi: ${wpm} so'z/daqiqa · jami ${nw} so'z`));
    if (r.summary_uz) c.append(el('p', null, r.summary_uz));
    const list = (title, items, fn) => { items = (Array.isArray(items) ? items : []).slice(0, 4).filter(Boolean); if (!items.length) return; c.append(el('div','rh', title)); const ul = el('ul'); items.forEach(x => ul.append(fn(x))); c.append(ul); };
    list("Kuchli tomonlar", r.strengths, x => el('li', 'good', String(x)));
    list("Shu oy ustida ishlang", r.improve, x => el('li', null, String(x)));
    list("Xatolar (daftarga qo'shildi)", r.fix, x => { const li = el('li'); if (x.said) li.append(el('s', null, x.said), document.createTextNode(' → ')); li.append(el('b', null, x.better || '')); if (x.uz) li.append(el('div','tuz', x.uz)); return li; });
    if (r.next_uz) c.append(el('div', 'next', '🗓 ' + r.next_uz));
    box.append(c, btn('btn primary', 'Yopish', () => $('testSheet').classList.remove('open')));
    emote(prev && res.score > prev.score ? 'proud' : 'happy'); if (prev && res.score > prev.score) feathers(c, 12);
    speakParts([{ text: r.summary_uz || '', uz:true }]);
    T = null;
  } catch(e){
    box.innerHTML = ''; box.append(el('p', 'bad', e.code ? errText(e) : "Baholab bo'lmadi. Javoblaringiz saqlangan, qayta urinib ko'ring."), btn('btn primary', 'Qayta baholash', gradeTest));
  }
}
$('closeTest').onclick = () => { stopListen(); $('testSheet').classList.remove('open'); };
/* once a month, a gentle note in the chat */
function testNudge(){
  if (!testDue() || Object.keys(days).length < 3 || LS.get('testNudge', '') === today()) return;
  LS.set('testNudge', today());
  const m = addMsg('q', "📈 Oylik gapirish testi vaqti keldi! 5 ta savol, 5 daqiqa. Darajangizni va o'tgan oyga nisbatan o'sishingizni ko'rsataman.");
  m.append(btn('btn primary', 'Testni boshlash', startTest));
}

/* ================= start ================= */
renderTopics(); renderGoal(); renderBadge(); startTalk(false); if (!TG) setTimeout(testNudge, 1500);
if (inViewer) $('viewerNote').hidden = false;
if (TG) initTelegram();
/* ================= owner panel: AI keys (server checks ADMIN_IDS again) ================= */
const KWHY = { bad_key_format: "Kalit ko'rinishi noto'g'ri (bo'sh joy yoki o'zbekcha harf bo'lmasin)", bad_key_id: "Noma'lum kalit", forbidden: "Ruxsat yo'q", rate_limited: "Juda tez bosildi, bir daqiqadan keyin urinib ko'ring" };
const escH = (t) => String(t == null ? '' : t).replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
let lastCheck = {};
function renderKeys(keys){
  const box = $('keyRows'); box.innerHTML = '';
  keys.forEach((k) => {
    const c = lastCheck[k.label];
    const st = !k.masked ? '' : c ? c.status : k.resting ? 'rest' : '';
    const row = document.createElement('div'); row.className = 'krow';
    row.innerHTML = '<div class="kh"><span class="kdot ' + (st === 'ok' ? 'ok' : st === 'fail' ? 'fail' : st === 'rest' ? 'rest' : '') + '"></span>' + escH(k.label)
      + ' <small>' + (k.masked ? escH(k.masked) + (k.source === 'app' ? ' · ilovada kiritilgan' : ' · server sozlamasidan') : "kalit yo'q") + (k.paid ? ' · pullik' : ' · bepul') + (k.until ? ' · ⏸ ' + new Date(k.until).toLocaleTimeString([], { hour:'2-digit', minute:'2-digit' }) + ' gacha dam oladi' : '') + '</small></div>'
      + (k.note ? '<div class="note">' + escH(k.note) + '</div>' : '')
      + (c && c.status === 'fail' ? '<div class="note" style="color:var(--rose)">' + escH(c.why || 'ishlamadi') + '</div>' : '')
      + '<div class="kin"><input type="password" autocomplete="off" placeholder="Yangi kalit (' + escH(k.site) + ')"><button class="btn" data-a="save">Saqlash</button>'
      + (k.source === 'app' ? '<button class="btn" data-a="del">O\'chirish</button>' : '') + '</div>';
    const inp = row.querySelector('input');
    row.querySelectorAll('button').forEach((b) => b.onclick = async () => {
      const value = b.dataset.a === 'del' ? '' : inp.value.trim();
      if (b.dataset.a === 'save' && !value) { inp.focus(); return; }
      if (b.dataset.a === 'del' && !confirm(k.label + " kalitini o'chiraymi? Server sozlamasidagi kalit (bo'lsa) qayta ishlaydi.")) return;
      b.disabled = true;
      const out = $('checkOut'); out.hidden = false;
      if (value) out.innerHTML = '⏳ ' + escH(k.label) + ' kaliti saqlanib, tekshirilyapti…';
      try {
        const r = await api('/api/admin/keys', { id: k.id, value }); const j = await r.json(); inp.value = '';
        const c = j.check; if (c && c.status) lastCheck[k.label] = c; else delete lastCheck[k.label];
        renderKeys(j.keys);
        out.innerHTML = !value ? '<span class="good">✓ ' + escH(k.label) + " kaliti o'chirildi.</span>"
          : c && c.status === 'ok' ? '<span class="good">✅ ' + escH(k.label) + ' ishlayapti' + (c.sec ? ' (' + c.sec + ' s' + (c.model ? ', ' + escH(c.model) : '') + ')' : '') + '. Navbatga qo\'shildi.</span>'
          : c && c.status === 'fail' ? '<span style="color:var(--rose)">❌ ' + escH(k.label) + ' ishlamadi: ' + escH(c.why || '') + '</span>'
          : '✓ ' + escH(k.label) + ' kaliti saqlandi. Tekshiruv uzoq davom etdi, "Hammasini tekshirish" ni bosing.';
      }
      catch (e) {
        if (e.code === 'wrong_service') out.innerHTML = '<span style="color:var(--rose)">⚠️ Bu kalit ' + escH(k.label) + ' kalitiga o\'xshamaydi' + (e.data && e.data.looks ? ': u ' + escH(e.data.looks) + ' kaliti. Uni o\'sha qatorga kiriting.' : '. ' + escH(k.site) + ' saytidan olingan kalitni kiriting.') + ' Saqlanmadi.</span>';
        else { out.textContent = KWHY[e.code] || ('Xato: ' + e.code); }
      }
      finally { b.disabled = false; }
    });
    box.appendChild(row);
  });
}
async function initAdmin(){
  $('adminBox').hidden = false;
  try { const r = await api('/api/admin/keys'); renderKeys((await r.json()).keys); } catch (e) { $('keyRows').textContent = 'Kalitlarni olib bo\'lmadi: ' + e.code; }
  $('checkAll').onclick = async () => {
    const b = $('checkAll'), out = $('checkOut'); b.disabled = true; b.textContent = 'Tekshirilmoqda… (30 soniyagacha)'; out.hidden = true;
    try {
      const j = await (await api('/api/admin/check', {})).json();
      lastCheck = {}; (j.ai || []).forEach((a) => { lastCheck[a.label] = a; });
      const lines = (j.ai || []).filter((a) => a.status !== 'nokey').map((a) => a.status === 'ok'
        ? '<div class="good">✓ ' + escH(a.label) + ' — ' + escH(a.sec) + ' s' + (a.model ? ' · ' + escH(a.model) : '') + '</div>'
        : '<div class="bad">✗ ' + escH(a.label) + ' — ' + escH(a.why || 'ishlamadi') + '</div>');
      if (!lines.length) lines.push('<div class="bad">Hech qanday AI kaliti yo\'q. Kamida bittasini kiriting (Groq bepul).</div>');
      const v = j.voice || {};
      lines.push(v.stt ? '<div class="good">✓ Ovozni matnga aylantirish: ' + escH(v.stt) + '</div>' : '<div class="bad">✗ Ovozni tanish uchun Groq yoki OpenAI kaliti kerak</div>');
      lines.push(v.tts ? '<div class="good">✓ Jonli ovoz: ' + escH(v.tts) + '</div>' : '<div class="bad">✗ Jonli ovoz ishlamadi' + (v.groqWhy ? ' · Groq: ' + escH(v.groqWhy) : '') + (v.geminiWhy ? ' · Gemini: ' + escH(v.geminiWhy) : '') + '</div>');
      if ((j.order || []).length) lines.push('<div class="note">Navbat (eng tezi birinchi): ' + j.order.map(escH).join(' → ') + '</div>');
      out.innerHTML = lines.join(''); out.hidden = false;
      renderKeys(j.keys || []);
      serverVoice = !!v.tts;
    } catch (e) { out.innerHTML = '<div class="bad">' + escH(KWHY[e.code] || ('Tekshirib bo\'lmadi: ' + e.code)) + '</div>'; out.hidden = false; }
    finally { b.disabled = false; b.textContent = 'Hammasini tekshirish'; }
  };
}

})();
