'use strict';
/* Free English voice that runs on our own server: Piper (open source, MIT), no key and no limits.
   The Dockerfile puts the program in /opt/piper and two voices (woman: lessac, man: ryan) in /opt/piper/voices.
   ffmpeg turns the WAV into MP3 (Mini App) or OGG/Opus (Telegram voice messages).
   Short texts (words, phrases) are kept on the volume, so each one is made only once. */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const BIN = process.env.PIPER_BIN || '/opt/piper/piper';
const VOICES = process.env.PIPER_VOICES || '/opt/piper/voices';
const FFMPEG = process.env.FFMPEG_BIN || 'ffmpeg';
const VOICE_F = process.env.PIPER_VOICE_F || 'en-us-lessac-medium';
const VOICE_M = process.env.PIPER_VOICE_M || 'en-us-ryan-medium';

const exists = (f) => { try { return fs.statSync(f).isFile(); } catch (e) { return false; } };
const model = (female) => {
  const want = path.join(VOICES, (female ? VOICE_F : VOICE_M) + '.onnx');
  if (exists(want)) return want;
  const other = path.join(VOICES, (female ? VOICE_M : VOICE_F) + '.onnx');
  return exists(other) ? other : '';
};
let broken = 0; /* time until which the local voice is not tried after it failed */
const available = () => broken < Date.now() && exists(BIN) && !!model(true);
let ffOk = null;
const hasFfmpeg = () => {
  if (ffOk !== null) return ffOk;
  try { ffOk = require('node:child_process').spawnSync(FFMPEG, ['-version'], { timeout: 5000 }).status === 0; } catch (e) { ffOk = false; }
  return ffOk;
};

/* cache folder next to the database (the Railway volume) */
const dbFile = process.env.DB_PATH || (process.env.RAILWAY_VOLUME_MOUNT_PATH ? path.join(process.env.RAILWAY_VOLUME_MOUNT_PATH, 'qumri.db') : path.join(__dirname, 'data', 'qumri.db'));
const CACHE = process.env.VOICE_CACHE_DIR || path.join(path.dirname(dbFile), 'voicecache');
const CACHE_MAX = +process.env.VOICE_CACHE_MAX || 12000;
let cacheCount = -1;
function cacheGet(key) {
  try { return fs.readFileSync(path.join(CACHE, key)); } catch (e) { return null; }
}
function cachePut(key, buf) {
  try {
    if (cacheCount < 0) { fs.mkdirSync(CACHE, { recursive: true }); cacheCount = fs.readdirSync(CACHE).length; }
    fs.writeFileSync(path.join(CACHE, key), buf); cacheCount++;
    if (cacheCount > CACHE_MAX) {
      /* drop the oldest tenth */
      const all = fs.readdirSync(CACHE).map((f) => { const p = path.join(CACHE, f); return { p, t: fs.statSync(p).mtimeMs }; }).sort((a, b) => a.t - b.t);
      all.slice(0, Math.ceil(all.length / 10)).forEach((x) => { try { fs.unlinkSync(x.p); } catch (e) {} });
      cacheCount = fs.readdirSync(CACHE).length;
    }
  } catch (e) { /* no disk: just don't cache */ }
}

/* run a program, feed stdin, collect stdout */
function run(bin, args, input, ms) {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    const out = [], err = [];
    const t = setTimeout(() => { p.kill('SIGKILL'); reject(new Error('timeout')); }, ms);
    p.stdout.on('data', (d) => out.push(d));
    p.stderr.on('data', (d) => { if (err.length < 20) err.push(d); });
    p.on('error', (e) => { clearTimeout(t); reject(e); });
    p.on('close', (code) => {
      clearTimeout(t);
      if (code === 0) resolve(Buffer.concat(out));
      else reject(new Error(bin.split('/').pop() + ' exit ' + code + ': ' + Buffer.concat(err).toString().slice(0, 200)));
    });
    p.stdin.on('error', () => {});
    p.stdin.end(input);
  });
}

/* at most 2 voices are made at the same time, the rest wait */
let busy = 0; const waiting = [];
async function slot(fn) {
  if (busy >= 2) await new Promise((r) => waiting.push(r));
  busy++;
  try { return await fn(); } finally { busy--; const n = waiting.shift(); if (n) n(); }
}

const rateOf = (m) => { try { return JSON.parse(fs.readFileSync(m + '.json', 'utf8')).audio.sample_rate || 22050; } catch (e) { return 22050; } };
const rates = {};
function hiss(rate, sec) {
  const n = Math.round(rate * sec), b = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round((Math.random() * 2 - 1) * 14), i * 2); /* about -67 dB: not heard */
  return b;
}
function wav(pcm, rate) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8); h.write('fmt ', 12); h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

/* text -> audio. format: 'wav' | 'mp3' | 'opus'. speed 0.7..1.3 */
async function speak(text, female, format, speed) {
  text = String(text || '').replace(/\s+/g, ' ').trim();
  if (!text) throw new Error('empty');
  if (!available()) throw new Error('local voice not installed');
  const m = model(female);
  const sp = Math.min(1.3, Math.max(0.6, +speed || 1));
  if ((format === 'mp3' || format === 'opus') && !hasFfmpeg()) format = format === 'mp3' ? 'wav' : format;
  if (format === 'opus' && !hasFfmpeg()) throw new Error('ffmpeg missing');
  const key = crypto.createHash('sha1').update(['v4', path.basename(m), sp.toFixed(2), format, text].join('|')).digest('hex') + '.' + (format === 'opus' ? 'ogg' : format);
  const short = text.length <= 220;
  const hit = short && cacheGet(key);
  if (hit) return { buf: hit, mime: MIME[format] };
  const buf = await slot(async () => {
    try {
      const rate = rates[m] || (rates[m] = rateOf(m));
      const pcm = await run(BIN, ['--model', m, '--output_raw', '--length_scale', (1 / sp).toFixed(2), '--sentence_silence', format === 'opus' ? '0.7' : '0.35', '--quiet'], text + '\n', 60000);
      if (pcm.length < 2000) throw new Error('no audio');
      /* half a second of a very quiet hiss first (not digital silence: Bluetooth speakers and some phones stay asleep
         on pure zeros and wake only on real sound, swallowing the first word) and a little after the end */
      const w = wav(Buffer.concat([hiss(rate, 0.55), pcm, hiss(rate, 0.25)]), rate);
      if (format === 'wav') return w;
      const args = format === 'opus'
        ? ['-loglevel', 'error', '-f', 'wav', '-i', 'pipe:0', '-ac', '1', '-c:a', 'libopus', '-b:a', '32k', '-f', 'ogg', 'pipe:1']
        : ['-loglevel', 'error', '-f', 'wav', '-i', 'pipe:0', '-ac', '1', '-c:a', 'libmp3lame', '-b:a', '64k', '-f', 'mp3', 'pipe:1'];
      return await run(FFMPEG, args, w, 30000);
    } catch (e) {
      console.error('mahalliy ovoz ✗', String(e.message || e).slice(0, 200));
      if (!/timeout/.test(e.message)) broken = Date.now() + 10 * 60000;
      throw e;
    }
  });
  if (short) cachePut(key, buf);
  return { buf, mime: MIME[format] };
}
const MIME = { wav: 'audio/wav', mp3: 'audio/mpeg', opus: 'audio/ogg' };

/* at start-up: is the voice there and does it speak? */
async function selfTest() {
  if (!exists(BIN)) { console.log("Mahalliy ovoz (Piper): o'rnatilmagan"); return false; }
  try { const r = await speak('Hi there!', true, 'mp3', 1); console.log('Mahalliy ovoz (Piper): ✓ bepul, limitsiz' + (hasFfmpeg() ? '' : " (ffmpeg yo'q: faqat WAV)")); return r.buf.length > 500; }
  catch (e) { console.log('Mahalliy ovoz (Piper): ishlamadi'); return false; }
}

module.exports = { speak, available, selfTest, hasFfmpeg };
