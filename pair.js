// ============================================================
//  SHAGGY MOVIE BOT  |  DEV BY NETHUM AKASH
//  pair.js : WhatsApp bot core + web pairing router
// ============================================================
import express from 'express';
import fs from 'fs-extra';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import axios from 'axios';
import pino from 'pino';
import dotenv from 'dotenv';
import { handleSocial } from './social.js';
import { handleExtras, autoReplyFor } from './extras.js';
import { createAi, mountAiRoutes, memoryKey } from './ai.js';

dotenv.config();

// ------------------------------------------------------------
//  Baileys bindings: @dnuzi/baileys first, @hiroosy/baileys-lite as fallback
// ------------------------------------------------------------
let BaileysNS = null, BAILEYS_PKG = '';
for (const name of ['@dnuzi/baileys', '@hiroosy/baileys-lite']) {
  try { BaileysNS = await import(name); BAILEYS_PKG = name; break; }
  catch (e) { console.error(`⚠️ could not load ${name}: ${e?.message}`); }
}
if (!BaileysNS) throw new Error('No Baileys package installed. Run: npm install');
console.log(`📦 Baileys: ${BAILEYS_PKG}`);
const B = { ...(typeof BaileysNS.default === 'object' ? BaileysNS.default : {}), ...BaileysNS };
const makeWASocket = [BaileysNS.default?.default, BaileysNS.default, B.makeWASocket, B.makeWASocket?.default, B.default?.makeWASocket]
  .find(f => typeof f === 'function');
if (!makeWASocket) throw new Error(`${BAILEYS_PKG}: makeWASocket export not found`);
const DisconnectReason = B.DisconnectReason || { loggedOut: 401, restartRequired: 515 };
const { useMultiFileAuthState, Browsers, fetchLatestBaileysVersion, downloadMediaMessage, jidNormalizedUser } = B;

// ------------------------------------------------------------
//  Config
// ------------------------------------------------------------
const BOT_NAME = 'SHAGGY MOVIE BOT';
const DEV = 'NETHUM AKASH';
const LOGO = process.env.LOGO_URL || 'https://files.catbox.moe/7f7r72.jpg';
const PREFIX = process.env.PREFIX || '.';
const OWNER_ENV = String(process.env.OWNER_NUMBER || '').split(/[,\s]+/).map(s => s.replace(/\D/g, '')).filter(Boolean);

// Movie API (set MOVIE_API_KEY in .env - do not keep keys inside code)
const API_BASE = process.env.MOVIE_API_BASE || 'https://api.chamindu.site';
const API_KEY = process.env.MOVIE_API_KEY || 'chama_api_096d233022977293f2555cf47077950d';

// DubZoneLK (.dz) + channel reaction (.react) - keys live in .env
const DZ_API = process.env.DZ_API_BASE || 'https://api.laksidu.site/dubzonelk';
const DZ_KEY = process.env.DZ_API_KEY || '';
const WA_REACT_API = process.env.REACT_API_BASE || 'https://supunofc.site/api/paid/wa-react';
const REACT_KEY = process.env.REACT_API_KEY || '';

// PixelDrain fallback downloader (api.laksidu.site /pixeldrain/download?url=...) - key = PIXELDRAIN_API_KEY, else the DZ key
const PD_API = (process.env.PIXELDRAIN_API_BASE || 'https://api.laksidu.site/pixeldrain').replace(/\/+$/, '');
const PD_KEY = process.env.PIXELDRAIN_API_KEY || DZ_KEY;
const PD_RE = /pixeldrain\.com\/(?:api\/file|u)\/([\w-]+)/i;
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/+$/, '');

// MovieBox (.mb / .sendmovie fallback) - base + key live in .env (MOVIEBOX_API_BASE / MOVIEBOX_API_KEY)
const MB_API = (process.env.MOVIEBOX_API_BASE || 'https://supunofc.site/api/movie/moviebox').replace(/\/+$/, '');
const MB_KEY = process.env.MOVIEBOX_API_KEY || '';

// YouTube (.yt) + APKMody (.apk) - supunofc API. Key lives in .env (SUPUN_API_KEY), never in code.
const SUPUN_API = (process.env.SUPUN_API_BASE || 'https://supunofc.site/api').replace(/\/+$/, '');
const SUPUN_KEY = process.env.SUPUN_API_KEY || '';
// APK search path + shape verified from your snippet (query + page -> result.items). The info path below is still a guess - override in .env if needed
const APK_SEARCH_PATH = process.env.APK_SEARCH_PATH || 'search/apkmody/search';
const APK_INFO_PATH = process.env.APK_INFO_PATH || 'download/apkmody/dl';

// Shaggy API (.cine / .cinesubz + Shaggy AI) - key lives in .env (SHAGGY_API_KEY)
const SHAGGY_PROXY = (process.env.SHAGGY_API_BASE || 'https://free.shaggytech.online/api/proxy').replace(/\/+$/, '');
const SHAGGY_KEY = process.env.SHAGGY_API_KEY || 'shaggy_f35a93b9d87b4ce79e8c061a2e8805c7';

const SESS_DIR = path.resolve('./sessions');
const TMP_DIR = path.resolve('./temp');
const MIMES = { mp4: 'video/mp4', mkv: 'video/x-matroska', avi: 'video/x-msvideo', webm: 'video/webm', mp3: 'audio/mpeg', m4a: 'audio/mp4', opus: 'audio/ogg', ogg: 'audio/ogg', apk: 'application/vnd.android.package-archive', zip: 'application/zip' };
const MAX_BYTES = 1.95 * 1024 * 1024 * 1024;     // WhatsApp document limit (~2GB)
const PART_SIZE = 8 * 1024 * 1024;               // parallel download chunk
const MAX_PARTS = 16;                            // up to 16 simultaneous connections
const WAIT_TTL = 10 * 60 * 1000;
const SEASON_EP_STAGES = new Set(['cz_ep', 'dm_ep']);   // these replies may be "season episode" (e.g. 2 5)

const logger = pino({ level: 'silent' });
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

// keep-alive pools = faster repeated API calls
const web = axios.create({
  timeout: 20000,
  headers: { 'User-Agent': UA },
  httpAgent: new http.Agent({ keepAlive: true, maxSockets: 64 }),
  httpsAgent: new https.Agent({ keepAlive: true, maxSockets: 64 }),
});

// ------------------------------------------------------------
//  Small helpers
// ------------------------------------------------------------
const sleep = ms => new Promise(r => setTimeout(r, ms));
const numOf = j => String(j || '').split('@')[0].split(':')[0];
const clip = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const pad = n => String(n).padStart(2, '0');
const colomboTime = () => new Date().toLocaleString('en-GB', { timeZone: 'Asia/Colombo' });
const fmtBytes = b => {
  if (!b) return 'N/A';
  const u = ['B', 'KB', 'MB', 'GB']; const i = Math.min(3, Math.floor(Math.log(b) / Math.log(1024)));
  return `${(b / Math.pow(1024, i)).toFixed(i ? 2 : 0)} ${u[i]}`;
};
const fmtUptime = s => { const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60); return `${d ? d + 'd ' : ''}${h}h ${m}m`; };

class Sem {
  constructor(n) { this.n = n; this.q = []; }
  async acquire() { if (this.n > 0) { this.n--; return; } await new Promise(r => this.q.push(r)); }
  release() { const r = this.q.shift(); if (r) r(); else this.n++; }
}
const dlSem = new Sem(Number(process.env.MAX_PARALLEL_DL) || 2);

// tiny TTL cache (search / info results) = instant repeat searches
const cache = new Map();
async function cached(key, ttl, fn) {
  const hit = cache.get(key);
  if (hit && hit.exp > Date.now()) return hit.val;
  const val = await fn();
  cache.set(key, { val, exp: Date.now() + ttl });
  if (cache.size > 400) cache.delete(cache.keys().next().value);
  return val;
}
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);

// logo is fetched once and reused
let logoBuf = null;
(async () => {
  for (let i = 0; i < 3 && !logoBuf; i++) {
    try { logoBuf = Buffer.from((await web.get(LOGO, { responseType: 'arraybuffer', timeout: 15000 })).data); }
    catch { await sleep(1500); }
  }
})();
const logoContent = () => (logoBuf ? logoBuf : { url: LOGO });

// ------------------------------------------------------------
//  Message parsing
// ------------------------------------------------------------
function unwrap(message) {
  let m = message || {};
  for (let i = 0; i < 6; i++) {
    const inner = m.ephemeralMessage?.message || m.viewOnceMessage?.message || m.viewOnceMessageV2?.message
      || m.viewOnceMessageV2Extension?.message || m.documentWithCaptionMessage?.message || m.editedMessage?.message;
    if (!inner) break;
    m = inner;
  }
  return m;
}
function parseMsg(msg) {
  const m = unwrap(msg.message);
  let text = '', ctx;
  if (m.conversation) text = m.conversation;
  else if (m.extendedTextMessage) { text = m.extendedTextMessage.text || ''; ctx = m.extendedTextMessage.contextInfo; }
  else if (m.imageMessage) { text = m.imageMessage.caption || ''; ctx = m.imageMessage.contextInfo; }
  else if (m.videoMessage) { text = m.videoMessage.caption || ''; ctx = m.videoMessage.contextInfo; }
  else if (m.documentMessage) { text = m.documentMessage.caption || ''; ctx = m.documentMessage.contextInfo; }
  return { text: String(text).trim(), stanzaId: ctx?.stanzaId, quoted: ctx?.quotedMessage, ctx, m };
}
const textOfContent = c => {
  const m = unwrap(c || {});
  return m.conversation || m.extendedTextMessage?.text || m.imageMessage?.caption || m.videoMessage?.caption || m.documentMessage?.caption || '';
};
const MEDIA_KEYS = ['imageMessage', 'videoMessage', 'audioMessage', 'documentMessage', 'stickerMessage'];

// ------------------------------------------------------------
//  Movie sources (uses the same API paths as the original bot)
// ------------------------------------------------------------
const SOURCES = {
  cinesubz:   { label: 'CineSubz',   p: 'movie/cinesubz',    cmds: ['cinesubz', 'cs'] },
  sinhalasub: { label: 'SinhalaSub', p: 'movie/sinhalasub',  cmds: ['sinhalasub', 'ss'] },
  thenkiri:   { label: 'Thenkiri',   p: 'movie/thenkiri',    cmds: ['thenkiri', 'tk'] },
  moviesublk: { label: 'MovieSubLK', p: 'movie/moviesublk',  cmds: ['moviesublk', 'msub'] },
  baiscope:   { label: 'Baiscope',   p: 'movie/baiscope',    cmds: ['baiscope', 'bs'] },
  cineru:     { label: 'CineRU',     p: 'movie/cineru',      cmds: ['cineru', 'cru'] },
  cineverse:  { label: 'CineVerse',  p: 'movies/cineverselk', cmds: ['cineverse', 'cv'] },
  lakvision:  { label: 'LakVision',  p: 'movie/lakvision',   cmds: ['lakvision', 'lv'] },
  piratelk:   { label: 'PirateLK',   p: 'movie/piratelk',    cmds: ['piratelk', 'plk'] },
};
const ALL_SOURCES = ['cinesubz', 'sinhalasub', 'thenkiri', 'moviesublk', 'baiscope', 'cineru', 'cineverse'];
const SOURCE_BY_CMD = {};
for (const [id, s] of Object.entries(SOURCES)) s.cmds.forEach(c => { SOURCE_BY_CMD[c] = id; });

async function api(p, q, timeout = 20000) {
  const r = await web.get(`${API_BASE}/api/v1/${p}`, { params: { q, api_key: API_KEY }, timeout });
  return r.data;
}
const isSeries = it => /tv|series/i.test(String(it?.type || ''));

async function searchSource(id, query) {
  const src = SOURCES[id];
  return cached(`s:${id}:${query.toLowerCase()}`, 10 * 60 * 1000, async () => {
    const d = await api(`${src.p}/search`, query, 15000);
    if (!d?.status || !Array.isArray(d.data)) return [];
    return d.data.filter(x => x?.title && x?.link).map(x => ({ ...x, site: id }));
  });
}
function interleave(lists, max) {
  const out = [], seen = new Set();
  for (let i = 0; out.length < max; i++) {
    let any = false;
    for (const l of lists) {
      if (i < l.length) {
        any = true;
        if (!seen.has(l[i].link)) { seen.add(l[i].link); out.push(l[i]); if (out.length >= max) break; }
      }
    }
    if (!any) break;
  }
  return out;
}

// ---------- link cleanup ----------
function fixUrl(u) {
  if (!u || u === '#') return '';
  let url = String(u).trim().replace(/^Https/i, 'https');
  try {
    const x = new URL(url);
    if (/pixeldrain\.com$/.test(x.hostname)) {
      const m = x.pathname.match(/\/u\/([\w-]+)/);
      if (m) return `https://pixeldrain.com/api/file/${m[1]}?download`;
    }
    if (/(drive|docs)\.google\.com$/.test(x.hostname)) {
      const m = url.match(/(?:\/d\/|[?&]id=)([\w-]+)/);
      if (m) return `https://drive.usercontent.google.com/download?id=${m[1]}&export=download&confirm=t`;
    }
    try { x.pathname = decodeURIComponent(x.pathname); } catch { /* keep */ }
    return x.toString();
  } catch { return url; }
}
function normalizeLinks(arr) {
  return (Array.isArray(arr) ? arr : [])
    .map(d => {
      const link = fixUrl(d.link || d.url || d.download);
      const tag = d.season ? `S${pad(d.season)}E${pad(d.episode || 0)} ` : '';
      return { link, quality: d.quality || d.q || 'HD', size: d.size || '', lang: d.language || '', tag };
    })
    .filter(d => d.link.startsWith('http') && !/t\.me|telegram\./i.test(d.link));
}

// first usable download URL inside an API's JSON (skips the api's own homepage + pixeldrain "page" links)
function deepUrl(o) {
  const found = [];
  (function walk(v, k) {
    if (typeof v === 'string') {
      if (/^https?:\/\//i.test(v) && !/^https?:\/\/api\.laksidu\.site\/?$/i.test(v) && !/pixeldrain\.com\/u\//i.test(v)) found.push({ k: String(k || ''), v });
    } else if (v && typeof v === 'object') for (const [kk, vv] of Object.entries(v)) walk(vv, kk);
  })(o, '');
  return (found.find(f => /(download|direct|file|dl|stream)/i.test(f.k)) || found[0])?.v || '';
}
// 🛟 PixelDrain blocked / rate-limited -> ask the laksidu pixeldrain API for another download URL
async function pixeldrainFallback(link) {
  const id = (String(link).match(PD_RE) || [])[1];
  if (!id || !PD_KEY) return '';
  try {
    const r = await web.get(`${PD_API}/download`, { params: { url: `https://pixeldrain.com/u/${id}`, api_key: PD_KEY }, timeout: 20000 });
    if (r.data?.status === false || r.data?.success === false) return '';
    const u = fixUrl(deepUrl(r.data));
    return u.startsWith('http') && u !== link ? u : '';
  } catch (e) { console.log('pixeldrain fallback failed:', e?.message); return ''; }
}

// ---------- remote file probe + parallel download ----------
async function probeUrl(url, headers = {}) {
  const r = await web.get(url, {
    headers: { Range: 'bytes=0-0', ...headers }, responseType: 'stream', timeout: 20000,
    maxRedirects: 6, validateStatus: s => s < 400,
  });
  r.data.destroy();
  const cr = r.headers['content-range'];
  const ranges = r.status === 206 && !!cr;
  const size = ranges ? Number(String(cr).split('/')[1]) : Number(r.headers['content-length']) || 0;
  const type = String(r.headers['content-type'] || '');
  const finalUrl = r.request?.res?.responseUrl || url;
  return { size, ranges, url: finalUrl, type, html: /text\/html/i.test(type), headers };
}

async function streamDownload(url, dest, headers = {}) {
  const r = await web.get(url, { headers, responseType: 'stream', timeout: 0, maxRedirects: 6 });
  await pipeline(r.data, fs.createWriteStream(dest));
}

async function fastDownload(url, dest, info) {
  const parts = info.ranges && info.size > PART_SIZE ? Math.min(MAX_PARTS, Math.ceil(info.size / PART_SIZE)) : 1;
  if (parts <= 1) return streamDownload(url, dest, info.headers);

  const fh = await fs.promises.open(dest, 'w');
  try {
    await fh.truncate(info.size);
    const chunk = Math.ceil(info.size / parts);
    await Promise.all(Array.from({ length: parts }, async (_, i) => {
      const start = i * chunk, end = Math.min(info.size - 1, start + chunk - 1);
      let pos = start;
      for (let attempt = 0; pos <= end && attempt < 4; attempt++) {
        try {
          const r = await web.get(url, {
            headers: { Range: `bytes=${pos}-${end}`, ...(info.headers || {}) }, responseType: 'stream',
            timeout: 0, maxRedirects: 6, validateStatus: s => s === 206,
          });
          for await (const buf of r.data) { await fh.write(buf, 0, buf.length, pos); pos += buf.length; }
        } catch (e) { await sleep(800 * (attempt + 1)); }
      }
      if (pos <= end) throw new Error('part download incomplete');
    }));
  } finally { await fh.close(); }
}

// ---------- 🔎 link is an HTML page (cinesubz "zt" page etc.) -> find the real mp4/mkv inside it ----------
const FILE_URL_RE = /https?:\/\/[^\s"'<>\\)]+?\.(?:mp4|mkv|webm|avi|mov)(?:\?[^\s"'<>\\)]*)?/ig;
const absUrl = (u, base) => { try { return new URL(String(u).replace(/&amp;/g, '&').trim(), base).toString(); } catch { return ''; } };
const uniqList = a => [...new Set(a.filter(u => /^https?:\/\//i.test(u)))];

async function readPage(url, headers) {
  const r = await web.get(url, {
    headers: { Accept: 'text/html,application/xhtml+xml,*/*', ...headers }, responseType: 'stream',
    timeout: 20000, maxRedirects: 6, validateStatus: s => s < 400,
  });
  const type = String(r.headers['content-type'] || '');
  const finalUrl = r.request?.res?.responseUrl || url;
  if (!/text|html|json|xml/i.test(type)) { r.data.destroy(); return { file: finalUrl, finalUrl }; }   // it IS the file
  let html = '';
  for await (const chunk of r.data) { html += chunk.toString('utf8'); if (html.length > 1.5e6) { r.data.destroy(); break; } }
  return { html, finalUrl };
}
function scanPage(raw, base) {
  const h = String(raw).replace(/\\\//g, '/').replace(/&amp;/g, '&');
  const files = [...h.matchAll(FILE_URL_RE)].map(m => m[0]);
  for (const m of h.matchAll(/(?:src|href|data-(?:src|url|href|link|file))\s*=\s*["']([^"']+\.(?:mp4|mkv|webm)(?:\?[^"']*)?)["']/ig)) files.push(absUrl(m[1], base));
  const hosts = [...h.matchAll(/https?:\/\/[^\s"'<>\\)]+/ig)].map(m => m[0]).filter(u => /pixeldrain\.com\/(?:u|api\/file)\/|drive\.google\.com|docs\.google\.com/i.test(u));
  const jumps = [];
  for (const m of h.matchAll(/<meta[^>]+http-equiv=["']refresh["'][^>]*content=["'][^"']*url=([^"']+)["']/ig)) jumps.push(absUrl(m[1], base));
  for (const m of h.matchAll(/(?:window\.|document\.)?location(?:\.href)?\s*(?:=|\.replace\(|\.assign\()\s*["']([^"']+)["']/ig)) jumps.push(absUrl(m[1], base));
  for (const m of h.matchAll(/<a\b[^>]*?href=["']([^"']+)["'][^>]*>([\s\S]{0,160}?)<\/a>/ig)) {
    const label = m[2].replace(/<[^>]+>/g, ' ');
    if (/download|get\s*link|click here|continue|generate|fast/i.test(label) || /download|\/dl\/|\/file\//i.test(m[1])) jumps.push(absUrl(m[1], base));
  }
  return { files: uniqList(files), hosts: uniqList(hosts), jumps: uniqList(jumps).filter(u => u !== base) };
}
// follows the page (max 3 hops) and returns a probe of the first real downloadable file, or null
async function pageToFile(startUrl) {
  const queue = [{ url: startUrl, depth: 0 }], seen = new Set();
  while (queue.length && seen.size < 8) {
    const { url, depth } = queue.shift();
    if (seen.has(url)) continue;
    seen.add(url);
    let page;
    try { page = await readPage(url, { Referer: `${new URL(url).origin}/` }); }
    catch (e) { console.log('pageToFile fetch failed:', url, e?.message); continue; }
    const ref = { Referer: page.finalUrl };
    if (page.file) {
      try { const p = await probeUrl(page.file, ref); if (!p.html) return p; } catch { /* next */ }
      continue;
    }
    const sc = scanPage(page.html, page.finalUrl);
    for (const f of [...sc.files, ...sc.hosts.map(fixUrl)]) {
      try { const p = await probeUrl(f, ref); if (p && !p.html) return p; } catch { /* next candidate */ }
    }
    if (depth < 3) sc.jumps.forEach(j => queue.push({ url: j, depth: depth + 1 }));
    if (!sc.files.length && !sc.jumps.length) console.log('pageToFile: nothing usable on', page.finalUrl, '|', clip(page.html, 200));
  }
  return null;
}

// ------------------------------------------------------------
//  Per-bot state
// ------------------------------------------------------------
const sessions = new Map();     // number -> ctx
// every switch the owner can flip (WhatsApp: .setting  |  Web: /setting)
const SETTING_DEFS = [
  { key: 'ANTI_DELETE', cmd: 'antidelete', group: 'Protection', label: 'Anti Delete', desc: 'Deleted messages are sent to your own chat', def: true },
  { key: 'ANTI_EDIT', cmd: 'antiedit', group: 'Protection', label: 'Anti Edit', desc: 'Shows the original text of edited messages', def: true },
  { key: 'ANTI_CALL', cmd: 'anticall', group: 'Protection', label: 'Anti Call', desc: 'Auto-reject incoming calls', def: false },
  { key: 'ANTI_LINK', cmd: 'antilink', group: 'Protection', label: 'Anti Link (groups)', desc: 'Delete links from non-admins (bot must be group admin)', def: false },
  { key: 'AUTO_VV', cmd: 'autovv', group: 'Protection', label: 'Auto View-Once (vv)', desc: 'Every view-once photo / video / voice is sent to your own number automatically', def: true },
  { key: 'STATUS_VIEW', cmd: 'autoview', group: 'Status', label: 'Auto Status View', desc: 'Automatically view contacts\' statuses', def: true },
  { key: 'STATUS_LIKE', cmd: 'autolike', group: 'Status', label: 'Auto Status Like', desc: 'React to statuses with a random emoji', def: true },
  { key: 'WELCOME', cmd: 'welcome', group: 'Groups', label: 'Welcome / Goodbye', desc: 'Greet members who join or leave a group', def: false },
  { key: 'AUTO_READ', cmd: 'autoread', group: 'Chat', label: 'Auto Read', desc: 'Mark incoming messages as read (blue ticks)', def: false },
  { key: 'AUTO_REPLY', cmd: 'autoreply', group: 'Chat', label: 'Keyword auto replies', desc: 'Answer saved keywords (.adauto)', def: true },
  { key: 'SHAGGY_AI', cmd: 'shaggyai', group: 'Chat', label: 'Shaggy AI replies', desc: 'Reply in Sinhala when someone says "shaggy"', def: true },
  { key: 'AUTO_REACT', cmd: 'autoreact', group: 'Chat', label: 'Auto React', desc: 'React to incoming messages with a random emoji', def: false },
  { key: 'AUTO_TYPING', cmd: 'autotyping', group: 'Chat', label: 'Fake Typing', desc: 'Show "typing…" while a command runs', def: false, warn: 'Makes the number look online' },
  { key: 'AUTO_RECORDING', cmd: 'autorecording', group: 'Chat', label: 'Fake Recording', desc: 'Show "recording…" while a command runs', def: false, warn: 'Makes the number look online' },
  { key: 'PRIVATE_MODE', cmd: 'privatemode', group: 'Mode', label: 'Private Mode', desc: 'Only the owner can use the bot', def: false },
  { key: 'DL_YT', cmd: 'ytdl', group: 'Downloaders', label: 'YouTube (.yt)', desc: 'Search & download YouTube video / audio', def: true },
  { key: 'DL_MB', cmd: 'mbdl', group: 'Downloaders', label: 'MovieBox (.mb)', desc: 'Search MovieBox and get the trailer', def: true },
  { key: 'DL_CZ', cmd: 'czdl', group: 'Downloaders', label: 'CineSubz (.cz)', desc: 'Search & download CineSubz movies / TV shows', def: true },
  { key: 'DL_DM', cmd: 'dmdl', group: 'Downloaders', label: 'DinkaMovies (.dm)', desc: 'Search & download DinkaMovies movies / series', def: true },
  { key: 'DL_APK', cmd: 'apkdl', group: 'Downloaders', label: 'APK (.apk)', desc: 'Search & download APKMody apps', def: true },
  { key: 'DL_LITE', cmd: 'litedl', group: 'Downloaders', label: 'LiteAPKs (.lite)', desc: 'Search & download mod APKs from LiteAPKs', def: true },
  { key: 'DL_SONG', cmd: 'songdl', group: 'Downloaders', label: 'Songs (.song)', desc: 'Search YouTube & download songs as MP3', def: true },
  { key: 'DL_SC', cmd: 'scdl', group: 'Downloaders', label: 'SinhalaCartoons (.sc)', desc: 'Search & download cartoons / movies / episodes from SinhalaCartoons', def: true },
  { key: 'DL_CINE', cmd: 'cinedl', group: 'Downloaders', label: 'CineSubz Shaggy (.cine)', desc: 'Search & download CineSubz movies / TV with the Shaggy API', def: true },
  { key: 'DL_BOOK', cmd: 'bookdl', group: 'Downloaders', label: 'Books (.book)', desc: 'Search & download romantic books (PDF / EPUB)', def: true },
  ...Object.entries(SOURCES).map(([id, x]) => ({ key: `SRC_${id}`, cmd: `src_${id}`, group: 'Movie sources', label: x.label, desc: `Search & download from ${x.label}`, def: true })),
];
const LIKE_EMOJIS = ['❤️', '🔥', '😍', '👍', '😂', '💕', '🎉', '✨'];
// text settings (editable from WhatsApp number menu: .setting)
const DEFAULT_MOVIE_CAPTION = '🎬 *{title}* {year}\n🎞️ *Quality:* {quality}\n📊 *Size:* {size}\n🗿 *Source:* {source}';
const TEXT_DEFS = [
  { key: 'BOT_NAME', label: 'Bot name', def: '', hint: 'Menu / alive / footer wala pennana nama.' },
  { key: 'FOOTER', label: 'Message footer', def: '', hint: 'Hama bot message ekema yata thiyena footer eka.' },
  { key: 'MOVIE_FOOTER', label: 'Movie footer', def: '', hint: 'Movie file / post caption eke yata footer eka.' },
  { key: 'MOVIE_CAPTION', label: 'Movie caption', def: '', hint: 'Placeholders: {title} {year} {quality} {size} {source} {bot} {dev}' },
  { key: 'STATUS_EMOJIS', label: 'Status react emojis', def: '', hint: 'Emoji space walin wen karala denna. Eg: ❤️ 🔥 😍' },
];
const DEFAULT_SETTINGS = {
  ...Object.fromEntries(SETTING_DEFS.map(d => [d.key, d.def])),
  ...Object.fromEntries(TEXT_DEFS.map(d => [d.key, d.def])),
  MOVIE_GROUP: '', MOVIE_GROUP_NAME: '',
  AUTO_REPLIES: {},
};
const botName = ctx => ctx?.settings?.BOT_NAME || BOT_NAME;
const foot = ctx => `\n\n> ${ctx?.settings?.FOOTER || `${botName(ctx)} • DEV BY ${DEV}`}`;
const movieFoot = ctx => `\n\n> ${ctx?.settings?.MOVIE_FOOTER || ctx?.settings?.FOOTER || `${botName(ctx)} • DEV BY ${DEV}`}`;
const statusEmojis = ctx => {
  const l = String(ctx?.settings?.STATUS_EMOJIS || '').split(/[\s,]+/).filter(Boolean);
  return l.length ? l : LIKE_EMOJIS;
};
function movieCaption(ctx, meta, dl, size) {
  const v = {
    title: meta.title || 'Movie', year: meta.year ? `(${meta.year})` : '', quality: `${dl.tag || ''}${dl.quality || ''}`.trim(),
    size: fmtBytes(size), source: meta.site || 'N/A', bot: botName(ctx), dev: DEV,
  };
  const tpl = ctx.settings.MOVIE_CAPTION || DEFAULT_MOVIE_CAPTION;
  return tpl.replace(/\{(\w+)\}/g, (m, k) => (k in v ? v[k] : m)).replace(/[ \t]+\n/g, '\n').trim() + movieFoot(ctx);
}
const TOGGLES = { statusview: 'STATUS_VIEW', statuslike: 'STATUS_LIKE', private: 'PRIVATE_MODE' };
const TOGGLE_NAMES = {};
for (const d of SETTING_DEFS) { TOGGLES[d.cmd] = d.key; TOGGLE_NAMES[d.key] = d.cmd; }
const LINK_RE = /(https?:\/\/|chat\.whatsapp\.com\/|www\.)\S+/i;
const botCount = () => [...sessions.values()].filter(c => c.open).length;

const sessionDir = n => path.join(SESS_DIR, `session_${n}`);

// ---------- 🍃 MongoDB (optional): settings survive Heroku / Render restarts ----------
const MONGO_URI = process.env.MONGO_URI || '';
let mongoCol = null, authCol = null, mongoDb = null;
async function initMongo() {
  if (!MONGO_URI) { console.log('ℹ️ MONGO_URI not set - settings are saved in local files only'); return; }
  try {
    const { MongoClient } = await import('mongodb');
    const client = new MongoClient(MONGO_URI, { serverSelectionTimeoutMS: 8000 });
    await client.connect();
    const db = client.db(process.env.MONGO_DB || 'shaggy_bot');
    mongoDb = db;
    mongoCol = db.collection('settings');
    authCol = db.collection('auth');
    console.log('🍃 MongoDB connected - settings are saved in the database');
  } catch (e) { console.error('⚠️ MongoDB connect failed, using local files:', e?.message); }
}
await initMongo();
const ai = createAi({ getDb: () => mongoDb, web, apiBase: SHAGGY_PROXY, apiKey: SHAGGY_KEY, dataDir: path.join(process.cwd(), 'data', 'ai') });

// ---------- 🔐 WhatsApp login (session) backup in MongoDB ----------
// Render / Heroku / Koyeb wipe the disk on every redeploy -> without this every paired number gets logged out.
const authMtimes = new Map();      // "number/file" -> mtimeMs already uploaded
async function backupSession(number) {
  if (!authCol) return;
  try {
    const dir = sessionDir(number);
    const files = (await fs.readdir(dir)).filter(f => f.endsWith('.json') && f !== 'bot-settings.json');
    const present = new Set(files), ops = [], done = [];
    for (const f of files) {
      const st = await fs.stat(path.join(dir, f));
      if (authMtimes.get(`${number}/${f}`) === st.mtimeMs) continue;
      const data = await fs.readFile(path.join(dir, f), 'utf8');
      ops.push({ updateOne: { filter: { _id: `${number}:${f}` }, update: { $set: { number, name: f, data, updated: new Date() } }, upsert: true } });
      done.push([`${number}/${f}`, st.mtimeMs]);
    }
    const old = await authCol.find({ number }, { projection: { name: 1 } }).toArray();
    for (const d of old) if (!present.has(d.name)) { ops.push({ deleteOne: { filter: { _id: d._id } } }); authMtimes.delete(`${number}/${d.name}`); }
    if (ops.length) await authCol.bulkWrite(ops, { ordered: false });
    done.forEach(([k, m]) => authMtimes.set(k, m));
  } catch (e) { console.error(`[${number}] session backup failed:`, e?.message); }
}
async function deleteSessionBackup(number) {
  clearTimeout(pendingSave.get(number)); pendingSave.delete(number);
  if (!authCol) return;
  await authCol.deleteMany({ number }).catch(() => {});
  for (const k of [...authMtimes.keys()]) if (k.startsWith(`${number}/`)) authMtimes.delete(k);
}
const backupTimers = new Map();
function scheduleBackup(number) {          // debounced: many key files change at once
  if (!authCol || backupTimers.has(number)) return;
  backupTimers.set(number, setTimeout(() => { backupTimers.delete(number); backupSession(number); }, 5000));
}
async function restoreSessionsFromDb() {
  if (!authCol) return;
  try {
    for (const n of await authCol.distinct('number')) {
      const dir = path.join(SESS_DIR, `session_${n}`);
      if (await fs.pathExists(path.join(dir, 'creds.json'))) continue;      // disk copy survived
      const docs = await authCol.find({ number: n }).toArray();
      if (!docs.some(d => d.name === 'creds.json')) continue;
      await fs.ensureDir(dir);
      for (const d of docs) await fs.writeFile(path.join(dir, d.name), d.data);
      console.log(`♻️ session ${n} restored from MongoDB (${docs.length} files)`);
    }
  } catch (e) { console.error('session restore failed:', e?.message); }
}
async function backupAllSessions() {
  await Promise.all([...sessions.values()].filter(c => c.open).map(c => backupSession(c.number)));
}
// deploy / restart: save the latest keys before the process dies
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, async () => { await Promise.race([backupAllSessions(), sleep(6000)]); process.exit(0); });
}

async function loadSettings(n) {
  let saved = null, fromDb = false;
  if (mongoCol) {
    try { const d = await mongoCol.findOne({ _id: n }); if (d?.settings) { saved = d.settings; fromDb = true; } }
    catch (e) { console.error(`[${n}] mongo load failed:`, e?.message); }
  }
  if (!saved) { try { saved = await fs.readJson(path.join(sessionDir(n), 'bot-settings.json')); } catch { /* first run */ } }
  const settings = { ...DEFAULT_SETTINGS, ...(saved || {}) };
  if (!settings.AUTO_REPLIES || typeof settings.AUTO_REPLIES !== 'object') settings.AUTO_REPLIES = {};
  else if (settings.AUTO_REPLIES === DEFAULT_SETTINGS.AUTO_REPLIES) settings.AUTO_REPLIES = {};
  if (mongoCol && saved && !fromDb) saveSettings(n, settings);   // migrate old file settings into the database
  return settings;
}
// memory eka wahama update wenawa; DB/file write eka background eke (debounce) wenawa
const pendingSave = new Map();
function saveSettings(n, s) {
  clearTimeout(pendingSave.get(n));
  pendingSave.set(n, setTimeout(() => { pendingSave.delete(n); persistSettings(n, s).catch(e => console.error(`[${n}] save failed:`, e?.message)); }, 400));
  return Promise.resolve();
}
async function persistSettings(n, s) {
  if (mongoCol) await mongoCol.updateOne({ _id: n }, { $set: { settings: s, updated: new Date() } }, { upsert: true }).catch(e => console.error(`[${n}] mongo save failed:`, e?.message));
  await fs.pathExists(sessionDir(n)).then(ok => ok && fs.writeJson(path.join(sessionDir(n), 'bot-settings.json'), s)).catch(() => {});
}

// ------------------------------------------------------------
//  Menu
// ------------------------------------------------------------
function menuText(ctx) {
  const s = ctx.settings, on = v => (v ? '✅ ON' : '❌ OFF');
  const P = PREFIX;
  const srcLines = Object.values(SOURCES).map(x => `┃ ${P}${x.cmds[0]}  _(${x.label})_`).join('\n');
  return `╭━━━〔 🎬 *${botName(ctx)}* 🎬 〕━━━╮
┃ 👑 *Dev :* ${DEV}
┃ ⏱️ *Uptime :* ${fmtUptime(process.uptime())}
┃ 🔰 *Prefix :* ${P}
╰━━━━━━━━━━━━━━━━━━━╯

╭━━〔 🎥 *MOVIE COMMANDS* 〕
┃ ${P}movie <name>  _(all sources)_
┃ ${P}m <name>
${srcLines}
┃ ${P}dz <name>  _(DubZoneLK)_
┃ ${P}cz <name>  _(CineSubz · movies + TV)_
┃ ${P}dm <name>  _(DinkaMovies)_
┃ ${P}moviesend <group link>  _(owner · movie group set)_
┃ ${P}send <name>  _(owner · movie group ekata)_
┃ ${P}sendmovie <group link> <name>  _(owner · DZ → CineSubz → trailer)_
╰━━━━━━━━━━━━━━━

╭━━〔 📥 *DOWNLOADERS* 〕
┃ ${P}yt <name / youtube url>
┃ ${P}apk <app name>
┃ ${P}pd <pixeldrain link>
┃ ${P}song <song name>  _(MP3)_
┃ ${P}sc <cartoon / movie>  _(SinhalaCartoons)_
┃ ${P}lite <app name>  _(LiteAPKs mod apk)_
┃ ${P}book <genre>  _(romantic books · PDF/EPUB)_
┃ ${P}mb <movie name>  _(MovieBox trailer)_
╰━━━━━━━━━━━━━━━

╭━━〔 🧰 *TOOLS* 〕
┃ ${P}menu  ${P}alive  ${P}ping
┃ ${P}vv  _(reply to view-once · owner)_
┃ ${P}pair <number>  _(get a pairing code)_
┃ ${P}react <channel url> <emojis>  _(owner)_
╰━━━━━━━━━━━━━━━

╭━━〔 ⚙️ *OWNER SETTINGS* 〕
┃ ${P}setting  _(all switches + state)_
${SETTING_DEFS.filter(d => !d.key.startsWith('SRC_')).map(d => `┃ ${P}${d.cmd} on/off → ${on(s[d.key])}`).join('\n')}
┃ 🌐 _Web panel:_ /setting
╰━━━━━━━━━━━━━━━

💡 _Movie ekak search karala, awashya number ekata reply karanna._${foot(ctx)}`;
}


// ------------------------------------------------------------
//  Category menu  (.menu -> reply a number -> that category's page)
// ------------------------------------------------------------
const mBox = (title, lines) => `╭━━━〔 ${title} 〕━━━╮\n${lines.map(l => `┃ ${String(l).replace(/\n/g, '\n┃    ')}`).join('\n')}\n╰━━━━━━━━━━━━━━━━━━━╯`;
const mCmd = (c, d) => `➤ *${PREFIX}${c}*${d ? `\n_${d}_` : ''}`;
const mState = (ctx, groups) => SETTING_DEFS.filter(d => groups.includes(d.group)).map(d => `${ctx.settings[d.key] ? '✅' : '❌'} *${d.label}*\n_${PREFIX}${d.cmd} on/off_`);
const MENU_CATS = [
  { icon: '🎥', name: 'Movies & TV', sub: 'search · send · movie group', build: ctx => mBox('🎥 *MOVIES & TV*', [
    mCmd('movie <name>', 'Search every source at once'), mCmd('cine <name>', 'CineSubz (Shaggy API): movies + TV, season / episode / quality'), mCmd('m <name>', 'Short for .movie'), '',
    '*Single source*', ...Object.values(SOURCES).map(x => `➤ *${PREFIX}${x.cmds[1]}* <name>  _${x.label}_`), mCmd('dz <name>', 'DubZoneLK (movies + series)'), mCmd('cz <name>', 'CineSubz (movies + TV, season & episode)'), mCmd('dm <name>', 'DinkaMovies (movies + series)'), '',
    '*Owner · movie group*', mCmd('moviesend <group link>', 'Set your movie group'), mCmd('send <name>', 'Poster post + file straight to the group'),
    mCmd('sendmovie <link> <name>', 'DubZoneLK → CineSubz full movie, else MovieBox trailer'),
  ]) },
  { icon: '📥', name: 'Downloaders', sub: 'youtube · apk · trailers', build: ctx => mBox('📥 *DOWNLOADERS*', [
    mCmd('yt <name / link>', 'YouTube video or audio, any quality'), mCmd('apk <app name>', 'APKMody apps & games'), mCmd('mb <movie name>', 'MovieBox trailer'), mCmd('pd <pixeldrain link>', 'Pixeldrain file downloader'), mCmd('song <song name>', 'YouTube song (MP3)'), mCmd('sc <cartoon / movie>', 'SinhalaCartoons'), mCmd('lite <app name>', 'LiteAPKs mod APKs'), mCmd('book <genre>', 'Romantic books (PDF / EPUB)'),
    '', ...mState(ctx, ['Downloaders']),
  ]) },
  { icon: '🛡️', name: 'Protection', sub: 'anti delete · edit · call · link', build: ctx => mBox('🛡️ *PROTECTION*', [...mState(ctx, ['Protection', 'Groups']), '', mCmd('vv', 'Reply to a view-once message (owner)')]) },
  { icon: '📡', name: 'Status & Chat', sub: 'auto view · like · react', build: ctx => mBox('📡 *STATUS & CHAT*', [...mState(ctx, ['Status', 'Chat']), '', `💡 _Status emojis: ${PREFIX}setting → Text & Branding_`]) },
  { icon: '🧰', name: 'Tools', sub: 'alive · ping · react · panel', build: ctx => mBox('🧰 *TOOLS*', [
    mCmd('menu', 'This menu'), mCmd('shaggy …', 'Say "shaggy" + anything: Sinhala AI reply'), mCmd('pair <number>', 'Get a pairing code (link another number)'), mCmd('alive  /  ping', 'Speed + uptime'), mCmd('react <channel url> <emojis>', 'Channel reactions (owner)'), mCmd('panel', 'Get a web panel login key (owner)'),
  ]) },
  { icon: '🧩', name: 'Extras', sub: 'ai · sticker · qr · calc · tools', build: ctx => mBox('🧩 *EXTRAS*', [
    mCmd('ai <question>', 'Ask the AI (Sinhala when you say "Hey Shaggy …")'), mCmd('sticker  /  toimg', 'Reply to an image / sticker'), mCmd('qr <text>  /  short <url>', 'QR code · short link'), mCmd('calc <sum>  /  weather <city>', 'Calculator · weather'),
    mCmd('ytmp3 / ytmp4 / yts', 'YouTube audio · video · search'), mCmd('tt2 / ttsearch', 'TikTok'), mCmd('gdl <drive link>', 'Google Drive download'),
    mCmd('jid / owner / groupinfo / tagall', 'Chat tools (tagall: admins)'), mCmd('adauto key|reply', 'Keyword auto replies (owner)'), mCmd('set', 'Quick settings (owner)'), mCmd('restart / reset / stop', 'Bot control (owner)'),
    `🧠 *AI manager:* ${PUBLIC_URL ? `${PUBLIC_URL}/ai` : '/ai'}`,
  ]) },
  { icon: '⚙️', name: 'Settings', sub: 'number menu · web panel', build: ctx => mBox('⚙️ *SETTINGS (owner)*', [
    mCmd('setting', 'Number-reply menu: switches + bot name, footers, caption'), '', ...mState(ctx, ['Mode']), '',
    `🌐 *Web panel:* ${PUBLIC_URL ? `${PUBLIC_URL}/setting` : '/setting'}`, `🔐 _Login key comes to your WhatsApp (${PREFIX}panel)_`,
  ]) },
  { icon: '📜', name: 'Full command list', sub: 'everything in one message', build: ctx => menuText(ctx) },
];
function menuMain(ctx) {
  const on = SETTING_DEFS.filter(d => ctx.settings[d.key]).length;
  let t = `╭━━━━〔 🎬 *${botName(ctx)}* 🎬 〕━━━━╮\n┃ 👑 *Dev :* ${DEV}\n┃ ⏱️ *Uptime :* ${fmtUptime(process.uptime())}\n┃ 🔰 *Prefix :* ${PREFIX}\n┃ 🎛️ *Switches :* ${on}/${SETTING_DEFS.length} ON\n╰━━━━━━━━━━━━━━━━━━━━╯\n\n`;
  t += `╭━━〔 📂 *MENU CATEGORIES* 〕\n`;
  MENU_CATS.forEach((c, i) => { t += `┃ *${pad(i + 1)}* ➜ ${c.icon} *${c.name}*\n┃      _${c.sub}_\n`; });
  t += `╰━━━━━━━━━━━━━━━━━━━━\n\n🔢 *Reply with a number* to open a category\n💡 _Movie ekak: ${PREFIX}movie <name>_${foot(ctx)}`;
  return t;
}
async function sendMenuMain(ctx, chat, quoted) {
  const { sock } = ctx;
  const text = menuMain(ctx);
  const sent = await sock.sendMessage(chat, { image: logoContent(), caption: text }, { quoted }).catch(() => sock.sendMessage(chat, { text }, { quoted }));
  if (sent?.key?.id) addWait(ctx, chat, sent.key.id, 'menu', {});
  return sent;
}
async function handleMenuPick(ctx, chat, msg, w, n) {
  const { sock } = ctx;
  w.exp = Date.now() + WAIT_TTL;
  if (n === 0) return sendMenuMain(ctx, chat, msg);
  const cat = MENU_CATS[n - 1];
  if (!cat) return sock.sendMessage(chat, { text: `❌ 0 - ${MENU_CATS.length} athara number ekak denna.` }, { quoted: msg });
  await sock.sendMessage(chat, { react: { text: cat.icon, key: msg.key } }).catch(() => {});
  const sent = await sock.sendMessage(chat, { text: `${cat.build(ctx)}\n\n↩️ *0* = main menu  •  *1-${MENU_CATS.length}* = wena category${n === MENU_CATS.length ? '' : foot(ctx)}` }, { quoted: msg });
  if (sent?.key?.id) addWait(ctx, chat, sent.key.id, 'menu', {});
}

// ---------- ⚡ sent-file cache: a movie uploaded once is re-sent INSTANTLY (forward, no re-upload) ----------
const SENT_FILE = path.join(SESS_DIR, '_sent-cache.json');
const sentCache = new Map();   // link -> { key, message }
const BJ = B.BufferJSON;
(async () => {
  try {
    if (!BJ) return;
    const raw = JSON.parse(await fs.readFile(SENT_FILE, 'utf8'), BJ.reviver);
    for (const [k, v] of Object.entries(raw)) sentCache.set(k, v);
  } catch { /* first run */ }
})();
let saveTimer = null;
function persistSent() {
  if (!BJ) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    fs.ensureDir(SESS_DIR).then(() => fs.writeFile(SENT_FILE, JSON.stringify(Object.fromEntries(sentCache), BJ.replacer))).catch(() => {});
  }, 3000);
}
function rememberSent(link, sent) {
  if (!sent?.message) return;
  sentCache.set(link, { key: sent.key, message: sent.message });
  if (sentCache.size > 300) sentCache.delete(sentCache.keys().next().value);
  persistSent();
}

// ------------------------------------------------------------
//  Movie flow  (search -> [episodes] -> quality -> file)
// ------------------------------------------------------------
function addWait(ctx, chat, id, stage, data) {
  ctx.waiting.set(id, { chat, stage, data, exp: Date.now() + WAIT_TTL });
  ctx.lastWait.set(chat, id);
}

async function sendRich(ctx, chat, image, caption, quoted) {
  const { sock } = ctx;
  if (image) {
    try { return await sock.sendMessage(chat, { image: typeof image === 'string' ? { url: image } : image, caption }, { quoted }); }
    catch { /* fall through to text */ }
  }
  return sock.sendMessage(chat, { text: caption }, { quoted });
}

async function cmdMovie(ctx, chat, msg, query, sourceIds, dest = null) {
  const { sock } = ctx;
  if (!query) {
    return sock.sendMessage(chat, { text: `🎬 *Movie / TV nama denna!*\n\nEg: ${PREFIX}movie Avatar\n    ${PREFIX}m Vikings${foot(ctx)}` }, { quoted: msg });
  }
  sourceIds = sourceIds.filter(id => ctx.settings[`SRC_${id}`] !== false);
  if (!sourceIds.length) return sock.sendMessage(chat, { text: `🚫 Me source eka owner disable karala thiyenne.${foot(ctx)}` }, { quoted: msg });
  await sock.sendMessage(chat, { react: { text: '🔍', key: msg.key } }).catch(() => {});

  const settled = await Promise.allSettled(sourceIds.map(id => withTimeout(searchSource(id, query), 18000)));
  const lists = settled.map(r => (r.status === 'fulfilled' ? r.value : []));
  const results = interleave(lists, 20);

  if (!results.length) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    return sock.sendMessage(chat, { text: `❌ *No results* for _${query}_\n\n💡 Spelling balanna / English nama danna.${foot(ctx)}` }, { quoted: msg });
  }

  let t = `🎬 *SEARCH RESULTS*\n🔎 _${clip(query, 40)}_  •  ${results.length} found\n${dest ? `📤 *Send to:* ${dest.name}\n` : ''}\n`;
  results.forEach((it, i) => {
    t += `*${pad(i + 1)}* ➜ ${isSeries(it) ? '📺' : '🎥'} ${clip(it.title, 44)}${it.year ? ` (${it.year})` : ''}\n`;
    t += `      ↳ _${SOURCES[it.site].label}_${it.imdb ? ` • ⭐ ${it.imdb}` : ''}\n`;
  });
  t += `\n🔢 *Reply with a number*${foot(ctx)}`;

  const sent = await sendRich(ctx, chat, results[0].image || logoContent(), t, msg);
  addWait(ctx, chat, sent.key.id, 'search', { results, dest });
}

async function handlePick(ctx, chat, msg, w, idx) {
  const { sock } = ctx;
  const quoted = msg;
  if (w.stage === 'settings') return handleSettingsPick(ctx, chat, msg, w, idx);
  if (w.stage === 'menu') return handleMenuPick(ctx, chat, msg, w, idx + 1);
  if (w.stage.startsWith('dz_')) return handleDz(ctx, chat, msg, w, idx);
  if (w.stage.startsWith('yt_')) return handleYt(ctx, chat, msg, w, idx);
  if (w.stage.startsWith('mb_')) return handleMb(ctx, chat, msg, w, idx);
  if (w.stage.startsWith('apk_')) return handleApk(ctx, chat, msg, w, idx);
  if (w.stage.startsWith('dm_')) return handleDm(ctx, chat, msg, w, idx);
  if (w.stage.startsWith('cz_')) return handleCz(ctx, chat, msg, w, idx);
  if (w.stage.startsWith('bk_')) return handleBook(ctx, chat, msg, w, idx);
  if (w.stage.startsWith('sc_')) return handleSC(ctx, chat, msg, w, idx);
  if (w.stage.startsWith('song_')) return handleSong(ctx, chat, msg, w, idx);
  const list = w.stage === 'search' ? w.data.results : w.stage === 'episodes' ? w.data.episodes : w.data.links;
  if (!(idx >= 0 && idx < list.length)) {
    return sock.sendMessage(chat, { text: `❌ 1 - ${list.length} athara number ekak denna.` }, { quoted });
  }
  await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});

  try {
    // ---------- 1) a search result was chosen ----------
    if (w.stage === 'search') {
      const item = list[idx];
      const src = SOURCES[item.site];

      if (isSeries(item) && src.p.startsWith('movie/')) {
        const d = await cached(`tv:${item.link}`, 15 * 60 * 1000, () => api(`${src.p}/tv/info`, item.link));
        const info = d?.data;
        const eps = (info?.episodes || []).map((e, i) => ({
          name: e.episode_name || e.name || `Episode ${i + 1}`,
          url: e.episode_url || e.url || e.link,
        })).filter(e => e.url);
        if (eps.length) {
          let t = `📺 *${info.title || item.title}*\n⭐ ${info.rating || info.imdb || 'N/A'}  •  📅 ${info.year || 'N/A'}\n🎭 ${(info.genres || []).join(', ') || 'N/A'}\n\n*📂 EPISODES (${eps.length})*\n`;
          eps.slice(0, 80).forEach((e, i) => { t += `*${pad(i + 1)}* ➜ ${clip(e.name, 40)}\n`; });
          if (eps.length > 80) t += `_...tawath ${eps.length - 80}k thiyenawa_\n`;
          t += `\n🔢 *Episode number ekata reply karanna*${foot(ctx)}`;
          const sent = await sendRich(ctx, chat, info.image || item.image || logoContent(), t, quoted);
          addWait(ctx, chat, sent.key.id, 'episodes', { episodes: eps, site: item.site, title: info.title || item.title, poster: info.image || item.image, dest: w.data.dest });
          return;
        }
      }

      const d = await cached(`i:${item.link}`, 15 * 60 * 1000, () => api(`${src.p}/infodl`, item.link));
      const info = d?.data;
      if (!info) throw new Error('Details hamu unee naha.');
      const links = normalizeLinks(info.downloads);
      if (!links.length) throw new Error('Download links hamu unee naha.');
      return showLinks(ctx, chat, quoted, {
        title: info.title || item.title, year: info.year || item.year,
        imdb: info.imdb || info.rating || item.imdb, poster: info.image || item.image,
        genres: (info.genres || info.tags || []).join?.(', ') || '', story: info.story, site: src.label,
        duration: info.duration, lang: info.language,
      }, links, w.data.dest);
    }

    // ---------- 2) an episode was chosen ----------
    if (w.stage === 'episodes') {
      const ep = list[idx];
      const src = SOURCES[w.data.site];
      const d = await cached(`ep:${ep.url}`, 15 * 60 * 1000, () => api(`${src.p}/tv/dl`, ep.url));
      const links = normalizeLinks(d?.data);
      if (!links.length) throw new Error('Me episode ekata links hamu unee naha.');
      return showLinks(ctx, chat, quoted, { title: `${w.data.title} - ${ep.name}`, poster: w.data.poster, site: src.label }, links, w.data.dest);
    }

    // ---------- 3) a quality was chosen -> send the file ----------
    if (w.stage === 'links') {
      return sendFile(ctx, chat, quoted, w.data.meta, list[idx], w.data.dest);
    }
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await sock.sendMessage(chat, { text: `❌ *Error:* ${clip(e.message, 200)}${foot(ctx)}` }, { quoted });
  }
}

async function showLinks(ctx, chat, quoted, meta, links, dest = null) {
  const { sock } = ctx;
  let t = `🎬 *${meta.title}*${meta.year ? ` (${meta.year})` : ''}\n`;
  if (meta.imdb) t += `⭐ *IMDb:* ${meta.imdb}\n`;
  if (meta.genres) t += `🎭 *Genres:* ${clip(meta.genres, 60)}\n`;
  if (meta.duration) t += `⏳ *Duration:* ${meta.duration}\n`;
  if (meta.lang) t += `🗣️ *Lang:* ${meta.lang}\n`;
  t += `🗿 *Source:* ${meta.site}\n`;
  if (dest) t += `📤 *Send to:* ${dest.name}\n`;
  if (meta.story) t += `\n📖 _${clip(meta.story, 220)}_\n`;
  t += `\n*📥 SELECT QUALITY (${links.length})*\n`;
  links.slice(0, 40).forEach((d, i) => {
    const ic = /1080|2160|4k/i.test(d.quality) ? '🔥' : /720/.test(d.quality) ? '💎' : '📱';
    t += `*${pad(i + 1)}* ➜ ${ic} ${d.tag}${d.quality}${d.size ? ` 💾 ${d.size}` : ''}\n`;
  });
  t += `\n🔢 *Reply with a number*${foot(ctx)}`;
  const shown = links.slice(0, 40);
  const sent = await sendRich(ctx, chat, meta.poster || logoContent(), t, quoted);
  addWait(ctx, chat, sent.key.id, 'links', { meta, links: shown, dest });
  await sock.sendMessage(chat, { react: { text: '✅', key: quoted.key } }).catch(() => {});
}

// ------------------------------------------------------------
//  .dz  DubZoneLK  (search -> [episode] -> link -> file)
// ------------------------------------------------------------
const dzGet = async (p, params) => {
  const r = await web.get(`${DZ_API}/${p}`, { params: { ...params, api_key: DZ_KEY }, timeout: 25000 });
  if (!r.data?.status) throw new Error('DubZone API failed');
  return r.data;
};

async function cmdDz(ctx, chat, msg, query) {
  const { sock } = ctx;
  if (!DZ_KEY) return sock.sendMessage(chat, { text: `❌ DZ_API_KEY .env eke set karala ne.${foot(ctx)}` }, { quoted: msg });
  if (!query) return sock.sendMessage(chat, { text: `❌ *Usage:* ${PREFIX}dz <name>\n\n📝 *Example:*\n${PREFIX}dz heirs${foot(ctx)}` }, { quoted: msg });
  await sock.sendMessage(chat, { react: { text: '🔍', key: msg.key } }).catch(() => {});
  try {
    const res = await cached(`dz:${query.toLowerCase()}`, 10 * 60 * 1000, async () => {
      const r = await web.get(`${DZ_API}/search`, { params: { q: query, query, type: 'all', api_key: DZ_KEY }, timeout: 20000 });
      return r.data;
    });
    const results = (res?.status && Array.isArray(res.results)) ? res.results.slice(0, 10) : [];
    if (!results.length) return sock.sendMessage(chat, { text: `❌ *No results for:* ${query}${foot(ctx)}` }, { quoted: msg });
    let t = `🎬 *DUBZONELK SEARCH*\n📋 « ${query} »\n\n`;
    results.forEach((it, i) => { t += `*${pad(i + 1)}* ➜ ${clip(it.title, 45)}\n      📅 ${it.year || 'N/A'} • 🎞 ${it.type || 'N/A'}\n`; });
    t += `\n🔢 *Reply with a number*${foot(ctx)}`;
    const sent = await sendRich(ctx, chat, results[0].poster, t, msg);
    addWait(ctx, chat, sent.key.id, 'dz_search', { results });
  } catch (e) {
    await sock.sendMessage(chat, { text: `❌ *API Error:* ${clip(e.message, 150)}${foot(ctx)}` }, { quoted: msg });
  }
}

function dzLinks(arr) {
  return (Array.isArray(arr) ? arr : [])
    .map(l => ({ link: fixUrl(l.url || l.link), quality: l.quality || 'HD', size: l.size || '', server: l.server || '', tag: '' }))
    .filter(l => l.link.startsWith('http'));
}

async function showDzLinks(ctx, chat, quoted, meta, links, locked = []) {
  const { sock } = ctx;
  let t = `🎬 *${meta.title}*${meta.year ? ` (${meta.year})` : ''}\n`;
  if (meta.sub) t += `${meta.sub}\n`;
  t += `🗿 *Source:* DubZoneLK\n\n*📥 SELECT QUALITY (${links.length})*\n`;
  links.slice(0, 30).forEach((d, i) => { t += `*${pad(i + 1)}* ➜ ✅ ${d.quality}${d.size ? ` 💾 ${d.size}` : ''}${d.server ? ` (${d.server})` : ''}\n`; });
  (locked || []).forEach(l => { t += `🔒 ${l.quality}${l.size ? ` 💾 ${l.size}` : ''} _(Premium)_\n`; });
  t += `\n🔢 *Reply with a number*${foot(ctx)}`;
  const sent = await sendRich(ctx, chat, meta.poster || logoContent(), t, quoted);
  addWait(ctx, chat, sent.key.id, 'dz_links', { meta, links: links.slice(0, 30) });
  await sock.sendMessage(chat, { react: { text: '✅', key: quoted.key } }).catch(() => {});
}

async function handleDz(ctx, chat, msg, w, idx) {
  const { sock } = ctx;
  const quoted = msg;
  const bad = n => sock.sendMessage(chat, { text: `❌ 1 - ${n} athara number ekak denna.` }, { quoted });
  try {
    // 1) search result chosen
    if (w.stage === 'dz_search') {
      const list = w.data.results;
      if (!(idx >= 0 && idx < list.length)) return bad(list.length);
      await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
      const item = list[idx];
      const isMovie = String(item.type).toLowerCase() === 'movie';
      const d = (await dzGet(isMovie ? 'info' : 'tvshow', { url: item.url })).data;
      if (!d) throw new Error('Details hamu unee naha.');
      if (d.type === 'movie' || isMovie) {
        const links = dzLinks(d.download_links);
        if (!links.length) throw new Error('Download links hamu unee naha.');
        return showDzLinks(ctx, chat, quoted, {
          title: d.imdb_title || item.title, year: d.year || item.year, poster: d.poster || item.poster,
          sub: `⭐ ${d.imdb_rating || 'N/A'}  •  ⏱ ${d.runtime || 'N/A'}  •  🎭 ${(d.genres || []).join(', ') || 'N/A'}`,
        }, links, d.locked_qualities);
      }
      const t = `📺 *${d.imdb_title || item.title}* (${d.year || item.year || 'N/A'})\n⭐ ${d.imdb_rating || 'N/A'}  •  🎭 ${(d.genres || []).join(', ') || 'N/A'}\n\n📖 _${clip(d.description, 250)}_\n\n🔢 *Episode number ekata reply karanna (e.g. 1)*${foot(ctx)}`;
      const sent = await sendRich(ctx, chat, d.poster || item.poster || logoContent(), t, quoted);
      return addWait(ctx, chat, sent.key.id, 'dz_ep', { show: d, item });
    }

    // 2) episode number typed
    if (w.stage === 'dz_ep') {
      const num = idx + 1;
      if (num < 1) return bad(999);
      await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
      const ep = (await dzGet('episode', { url: w.data.show.url || w.data.item.url, ep: num, episode: num })).data;
      const links = dzLinks(ep?.download_links);
      if (!links.length) throw new Error(`Episode ${num} ekata links hamu unee naha.`);
      return showDzLinks(ctx, chat, quoted, {
        title: ep.series || w.data.show.imdb_title, poster: ep.poster || w.data.show.poster,
        sub: `🎞 *Episode:* ${ep.episode || num}${ep.code ? ` (${ep.code})` : ''}`,
      }, links);
    }

    // 3) quality chosen -> mega = link only, direct = download + send as document
    if (w.stage === 'dz_links') {
      const list = w.data.links;
      if (!(idx >= 0 && idx < list.length)) return bad(list.length);
      const dl = list[idx];
      if (/mega\.nz/i.test(dl.link)) {
        return sock.sendMessage(chat, { text: `✅ *Download Link Ready!*\n\n🎬 *${w.data.meta.title}*\n🎥 *Quality:* ${dl.quality}\n💾 *Size:* ${dl.size || 'N/A'}\n\n🔗 ${dl.link}\n\n💡 _Mega links must be opened in a browser._${foot(ctx)}` }, { quoted });
      }
      await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
      return sendFile(ctx, chat, quoted, { ...w.data.meta, site: 'DubZoneLK' }, dl);
    }
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await sock.sendMessage(chat, { text: `❌ *Error:* ${clip(e.message, 200)}${foot(ctx)}` }, { quoted });
  }
}

// ------------------------------------------------------------
//  .react <channel url> <emojis>
// ------------------------------------------------------------
async function cmdReact(ctx, chat, msg, args) {
  const { sock } = ctx;
  const say = t => sock.sendMessage(chat, { text: t + foot(ctx) }, { quoted: msg });
  const url = args[0];
  const emojis = args.slice(1).join('') || '❤️';
  if (!url || !/whatsapp\.com\/channel\//i.test(url)) {
    return say(`❌ *Usage:* ${PREFIX}react <channel_url> <emojis>\n\n📝 *Example:*\n${PREFIX}react https://whatsapp.com/channel/0029Vb76Ri8JkK7GrUmDbp1x/574 ❤️,🔥`);
  }
  if (!REACT_KEY) return say('❌ REACT_API_KEY .env eke set karala ne.');
  await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
  try {
    const { data: res } = await web.get(WA_REACT_API, { params: { url, emojis, apikey: REACT_KEY }, timeout: 30000 });
    if (res?.success && res.result?.ok) {
      await sock.sendMessage(chat, { react: { text: '✅', key: msg.key } }).catch(() => {});
      return say(`✅ *Reactions Sent Successfully!*\n\n🔗 *URL:* ${url}\n💖 *Emojis:* ${emojis}`);
    }
    await sock.sendMessage(chat, { react: { text: '⚠️', key: msg.key } }).catch(() => {});
    return say(`⚠️ *Reaction Failed!*\n\n🔗 *URL:* ${url}\n❌ *Reason:* API returned HTTP ${res?.result?.http || 400}. (Check if the channel is public or the URL is valid)`);
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    return say(`❌ *API Error:* ${clip(e.message, 150)}`);
  }
}

async function sendFile(ctx, chat, quoted, meta, dl, dest = null) {
  const { sock } = ctx;
  const target = dest?.jid || chat;                 // movie group (.send) or the same chat (normal flow)
  const opt = dest ? {} : { quoted };               // a message from another chat can't be quoted inside the group
  const react = e => sock.sendMessage(chat, { react: { text: e, key: quoted.key } }).catch(() => {});
  const say = text => sock.sendMessage(chat, { text: text + foot(ctx) }, { quoted });

  // 🖼️ movie post (poster + details): goes to the group right before the file
  const postFirst = async () => {
    if (!dest) return;
    let t = `🎬 *${meta.title}*${meta.year ? ` (${meta.year})` : ''}\n`;
    if (meta.imdb) t += `⭐ *IMDb:* ${meta.imdb}\n`;
    if (meta.genres) t += `🎭 *Genres:* ${clip(meta.genres, 60)}\n`;
    if (meta.duration) t += `⏳ *Duration:* ${meta.duration}\n`;
    if (meta.lang) t += `🗣️ *Lang:* ${meta.lang}\n`;
    t += `🗿 *Source:* ${meta.site || 'N/A'}\n`;
    if (meta.story) t += `\n📖 _${clip(meta.story, 300)}_\n`;
    t = t.trimEnd() + movieFoot(ctx);
    await sendRich(ctx, target, meta.poster || logoContent(), t, undefined);
  };
  const finished = async () => {
    await react('✅');
    if (dest) await say(`✅ *Sent to movie group*\n\n📤 ${dest.name}\n🎬 ${clip(meta.title, 50)}\n🎞️ ${dl.tag}${dl.quality}`);
  };

  // ⚡ already uploaded before? forward it instantly (few seconds, no download/upload)
  const hitSent = sentCache.get(dl.link);
  if (hitSent) {
    try {
      await postFirst();
      await sock.sendMessage(target, { forward: hitSent }, opt);
      return finished();
    } catch { sentCache.delete(dl.link); /* expired on WhatsApp servers -> normal path */ }
  }

  let probe = null;
  try { probe = await probeUrl(dl.link); } catch { /* handled below */ }
  if ((!probe || probe.html) && PD_RE.test(dl.link)) {            // 🛟 PixelDrain failed -> laksidu API
    const alt = await pixeldrainFallback(dl.link);
    if (alt) { try { const p2 = await probeUrl(alt); if (p2 && !p2.html) probe = p2; } catch { /* still failing */ } }
  }
  if (!probe || probe.html) {                                      // some hosts want a Referer
    try { const p = await probeUrl(dl.link, { Referer: `${new URL(dl.link).origin}/` }); if (p && !p.html) probe = p; } catch { /* next */ }
  }
  if (!probe || probe.html) {                                      // 🔎 link is a page (cinesubz zt page...) -> open it, find the mp4, download that
    for (const u of [...new Set([dl.link, dl.raw].filter(Boolean))]) {
      const found = await pageToFile(u).catch(e => { console.log('pageToFile error:', e?.message); return null; });
      if (found) { probe = found; break; }
    }
  }
  if (!probe || probe.html) {
    await react('⚠️');
    return say(`⚠️ *Direct file ekak hamu unee naha*\n\n_Me link eka browser ekakin download karanna:_\n🔗 ${dl.link}`);
  }
  if (probe.size && probe.size > MAX_BYTES) {
    await react('⚠️');
    return say(`⚠️ *FILE TOO LARGE*\n\n📊 *Size:* ${fmtBytes(probe.size)}\n❌ *Limit:* 2 GB\n\n_Direct link eken download karanna:_\n🔗 ${dl.link}`);
  }

  const o = meta.file || {};                          // optional overrides (YouTube / APK)
  const m = (probe.url.split('?')[0].match(/\.(mkv|mp4|avi|webm)$/i) || [])[1];
  const ext = String(o.ext || m || 'mp4').toLowerCase();
  const mime = o.mime || MIMES[ext] || 'application/octet-stream';
  const base = String(meta.title || 'Movie').replace(/[\\/:*?"<>|]/g, '').trim();
  const fileName = o.name || `${base}${meta.year ? ` (${meta.year})` : ''} [${dl.tag}${dl.quality}].${ext}`.replace(/\s+/g, ' ');
  const size = probe.size || 0;

  say(`📥 *DOWNLOADING*${dest ? ` → ${dest.name}` : ''}\n\n🎬 ${clip(base, 50)}\n🎞️ ${dl.tag}${dl.quality}\n📊 ${size ? fmtBytes(size) : 'unknown size'}\n⚡ _${probe.ranges && size > PART_SIZE ? 'Turbo mode (parallel)' : 'Normal mode'}_\n\n_Poddak inna..._`);
  react('📥');

  const tmp = path.join(TMP_DIR, `${Date.now()}_${crypto.randomBytes(3).toString('hex')}.${ext}`);
  await fs.ensureDir(TMP_DIR);
  await dlSem.acquire();
  try {
    try { await fastDownload(probe.url, tmp, probe); }
    catch (e) {                                                   // PixelDrain limit hit mid-download -> retry via the API once
      const alt = PD_RE.test(dl.link) ? await pixeldrainFallback(dl.link) : '';
      if (!alt || alt === probe.url) throw e;
      const p2 = await probeUrl(alt);
      if (p2.html) throw e;
      probe = p2;
      await fs.remove(tmp).catch(() => {});
      await fastDownload(probe.url, tmp, probe);
    }
    react('📤');
    const real = probe.size || (await fs.stat(tmp)).size;
    await postFirst();
    let sent;
    if (o.asAudio) {                                   // playable music message (+ small info text)
      sent = await sock.sendMessage(target, { audio: { stream: fs.createReadStream(tmp) }, mimetype: mime, fileName, ptt: false }, opt);
      if (o.caption) await sock.sendMessage(target, { text: o.caption(real) + foot(ctx) }, opt).catch(() => {});
    } else sent = await sock.sendMessage(target, {
      document: { stream: fs.createReadStream(tmp) },
      mimetype: mime,
      fileName,
      caption: o.caption ? o.caption(real) + (dest ? movieFoot(ctx) : foot(ctx)) : movieCaption(ctx, meta, dl, real),
    }, opt);
    rememberSent(dl.link, sent);
    await finished();
  } catch (e) {
    await react('❌');
    await say(`❌ *UPLOAD FAILED*\n_${clip(e.message, 150)}_\n\n🔗 *Direct link:*\n${dl.link}`);
  } finally {
    dlSem.release();
    fs.remove(tmp).catch(() => {});
  }
}

// ------------------------------------------------------------
//  Anti-delete / Anti-edit / Status / vv
// ------------------------------------------------------------
function cacheMsg(ctx, msg) {
  if (!msg.key?.id) return;
  const entry = { msg, text: parseMsg(msg).text, ts: Date.now() };
  ctx.msgs.set(`${msg.key.remoteJid}:${msg.key.id}`, entry);
  ctx.msgs.set(`*:${msg.key.id}`, entry);                // id-only index: chat jid can be @lid in one event and @s.whatsapp.net in another
  if (ctx.msgs.size > 10000) { let n = 1000; for (const k of ctx.msgs.keys()) { ctx.msgs.delete(k); if (--n <= 0) break; } }
}
const findCached = (ctx, id, ...chats) => {
  for (const c of chats) { const h = c && ctx.msgs.get(`${c}:${id}`); if (h) return h; }
  return id ? ctx.msgs.get(`*:${id}`) : undefined;
};
const whoIs = (key, fallbackJid) => numOf(key?.participantAlt || key?.participant || key?.remoteJidAlt || fallbackJid);

async function onRevoke(ctx, msg, pm) {
  if (!ctx.settings.ANTI_DELETE || msg.key.fromMe) return;
  const { sock } = ctx;
  const chat = msg.key.remoteJid;
  const id = pm.key?.id;
  const hit = findCached(ctx, id, chat, pm.key?.remoteJid);
  if (!hit || hit.msg.key.fromMe) return;

  const own = jidNormalizedUser(sock.user.id);
  const isGrp = chat.endsWith('@g.us');
  const inner = unwrap(hit.msg.message);
  const type = Object.keys(inner).find(k => k !== 'messageContextInfo') || 'text';
  let chatName = 'Private chat';
  if (isGrp) { try { chatName = (await sock.groupMetadata(chat)).subject; } catch { chatName = 'Group'; } }

  const head = `╭━━〔 🗑️ *ANTI DELETE* 〕━━╮
┃ 🚫 *Deleted by :* wa.me/${whoIs(msg.key, chat)}
┃ 📤 *Sent by    :* wa.me/${whoIs(hit.msg.key, chat)}${hit.msg.pushName ? ` (${hit.msg.pushName})` : ''}
┃ 💬 *Chat       :* ${chatName}
┃ 📎 *Type       :* ${type.replace('Message', '').replace('extendedText', 'text')}
┃ 🕒 *Time       :* ${colomboTime()}
╰━━━━━━━━━━━━━━━━━╯`;

  const mk = MEDIA_KEYS.find(k => inner[k]);
  if (mk && Number(inner[mk].fileLength || 0) < 40e6) {
    try {
      const buf = await downloadMediaMessage(hit.msg, 'buffer', {}, { logger, reuploadRequest: sock.updateMediaMessage });
      const cap = `${head}\n\n${hit.text || ''}`;
      const c = mk === 'imageMessage' ? { image: buf, caption: cap }
        : mk === 'videoMessage' ? { video: buf, caption: cap }
        : mk === 'audioMessage' ? { audio: buf, mimetype: 'audio/mp4', ptt: !!inner.audioMessage.ptt }
        : mk === 'documentMessage' ? { document: buf, mimetype: inner.documentMessage.mimetype, fileName: inner.documentMessage.fileName || 'file', caption: cap }
        : { sticker: buf };
      await sock.sendMessage(own, c);
      if (mk === 'audioMessage' || mk === 'stickerMessage') await sock.sendMessage(own, { text: head });
      return;
    } catch { /* fall back to text */ }
  }
  await sock.sendMessage(own, { text: `${head}\n\n📝 *Message:*\n${hit.text || '_(media - could not recover)_'}` });
}

async function onEdit(ctx, key, editedContent) {
  if (!ctx.settings.ANTI_EDIT || key?.fromMe || !key?.id) return;
  const { sock } = ctx;
  const newText = textOfContent(editedContent);
  if (!newText) return;
  const hit = findCached(ctx, key.id, key.remoteJid);
  if (hit?.msg.key.fromMe) return;
  const chat = hit?.msg.key.remoteJid || key.remoteJid;
  if (!chat) return;
  if (ctx.editSeen.get(key.id) === newText) return;      // duplicate event guard (upsert + update both fire)
  ctx.editSeen.set(key.id, newText);
  if (ctx.editSeen.size > 500) ctx.editSeen.delete(ctx.editSeen.keys().next().value);
  if (hit && hit.text === newText) return;               // nothing really changed

  const own = jidNormalizedUser(sock.user.id);
  const isGrp = chat.endsWith('@g.us');
  let chatName = 'Private chat';
  if (isGrp) { try { chatName = (await sock.groupMetadata(chat)).subject; } catch { chatName = 'Group'; } }
  const src = hit?.msg.key || key;
  await sock.sendMessage(own, {
    text: `╭━━〔 ✏️ *ANTI EDIT* 〕━━╮
┃ 👤 *Edited by :* wa.me/${whoIs(src, chat)}${hit?.msg.pushName ? ` (${hit.msg.pushName})` : ''}
┃ 💬 *Chat      :* ${chatName}
┃ 🕒 *Time      :* ${colomboTime()}
╰━━━━━━━━━━━━━━━━╯

🔴 *Before:*
${hit ? (hit.text || '_(empty)_') : '_(message was not seen by the bot)_'}

🟢 *After:*
${newText}${foot(ctx)}`,
  });
  if (hit) {
    hit.text = newText;
    // keep the stored message itself in sync so a later delete shows the newest text
  }
}

// ------------------------------------------------------------
//  Auto status view + like
//  - handled one by one in a queue (human-like gaps, no burst of reactions = lower ban risk)
//  - view works for anything WhatsApp still shows (24h); like only for fresh ones (backlog after a reconnect is only viewed)
//  - every step is retried with the other jid form (@lid <-> phone number) and logged, so a failure is visible in the console
// ------------------------------------------------------------
const STATUS_VIEW_MAX_AGE = 24 * 3600;   // seconds
const STATUS_LIKE_MAX_AGE = 2 * 3600;    // seconds

async function onStatus(ctx, msg) {
  if (msg.key.fromMe || !msg.message) return;
  if (!ctx.settings.STATUS_VIEW && !ctx.settings.STATUS_LIKE) return;

  // reactions / revokes / bare sender-key events are not new statuses
  const inner = unwrap(msg.message);
  if (inner.protocolMessage || inner.reactionMessage) return;
  const kinds = Object.keys(inner).filter(k => k !== 'messageContextInfo');
  if (!kinds.length || kinds.every(k => k === 'senderKeyDistributionMessage')) return;

  const id = msg.key.id;
  const poster = msg.key.participant || msg.participant;       // can be a @lid id
  if (!id || !poster) return;
  const posterAlt = msg.key.participantAlt || msg.participantAlt || '';   // phone-number jid when poster is a @lid

  // the same status can arrive twice
  if (ctx.statusSeen.has(id)) return;
  ctx.statusSeen.add(id);
  console.log(`[${ctx.number}] 📥 status received (${numOf(posterAlt || poster)})`);
  if (ctx.statusSeen.size > 1000) ctx.statusSeen.delete(ctx.statusSeen.values().next().value);

  const ts = Number(msg.messageTimestamp?.low ?? msg.messageTimestamp ?? 0);
  const age = ts ? Date.now() / 1000 - ts : 0;
  if (age > STATUS_VIEW_MAX_AGE) return;
  const fresh = age <= STATUS_LIKE_MAX_AGE;

  // one status at a time per bot number
  ctx.statusQ = (ctx.statusQ || Promise.resolve()).then(() => processStatus(ctx, { id, poster, posterAlt, fresh })).catch(e => console.error(`[${ctx.number}] status error:`, e?.message));
}

async function processStatus(ctx, { id, poster, posterAlt, fresh }) {
  const { sock } = ctx;
  if (!sock || !ctx.open) return;
  const who = numOf(posterAlt || poster);
  const baseKey = { remoteJid: 'status@broadcast', id, participant: poster, fromMe: false };

  // 👁️ VIEW
  if (ctx.settings.STATUS_VIEW) {
    await sleep(800 + Math.random() * 1500);
    let viewed = false, err = '';
    // 1) explicit "read" receipt. sock.readMessages() silently sends "read-self" (the poster never sees the view)
    //    when the bot number's WhatsApp "read receipts" privacy is off - this always sends a real "read".
    for (const who2 of [...new Set([poster, posterAlt].filter(Boolean))]) {
      try { await sock.sendReceipt('status@broadcast', who2, [id], 'read'); viewed = true; break; } catch (e) { err = e?.message || String(e); }
    }
    // 2) fallback: the normal path
    if (!viewed) {
      for (const k of [baseKey, ...(posterAlt && posterAlt !== poster ? [{ ...baseKey, participant: posterAlt }] : [])]) {
        try { await sock.readMessages([k]); viewed = true; break; } catch (e) { err = e?.message || String(e); }
      }
    }
    console.log(`[${ctx.number}] ${viewed ? '👁️ status viewed' : '⚠️ status view FAILED'} (${who})${viewed ? '' : ` - ${err}`}`);
  }

  // ❤️ LIKE
  if (ctx.settings.STATUS_LIKE && fresh) {
    await sleep(1000 + Math.random() * 2000);
    const pool = statusEmojis(ctx);
    const emoji = pool[Math.floor(Math.random() * pool.length)];
    const own = jidNormalizedUser(sock.user.id);
    const ownLid = sock.user?.lid ? jidNormalizedUser(sock.user.lid) : '';
    const uniq = a => [...new Set(a.filter(Boolean))];
    // phone-number jids first (what the server wants), then the raw ones, then everything
    // the poster MUST be inside statusJidList, otherwise the send "succeeds" but nobody receives the like
    const lists = [uniq([posterAlt || poster, own]), uniq([poster, own]), uniq([poster, posterAlt, own, ownLid])]
      .filter((l, i, all) => all.findIndex(x => x.join() === l.join()) === i);
    let liked = false, err = '';
    for (const statusJidList of lists) {
      try { await sock.sendMessage('status@broadcast', { react: { text: emoji, key: baseKey } }, { statusJidList }); liked = true; break; }
      catch (e) { err = e?.message || String(e); }
    }
    console.log(`[${ctx.number}] ${liked ? `${emoji} status liked` : '⚠️ status like FAILED'} (${who})${liked ? '' : ` - ${err}`}`);
  }
}

// 👁️ every incoming view-once photo / video / voice note is copied to the bot's own number
const VV_KEYS = ['imageMessage', 'videoMessage', 'audioMessage'];
function isViewOnce(message) {
  let m = message || {};
  for (let i = 0; i < 6; i++) {
    if (m.viewOnceMessage || m.viewOnceMessageV2 || m.viewOnceMessageV2Extension) return true;
    const inner = m.ephemeralMessage?.message || m.documentWithCaptionMessage?.message || m.editedMessage?.message;
    if (!inner) break;
    m = inner;
  }
  return VV_KEYS.some(k => m[k]?.viewOnce);
}
async function autoVV(ctx, msg) {
  const { sock } = ctx;
  const id = msg.key.id;
  if (!id || ctx.vvSeen.has(id)) return;
  ctx.vvSeen.add(id);
  if (ctx.vvSeen.size > 500) ctx.vvSeen.delete(ctx.vvSeen.values().next().value);

  const inner = unwrap(msg.message);
  const mk = VV_KEYS.find(k => inner[k]);
  if (!mk) return;
  const chat = msg.key.remoteJid;
  const own = jidNormalizedUser(sock.user.id);
  const buf = await downloadMediaMessage({ key: msg.key, message: inner }, 'buffer', {}, { logger, reuploadRequest: sock.updateMediaMessage });
  if (!buf?.length) throw new Error('empty media');

  let chatName = 'Private chat';
  if (chat.endsWith('@g.us')) { try { chatName = (await groupMeta(ctx, chat)).subject; } catch { chatName = 'Group'; } }
  const head = `╭━━〔 👁️ *VIEW ONCE SAVED* 〕━━╮
┃ 👤 *From :* wa.me/${whoIs(msg.key, chat)}${msg.pushName ? ` (${msg.pushName})` : ''}
┃ 💬 *Chat :* ${chatName}
┃ 🕒 *Time :* ${colomboTime()}
╰━━━━━━━━━━━━━━━━━╯`;
  const cap = `${head}${inner[mk].caption ? `\n\n${inner[mk].caption}` : ''}${foot(ctx)}`;
  if (mk === 'imageMessage') await sock.sendMessage(own, { image: buf, caption: cap });
  else if (mk === 'videoMessage') await sock.sendMessage(own, { video: buf, caption: cap });
  else { await sock.sendMessage(own, { audio: buf, mimetype: 'audio/mp4', ptt: !!inner.audioMessage.ptt }); await sock.sendMessage(own, { text: head + foot(ctx) }); }
  console.log(`[${ctx.number}] 👁️ view-once saved (${whoIs(msg.key, chat)})`);
}

async function cmdVV(ctx, chat, msg, p) {
  const { sock } = ctx;
  const say = t => sock.sendMessage(chat, { text: `${t}${foot(ctx)}` }, { quoted: msg });
  if (!p.quoted && !p.stanzaId) return say(`👁️ View-once message ekakata *reply* karala ${PREFIX}vv kiyanna.`);

  // 1) the full original message the bot already saw (best: still has mediaKey + directPath)
  const hit = findCached(ctx, p.stanzaId, chat);
  const sources = [];
  if (hit?.msg?.message) sources.push(hit.msg);
  // 2) fallback: the quoted copy inside the reply
  if (p.quoted) sources.push({ key: { remoteJid: chat, id: p.stanzaId, participant: p.ctx?.participant, fromMe: false }, message: p.quoted });

  const MK = ['imageMessage', 'videoMessage', 'audioMessage'];
  let picked = null;
  for (const src of sources) {
    const inner = unwrap(src.message);
    const mk = MK.find(k => inner[k]);
    if (mk) { picked = { src, inner, mk }; break; }
  }
  if (!picked) return say('❌ Meka image / video / audio view-once ekak neme.');

  const { inner, mk } = picked;
  let buf = null, lastErr = null;
  for (const src of sources) {
    try {
      buf = await downloadMediaMessage(src, 'buffer', {}, { logger, reuploadRequest: sock.updateMediaMessage });
      if (buf?.length) break;
    } catch (e) { lastErr = e; }
  }
  if (!buf?.length) return say(`❌ View-once eka ganna beri una (${clip(lastErr?.message || 'media expired', 80)}).\n💡 Bot online inna welawe awapu view-once walata witharai wada karanne.`);

  try {
    const own = jidNormalizedUser(sock.user.id);
    const cap = `👁️ *VIEW ONCE UNLOCKED*\n${inner[mk].caption || ''}${foot(ctx)}`;
    if (mk === 'imageMessage') await sock.sendMessage(own, { image: buf, caption: cap });
    else if (mk === 'videoMessage') await sock.sendMessage(own, { video: buf, caption: cap });
    else await sock.sendMessage(own, { audio: buf, mimetype: 'audio/mp4', ptt: !!inner.audioMessage.ptt });
    await sock.sendMessage(chat, { react: { text: '✅', key: msg.key } }).catch(() => {});
  } catch (e) {
    await say(`❌ Send karanna beri una (${clip(e.message, 80)})`);
  }
}


// ------------------------------------------------------------
//  Extra features (all switchable from .setting or /setting)
// ------------------------------------------------------------
async function groupMeta(ctx, jid) {
  const c = ctx.gm.get(jid);
  if (c && c.exp > Date.now()) return c.v;
  const v = await ctx.sock.groupMetadata(jid);
  ctx.gm.set(jid, { v, exp: Date.now() + 60000 });
  return v;
}
const idsOf = p => [p.id, p.phoneNumber, p.lid, p.jid].filter(Boolean).map(numOf);

async function antiLink(ctx, chat, msg, sender, text) {
  const { sock } = ctx;
  if (!LINK_RE.test(text)) return;
  const gm = await groupMeta(ctx, chat);
  const admins = new Set(gm.participants.filter(x => x.admin).flatMap(idsOf));
  const me = [numOf(sock.user?.id), numOf(sock.user?.lid)].filter(Boolean);
  if (!me.some(i => admins.has(i))) return;                        // bot is not admin -> cannot delete
  const who = [numOf(sender), numOf(msg.key.participantAlt), numOf(msg.key.participant)].filter(Boolean);
  if (who.some(i => admins.has(i))) return;                        // admins may post links
  await sock.sendMessage(chat, { delete: msg.key }).catch(() => {});
  await sock.sendMessage(chat, { text: `🚫 @${numOf(sender)} links allowed na!`, mentions: [sender] }).catch(() => {});
}

function fakePresence(ctx, chat) {
  const st = ctx.settings.AUTO_TYPING ? 'composing' : ctx.settings.AUTO_RECORDING ? 'recording' : null;
  if (!st) return;
  ctx.sock.sendPresenceUpdate(st, chat).catch(() => {});
  setTimeout(() => {
    ctx.sock.sendPresenceUpdate('paused', chat).catch(() => {});
    ctx.sock.sendPresenceUpdate('unavailable').catch(() => {});
  }, 4000);
}

function settingsText(ctx) {
  const on = v => (v ? '✅' : '❌');
  let t = `⚙️ *${botName(ctx)} SETTINGS*\n`, group = '';
  for (const d of SETTING_DEFS) {
    if (d.group !== group) { group = d.group; t += `\n*${group}*\n`; }
    t += `${on(ctx.settings[d.key])} ${d.label} → \`${PREFIX}${d.cmd} on/off\`${d.warn ? ' ⚠️' : ''}\n`;
  }
  return t + `\n💡 _${PREFIX}setting <name> on/off_  •  🌐 /setting${foot(ctx)}`;
}

export function setSettings(number, changes) {
  const ctx = sessions.get(number);
  if (!ctx) return null;
  for (const d of SETTING_DEFS) if (typeof changes?.[d.key] === 'boolean') ctx.settings[d.key] = changes[d.key];
  for (const d of TEXT_DEFS) if (typeof changes?.[d.key] === 'string') ctx.settings[d.key] = changes[d.key].trim().slice(0, 1000);
  if (changes?.CLEAR_MOVIE_GROUP === true) { ctx.settings.MOVIE_GROUP = ''; ctx.settings.MOVIE_GROUP_NAME = ''; }
  saveSettings(number, ctx.settings);
  return ctx.settings;
}

// ------------------------------------------------------------
//  Number-reply settings menu  (.setting)
// ------------------------------------------------------------
function settingsMenu(ctx) {
  const on = v => (v ? '✅' : '❌');
  const order = [];
  let t = `⚙️ *${botName(ctx)} SETTINGS*\n_Number ekata reply karanna: ON/OFF wenawa. ✏️ ekak nam aluth value eka denna puluwan._\n`, group = '';
  for (const d of SETTING_DEFS) {
    if (d.group !== group) { group = d.group; t += `\n*${group}*\n`; }
    order.push({ type: 'toggle', key: d.key });
    t += `*${pad(order.length)}* ${on(ctx.settings[d.key])} ${d.label}${d.warn ? ' ⚠️' : ''}\n`;
  }
  t += `\n*✏️ Text & Branding*\n`;
  for (const d of TEXT_DEFS) {
    order.push({ type: 'text', key: d.key });
    t += `*${pad(order.length)}* ✏️ ${d.label}: _${ctx.settings[d.key] ? clip(ctx.settings[d.key], 35) : 'default'}_\n`;
  }
  t += `\n🎬 *Movie group:* ${ctx.settings.MOVIE_GROUP_NAME || '_not set_'}  (${PREFIX}moviesend <link>)`;
  t += `\n\n🔢 *Reply with a number*${foot(ctx)}`;
  return { text: t, order };
}

async function handleSettingsPick(ctx, chat, msg, w, idx) {
  const { sock } = ctx;
  const item = w.data.order[idx];
  if (!item) return sock.sendMessage(chat, { text: `❌ 1 - ${w.data.order.length} athara number ekak denna.` }, { quoted: msg });
  w.exp = Date.now() + WAIT_TTL;

  if (item.type === 'toggle') {
    ctx.settings[item.key] = !ctx.settings[item.key];
    await saveSettings(ctx.number, ctx.settings);
    await sock.sendMessage(chat, { react: { text: ctx.settings[item.key] ? '✅' : '❌', key: msg.key } }).catch(() => {});
    const { text, order } = settingsMenu(ctx);
    w.data.order = order;
    try { await sock.sendMessage(chat, { edit: w.data.key, text }); }      // refresh the same menu message
    catch {
      const sent = await sock.sendMessage(chat, { text });
      addWait(ctx, chat, sent.key.id, 'settings', { order, key: sent.key });
    }
    return;
  }

  const d = TEXT_DEFS.find(x => x.key === item.key);
  const sent = await sock.sendMessage(chat, {
    text: `✏️ *${d.label}*\n\n*Now:* ${ctx.settings[d.key] || '_default_'}\n\n💡 ${d.hint}\n\n📝 *Me message ekata REPLY karala aluth value eka yawanna.*\n_reset_ = default  •  _cancel_ = nawattanna${foot(ctx)}`,
  }, { quoted: msg });
  addWait(ctx, chat, sent.key.id, 'set_text', { key: d.key });
}

async function handleSetText(ctx, chat, msg, id, w, text) {
  const { sock } = ctx;
  const d = TEXT_DEFS.find(x => x.key === w.data.key);
  ctx.waiting.delete(id);
  const say = t => sock.sendMessage(chat, { text: t + foot(ctx) }, { quoted: msg });
  if (/^cancel$/i.test(text)) return say('🚫 Cancelled.');
  ctx.settings[d.key] = /^reset$/i.test(text) ? '' : text.trim();
  await saveSettings(ctx.number, ctx.settings);
  await sock.sendMessage(chat, { react: { text: '✅', key: msg.key } }).catch(() => {});
  return say(`✅ *${d.label}* updated!\n\n${ctx.settings[d.key] || '_default_'}\n\n💡 _${PREFIX}setting_ eken tawath wenas karanna puluwan.`);
}

// ------------------------------------------------------------
//  .moviesend <group link>  /  .send <movie>
// ------------------------------------------------------------
// join (or find) a group from its invite code -> { jid, name }   (used by .moviesend and the web panel)
async function resolveMovieGroup(ctx, code) {
  const { sock } = ctx;
  let jid = '', name = '';
  try { const info = await sock.groupGetInviteInfo(code); jid = info?.id || ''; name = info?.subject || ''; } catch { /* maybe a join is needed first */ }
  const me = [numOf(sock.user?.id), numOf(sock.user?.lid)].filter(Boolean);
  let member = false;
  if (jid) {
    try {
      const gm = await sock.groupMetadata(jid);
      name = gm.subject || name;
      member = gm.participants.flatMap(idsOf).some(i => me.includes(i));
    } catch { /* not a member yet */ }
  }
  if (!member) {
    let r;
    try { r = await sock.groupAcceptInvite(code); }
    catch (e) { throw new Error(`Group ekata join wenna beri una (${clip(e.message, 100)}). Link eka expire / revoke welada, nathnam admin approval one welada balanna.`); }
    jid = typeof r === 'string' ? r : (r?.gid || r?.id || jid);
    if (!name && jid) { try { name = (await sock.groupMetadata(jid)).subject; } catch { /* ignore */ } }
  }
  if (!jid) throw new Error('Group eka hoyaganna beri una.');
  return { jid, name: name || 'Movie Group' };
}

async function cmdMovieSetGroup(ctx, chat, msg, args) {
  const { sock } = ctx;
  const say = t => sock.sendMessage(chat, { text: t + foot(ctx) }, { quoted: msg });
  const arg = args.join(' ').trim();
  if (!arg) {
    return say(ctx.settings.MOVIE_GROUP
      ? `🎬 *Movie group:* ${ctx.settings.MOVIE_GROUP_NAME || ctx.settings.MOVIE_GROUP}\n\n📝 Wenas karanna: ${PREFIX}moviesend <group link>\n🗑️ Ain karanna: ${PREFIX}moviesend off\n🎥 Movie yawanna: ${PREFIX}send <movie name>`
      : `❌ *Usage:* ${PREFIX}moviesend <group invite link>\n\n📝 *Example:*\n${PREFIX}moviesend https://chat.whatsapp.com/XXXXXXXXXXXX\n\n_Passe ${PREFIX}send avatar kiyala movie ekak yawanna puluwan._`);
  }
  if (/^(off|reset|clear|remove)$/i.test(arg)) {
    ctx.settings.MOVIE_GROUP = ''; ctx.settings.MOVIE_GROUP_NAME = '';
    await saveSettings(ctx.number, ctx.settings);
    return say('🗑️ Movie group eka ain kala.');
  }
  const code = (arg.match(/chat\.whatsapp\.com\/([A-Za-z0-9]{10,32})/) || [])[1];
  if (!code) return say('❌ Valid WhatsApp group invite link ekak denna.');
  await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
  try {
    const g = await resolveMovieGroup(ctx, code);
    ctx.settings.MOVIE_GROUP = g.jid;
    ctx.settings.MOVIE_GROUP_NAME = g.name;
    await saveSettings(ctx.number, ctx.settings);
    await sock.sendMessage(chat, { react: { text: '✅', key: msg.key } }).catch(() => {});
    return say(`✅ *Movie group set!*\n\n👥 *${g.name}*\n\n🎥 Dan ${PREFIX}send <movie name> kiyala yawanna.\n_(Search → number reply → quality, normal widihatama. File eka group ekata yanawa.)_`);
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    return say(`❌ ${e.message}`);
  }
}

// ------------------------------------------------------------
//  .mb  MovieBox  (search -> trailer)   +   .sendmovie <group link> <name>
// ------------------------------------------------------------
const imgOf = x => [x?.poster, x?.image, x?.thumbnail, x?.cover?.url, typeof x?.cover === 'string' ? x.cover : ''].find(v => typeof v === 'string' && v.startsWith('http')) || '';
const mbGet = async (p, params) => {
  if (!MB_KEY) throw new Error('MOVIEBOX_API_KEY .env eke set karala ne.');
  const r = await web.get(`${MB_API}/${p}`, { params: { ...params, apikey: MB_KEY }, timeout: 20000 });
  if (!r.data?.success) throw new Error('MovieBox API failed');
  return r.data.result;
};
const mbSearch = q => cached(`mb:${q.toLowerCase()}`, 10 * 60 * 1000, async () => {
  const r = await mbGet('search', { q });
  return (Array.isArray(r?.results) ? r.results : []).filter(x => x?.title && x?.detailPath);
});
async function mbTrailer(item) {                      // MovieBox only has the trailer, not the full movie
  const d = await mbGet('details', { url: item.detailPath });
  const url = fixUrl(d?.trailer?.url);
  return url.startsWith('http') ? { url, details: d } : null;
}
const mbMeta = (item, d) => ({
  title: `${item.title} (Trailer)`, site: 'MovieBox', poster: imgOf(item) || imgOf(d),
  file: { ext: 'mp4', mime: 'video/mp4', name: `${safeName(item.title)}_Trailer.mp4`, caption: () => `🎬 *${item.title} (Trailer)*\n\n📝 _Full movie not available for direct download._` },
});

async function cmdMb(ctx, chat, msg, q) {
  const { sock } = ctx;
  const say = t => sock.sendMessage(chat, { text: t + foot(ctx) }, { quoted: msg });
  if (!q) return say(`❌ *Usage:* ${PREFIX}mb <movie name>\n\n📝 *Example:*\n${PREFIX}mb avatar`);
  await sock.sendMessage(chat, { react: { text: '🔍', key: msg.key } }).catch(() => {});
  try {
    const results = (await mbSearch(q)).slice(0, 10);
    if (!results.length) return say(`❌ *No results found for:* ${q}`);
    let t = `🎬 *MOVIEBOX SEARCH*\n📋 « ${clip(q, 40)} »\n\n`;
    results.forEach((it, i) => { const y = String(it.year || it.releaseDate || '').slice(0, 4); t += `*${pad(i + 1)}* ➜ ${clip(it.title, 45)}${y ? `\n      📅 ${y}` : ''}\n`; });
    t += `\n_MovieBox eken trailer eka witharai._\n🔢 *Reply with a number*${foot(ctx)}`;
    const sent = await sendRich(ctx, chat, imgOf(results[0]) || logoContent(), t, msg);
    addWait(ctx, chat, sent.key.id, 'mb_search', { results });
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await say(`❌ *API Error:* ${clip(e.message, 150)}`);
  }
}

async function handleMb(ctx, chat, msg, w, idx) {
  const { sock } = ctx;
  const list = w.data.results;
  if (!(idx >= 0 && idx < list.length)) return sock.sendMessage(chat, { text: `❌ 1 - ${list.length} athara number ekak denna.` }, { quoted: msg });
  await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
  try {
    const item = list[idx];
    const tr = await mbTrailer(item);
    if (!tr) {
      await sock.sendMessage(chat, { react: { text: '⚠️', key: msg.key } }).catch(() => {});
      return sock.sendMessage(chat, { text: `⚠️ *${item.title}* ekata trailer ekak naha.${foot(ctx)}` }, { quoted: msg });
    }
    return sendFile(ctx, chat, msg, mbMeta(item, tr.details), { link: tr.url, quality: 'Trailer', tag: '' });
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await sock.sendMessage(chat, { text: `❌ *Error:* ${clip(e.message, 200)}${foot(ctx)}` }, { quoted: msg });
  }
}

// .sendmovie <group link> <movie name>  ->  DubZoneLK full movie, then CineSubz full movie, MovieBox trailer last
async function cmdSendMovie(ctx, chat, msg, args) {
  const { sock } = ctx;
  const say = t => sock.sendMessage(chat, { text: t + foot(ctx) }, { quoted: msg });
  const link = args[0] || '', name = args.slice(1).join(' ').trim();
  if (!link || !name) return say(`❌ *Usage:* ${PREFIX}sendmovie <group_link> <movie_name>\n\n📝 *Example:*\n${PREFIX}sendmovie https://chat.whatsapp.com/ABCDEFG Avatar`);
  const code = (link.match(/chat\.whatsapp\.com\/([A-Za-z0-9]{10,32})/) || [])[1];
  if (!code) return say('❌ *Invalid WhatsApp group link!*');
  await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});

  let dest;
  try { dest = await resolveMovieGroup(ctx, code); }
  catch (e) { await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {}); return say(`❌ ${e.message}\n\n💡 _Bot eka adala group ekata join wela inna oni._`); }
  await say(`🔍 *Searching "${clip(name, 40)}"...*\n_Checking DubZoneLK, CineSubz & MovieBox_\n📤 ${dest.name}`);

  // 1) DubZoneLK - full movie (direct links only)
  if (DZ_KEY) {
    try {
      const r = await web.get(`${DZ_API}/search`, { params: { q: name, query: name, type: 'all', api_key: DZ_KEY }, timeout: 15000 });
      const item = (r.data?.status && Array.isArray(r.data.results) ? r.data.results : []).find(x => String(x.type).toLowerCase() === 'movie');
      if (item) {
        const d = (await dzGet('info', { url: item.url })).data;
        const direct = (d?.download_links || []).find(l => l.link_type === 'direct');
        const dl = direct && dzLinks([direct])[0];
        if (dl) {
          await say(`📥 *Found full movie on DubZoneLK!*\n🎞️ ${dl.quality}`);
          return sendFile(ctx, chat, msg, {
            title: d.imdb_title || item.title, year: d.year || item.year, poster: d.poster || item.poster, site: 'DubZoneLK',
            imdb: d.imdb_rating, duration: d.runtime, genres: (d.genres || []).join(', '), story: d.description,
          }, dl, dest);
        }
      }
    } catch (e) { console.log(`[${ctx.number}] sendmovie DZ failed:`, e.message); }
  }

  // 2) CineSubz - full movie (best of 720p / 1080p / 480p)
  if (LK_KEY) {
    try {
      const cz = await czForSendMovie(name);
      if (cz) {
        await say(`📥 *Found full movie on CineSubz!*\n🎞️ ${cz.dl.quality}${cz.dl.size ? ` • ${cz.dl.size}` : ''}`);
        return sendFile(ctx, chat, msg, cz.meta, cz.dl, dest);
      }
    } catch (e) { console.log(`[${ctx.number}] sendmovie CineSubz failed:`, e.message); }
  }

  // 3) MovieBox - trailer fallback
  if (MB_KEY) {
    try {
      const item = (await mbSearch(name))[0];
      const tr = item && await mbTrailer(item);
      if (tr) {
        await say('📥 *DZ / CineSubz eke naha. MovieBox eke hambuna - Trailer eka yawanawa...*');
        return sendFile(ctx, chat, msg, mbMeta(item, tr.details), { link: tr.url, quality: 'Trailer', tag: '' }, dest);
      }
    } catch (e) { console.log(`[${ctx.number}] sendmovie MovieBox failed:`, e.message); }
  }
  await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
  return say(`❌ *"${clip(name, 40)}" kisima database ekakath hamu unee naha, nathnam download links naha.*`);
}

// ------------------------------------------------------------
//  Laksidu sources:  .dm DinkaMovies  +  .cz CineSubz   (same API + key as .dz)
//  Key: LAKSIDU_API_KEY in .env  (falls back to DZ_API_KEY - it is the same laksidu key)
// ------------------------------------------------------------
const LK_API = (process.env.LAKSIDU_API_BASE || 'https://api.laksidu.site').replace(/\/+$/, '');
const LK_KEY = process.env.LAKSIDU_API_KEY || DZ_KEY;
const lkGet = async (p, params, timeout = 25000) => {
  if (!LK_KEY) throw new Error('LAKSIDU_API_KEY (or DZ_API_KEY) .env eke set karala ne.');
  const r = await web.get(`${LK_API}/${p}`, { params: { ...params, api_key: LK_KEY }, timeout });
  if (!r.data?.status) throw new Error(clip(r.data?.message || r.data?.error || 'API failed', 120));
  return r.data;
};
const GD_RE = /(?:drive|docs)\.google\.com/i;
const numsOf = text => String(text || '').split(/\s+/).map(Number).filter(n => Number.isInteger(n) && n > 0);

// Google Drive page link -> direct link (laksidu google-drive/direct2). Falls back to fixUrl()'s drive link.
async function lkResolveGdrive(dl) {
  if (!GD_RE.test(dl.raw || '')) return dl;
  try {
    const d = await lkGet('google-drive/direct2', { url: dl.raw }, 20000);
    const u = fixUrl(d.download_url || d.url || d.result?.download_url || d.result?.url || deepUrl(d));
    if (u.startsWith('http')) return { ...dl, link: u };
  } catch (e) { console.log('gdrive direct2 failed:', e?.message); }
  return dl;
}

async function showLkLinks(ctx, chat, quoted, stage, meta, links, dest = null) {
  const { sock } = ctx;
  const shown = links.slice(0, 30);
  let t = `🎬 *${meta.title}*${meta.year ? ` (${meta.year})` : ''}\n`;
  if (meta.sub) t += `${meta.sub}\n`;
  t += `🗿 *Source:* ${meta.site}\n`;
  if (dest) t += `📤 *Send to:* ${dest.name}\n`;
  t += `\n*📥 SELECT QUALITY (${shown.length})*\n`;
  shown.forEach((d, i) => {
    const ic = /1080|2160|4k/i.test(d.quality) ? '🔥' : /720/.test(d.quality) ? '💎' : '📱';
    t += `*${pad(i + 1)}* ➜ ${ic} ${d.tag}${d.quality}${d.size ? ` 💾 ${d.size}` : ''}\n`;
  });
  t += `\n🔢 *Reply with a number*${foot(ctx)}`;
  const sent = await sendRich(ctx, chat, meta.poster || logoContent(), t, quoted);
  addWait(ctx, chat, sent.key.id, stage, { meta, links: shown, dest });
  await sock.sendMessage(chat, { react: { text: '✅', key: quoted.key } }).catch(() => {});
}

// ============================================================
//  .dm  DinkaMovies  (search -> [season/episode] -> quality -> file)
// ============================================================
const dmLinks = arr => (Array.isArray(arr) ? arr : [])
  .filter(l => l?.url && !['watch_page', 'telegram_channel'].includes(l.link_type))
  .map(l => ({
    raw: String(l.url).trim(), link: fixUrl(l.url),
    quality: l.quality || String(l.label || 'HD').split('[')[0].trim() || 'HD',
    size: l.size || (String(l.label || '').match(/\[(.*?)\]/) || [])[1] || '', tag: '',
  }))
  .filter(l => l.link.startsWith('http') && !/t\.me|telegram\./i.test(l.link));

async function cmdDm(ctx, chat, msg, query) {
  const { sock } = ctx;
  const say = t => sock.sendMessage(chat, { text: t + foot(ctx) }, { quoted: msg });
  if (!query) return say(`❌ *Usage:* ${PREFIX}dm <movie or series name>\n\n📝 *Example:*\n${PREFIX}dm Ben 10\n${PREFIX}dm Planet Hulk`);
  await sock.sendMessage(chat, { react: { text: '🔍', key: msg.key } }).catch(() => {});
  try {
    const res = await cached(`dm:${query.toLowerCase()}`, 10 * 60 * 1000, () => lkGet('dinkamovieslk/search', { q: query, query, type: 'all', limit: 10 }, 20000));
    const results = (Array.isArray(res.results) ? res.results : []).filter(x => x?.title && x?.url).slice(0, 10);
    if (!results.length) { await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {}); return say(`❌ *No results found for:* ${query}`); }
    let t = `🎬 *DINKAMOVIES SEARCH*\n📋 « ${clip(query, 40)} »  •  ${results.length} found\n\n`;
    results.forEach((it, i) => { t += `*${pad(i + 1)}* ➜ ${clip(it.title, 45)}\n      📅 ${it.year || 'N/A'} • 🎞 ${it.type || 'N/A'}\n`; });
    t += `\n🔢 *Reply with a number*${foot(ctx)}`;
    const sent = await sendRich(ctx, chat, results[0].poster || logoContent(), t, msg);
    addWait(ctx, chat, sent.key.id, 'dm_search', { results });
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await say(`❌ *API Error:* ${clip(e.message, 150)}`);
  }
}

async function handleDm(ctx, chat, msg, w, idx) {
  const { sock } = ctx;
  const quoted = msg;
  const bad = n => sock.sendMessage(chat, { text: `❌ 1 - ${n} athara number ekak denna.` }, { quoted });
  try {
    // 1) search result chosen
    if (w.stage === 'dm_search') {
      const list = w.data.results;
      if (!(idx >= 0 && idx < list.length)) return bad(list.length);
      await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
      const item = list[idx];
      const isMovie = String(item.type).toLowerCase() === 'movie';
      const d = (await lkGet(`dinkamovieslk/${isMovie ? 'info' : 'tvshow'}`, { url: item.url })).data;
      if (!d) throw new Error('Details hamu unee naha.');
      const sub = `⭐ ${d.imdb_rating || 'N/A'}  •  ⏱ ${d.runtime || 'N/A'}  •  🎭 ${(d.genres || []).join(', ') || 'N/A'}`;

      if (d.type === 'movie' || !d.episodes_page_url) {            // movie (or a show without an episode page) -> quality list
        const links = dmLinks(d.download_links);
        if (!links.length) throw new Error('Download links hamu unee naha.');
        return showLkLinks(ctx, chat, quoted, 'dm_links', {
          title: d.title || item.title, year: d.year || item.year, poster: d.poster || item.poster, site: 'DinkaMovies', sub,
        }, links);
      }
      const t = `📺 *${d.title || item.title}* (${d.year || item.year || 'N/A'})\n${sub}\n\n🔢 *Episode number ekata reply karanna*\n_Eg:_ *5* → S01E05   |   *2 5* → Season 2, Episode 5${foot(ctx)}`;
      const sent = await sendRich(ctx, chat, d.poster || item.poster || logoContent(), t, quoted);
      return addWait(ctx, chat, sent.key.id, 'dm_ep', { show: d, item });
    }

    // 2) episode typed  ("5"  or  "season episode")
    if (w.stage === 'dm_ep') {
      const n = numsOf(parseMsg(msg).text);
      if (!n.length) return bad(999);
      const [season, ep] = n.length >= 2 ? n : [1, n[0]];
      await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
      const show = w.data.show;
      const e = (await lkGet('dinkamovieslk/episode', { url: show.url || w.data.item.url, se: season, season, ep, episode: ep })).data;
      if (!e?.download_url) throw new Error(`S${pad(season)}E${pad(ep)} ekata direct link ekak naha.`);
      const dl = await lkResolveGdrive({ raw: String(e.download_url).trim(), link: fixUrl(e.download_url), quality: 'Direct', size: e.size || '', tag: `S${pad(season)}E${pad(ep)} ` });
      if (/mega\.nz/i.test(dl.link)) return sock.sendMessage(chat, { text: `✅ *Download Link Ready!*\n\n🎬 ${e.series || show.title}\n\n🔗 ${dl.link}\n\n💡 _Mega links must be opened in a browser._${foot(ctx)}` }, { quoted });
      return sendFile(ctx, chat, quoted, { title: [e.series || show.title, e.title].filter(Boolean).join(' - '), poster: e.poster || show.poster, site: 'DinkaMovies' }, dl);
    }

    // 3) quality chosen
    if (w.stage === 'dm_links') {
      const list = w.data.links;
      if (!(idx >= 0 && idx < list.length)) return bad(list.length);
      await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
      const dl = await lkResolveGdrive(list[idx]);
      if (/mega\.nz/i.test(dl.link)) {
        return sock.sendMessage(chat, { text: `✅ *Download Link Ready!*\n\n🎬 *${w.data.meta.title}*\n🎥 *Quality:* ${dl.quality}\n💾 *Size:* ${dl.size || 'N/A'}\n\n🔗 ${dl.link}\n\n💡 _Mega links must be opened in a browser._${foot(ctx)}` }, { quoted });
      }
      return sendFile(ctx, chat, quoted, w.data.meta, dl);
    }
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await sock.sendMessage(chat, { text: `❌ *Error:* ${clip(e.message, 200)}${foot(ctx)}` }, { quoted });
  }
}

// ============================================================
//  .cz  CineSubz  (search -> [season/episode] -> quality -> file)
//  laksidu: cinesubz/search | movie | tvshow | episode | dl
// ============================================================
// download_links look like { url: <zt page>, meta: "WEBRip 720p • 600 MB" }  ->  url must go through cinesubz/dl first
const czLinks = arr => (Array.isArray(arr) ? arr : [])
  .filter(l => l?.url)
  .map(l => {
    const meta = String(l.meta || l.label || l.quality || '').trim();
    const size = (meta.match(/(\d+(?:\.\d+)?\s*(?:GB|MB))/i) || [])[1] || l.size || '';
    const quality = meta.replace(/\s*[•|·-]?\s*\d+(?:\.\d+)?\s*(?:GB|MB)/i, '').replace(/[\s•|·-]+$/, '').trim() || l.quality || 'HD';
    return { raw: String(l.url).trim(), link: String(l.url).trim(), quality, size, tag: '', needResolve: true };
  });

async function czResolve(dl) {
  if (!dl.needResolve) return dl;
  try {
    const r = (await lkGet('cinesubz/dl', { url: dl.raw })).data;
    if (r?.direct_url) return { ...dl, link: r.direct_url, size: dl.size || r.size || '', needResolve: false };
  } catch (e) { console.log('cz resolve failed:', e?.message); }
  return { ...dl, link: dl.raw, needResolve: false };     // no direct_url -> sendFile opens the page itself and finds the mp4
}

// movie details + links. laksidu's movie endpoint sometimes 404s -> fall back to the older CineSubz source (same site)
async function czMovieInfo(item) {
  try {
    const d = (await lkGet('cinesubz/movie', { url: item.url })).data;
    const links = c
