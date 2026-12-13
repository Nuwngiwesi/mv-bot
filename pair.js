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
    const links = czLinks(d?.download_links);
    if (d && links.length) return { d, links };
  } catch (e) { console.log('cz movie (laksidu) failed:', e?.message); }
  try {
    const r = await cached(`i:${item.url}`, 15 * 60 * 1000, () => api('movie/cinesubz/infodl', item.url));
    const info = r?.data;
    const links = normalizeLinks(info?.downloads);
    if (info && links.length) {
      return {
        links,
        d: { title: info.title, year: info.year, imdb_rating: info.imdb || info.rating, genres: info.genres || info.tags, poster: info.image, description: info.story, runtime: info.duration },
      };
    }
  } catch (e) { console.log('cz movie (fallback) failed:', e?.message); }
  return null;
}
const joinGenres = g => (Array.isArray(g) ? g.join(', ') : String(g || ''));

async function cmdCz(ctx, chat, msg, query) {
  const { sock } = ctx;
  const say = t => sock.sendMessage(chat, { text: t + foot(ctx) }, { quoted: msg });
  if (!query) return say(`❌ *Usage:* ${PREFIX}cz <movie or tv show>\n\n📝 *Example:*\n${PREFIX}cz spider`);
  await sock.sendMessage(chat, { react: { text: '🔍', key: msg.key } }).catch(() => {});
  try {
    const res = await cached(`cz:${query.toLowerCase()}`, 10 * 60 * 1000, () => lkGet('cinesubz/search', { q: query, query }, 20000));
    const results = (Array.isArray(res.results) ? res.results : []).filter(x => x?.title && x?.url).slice(0, 10);
    if (!results.length) { await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {}); return say(`❌ *No results found for:* ${query}`); }
    let t = `🎬 *CINESUBZ SEARCH*\n📋 « ${clip(query, 40)} »  •  ${results.length} found\n\n`;
    results.forEach((it, i) => { t += `*${pad(i + 1)}* ➜ ${clip(it.title, 45)}\n      📅 ${it.year || 'N/A'} • ⭐ ${it.rating || 'N/A'} • ${it.type === 'movie' ? '🎬 Movie' : '📺 TV Show'}\n`; });
    t += `\n🔢 *Reply with a number*${foot(ctx)}`;
    const sent = await sendRich(ctx, chat, results[0].poster || logoContent(), t, msg);
    addWait(ctx, chat, sent.key.id, 'cz_search', { results });
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await say(`❌ *API Error:* ${clip(e.message, 150)}`);
  }
}

async function handleCz(ctx, chat, msg, w, idx) {
  const { sock } = ctx;
  const quoted = msg;
  const bad = n => sock.sendMessage(chat, { text: `❌ 1 - ${n} athara number ekak denna.` }, { quoted });
  try {
    // 1) search result chosen
    if (w.stage === 'cz_search') {
      const list = w.data.results;
      if (!(idx >= 0 && idx < list.length)) return bad(list.length);
      await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
      const item = list[idx];

      if (item.type === 'movie') {
        const info = await czMovieInfo(item);
        if (!info) {
          await sock.sendMessage(chat, { react: { text: '⚠️', key: msg.key } }).catch(() => {});
          return sock.sendMessage(chat, { text: `⚠️ *${item.title}* ekata download links hamu unee naha.\n\n🌐 _Browser ekakin open karanna:_\n${item.url}${foot(ctx)}` }, { quoted });
        }
        const d = info.d;
        return showLkLinks(ctx, chat, quoted, 'cz_links', {
          title: d.title || item.title, year: d.year || item.year, poster: d.poster || item.poster, site: 'CineSubz',
          sub: `⭐ ${d.imdb_rating || item.rating || 'N/A'}  •  🎭 ${joinGenres(d.genres) || 'N/A'}`,
        }, info.links);
      }

      const d = (await lkGet('cinesubz/tvshow', { url: item.url })).data;
      if (!d) throw new Error('TV Show details hamu unee naha.');
      const seasons = (d.seasons || []).map(s => `S${s.season}: ${(s.episodes || []).length} eps`).join(' • ');
      const t = `📺 *${d.title || item.title}* (${d.year || item.year || 'N/A'})\n⭐ ${d.imdb_rating || 'N/A'}  •  📦 ${d.total_seasons ?? '?'} seasons  •  🎞 ${d.total_episodes ?? '?'} episodes\n${seasons ? `_${seasons}_\n` : ''}\n🔢 *Season & Episode ekata reply karanna*\n_Eg:_ *1 1* → Season 1, Episode 1${foot(ctx)}`;
      const sent = await sendRich(ctx, chat, d.poster || item.poster || logoContent(), t, quoted);
      return addWait(ctx, chat, sent.key.id, 'cz_ep', { show: d, item });
    }

    // 2) "season episode" typed
    if (w.stage === 'cz_ep') {
      const show = w.data.show, seasons = show.seasons || [];
      const n = numsOf(parseMsg(msg).text);
      if (!n.length) return bad(999);
      const [season, ep] = n.length >= 2 ? n : [seasons.length === 1 ? Number(seasons[0].season) : 1, n[0]];
      const sd = seasons.find(s => Number(s.season) === season);
      if (!sd) return sock.sendMessage(chat, { text: `❌ *Season ${season} not found*${foot(ctx)}` }, { quoted });
      const ed = (sd.episodes || []).find(e => Number(e.episode) === ep);
      if (!ed) return sock.sendMessage(chat, { text: `❌ *Episode ${ep} not found in Season ${season}*${foot(ctx)}` }, { quoted });
      await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
      const er = (await lkGet('cinesubz/episode', { url: ed.url })).data;
      const tag = `S${pad(season)}E${pad(ep)} `;
      const links = czLinks(er?.download_links).map(l => ({ ...l, tag }));
      if (!links.length) throw new Error(`${tag.trim()} ekata download links hamu unee naha.`);
      const meta = { title: er?.title || `${show.title} ${tag.trim()}`, poster: show.poster, site: 'CineSubz', sub: `🎞 *Episode:* ${tag.trim()}` };
      if (links.length === 1) return sendFile(ctx, chat, quoted, meta, await czResolve(links[0]));
      return showLkLinks(ctx, chat, quoted, 'cz_links', meta, links);
    }

    // 3) quality chosen -> resolve the real link -> send
    if (w.stage === 'cz_links') {
      const list = w.data.links;
      if (!(idx >= 0 && idx < list.length)) return bad(list.length);
      await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
      return sendFile(ctx, chat, quoted, w.data.meta, await czResolve(list[idx]), w.data.dest);
    }
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await sock.sendMessage(chat, { text: `❌ *Error:* ${clip(e.message, 200)}${foot(ctx)}` }, { quoted });
  }
}

// ---------- CineSubz for .sendmovie (no questions asked: search -> first movie -> best link) ----------
const pickQuality = links => {
  for (const q of [/720/, /1080/, /480/]) { const hit = links.find(l => q.test(l.quality)); if (hit) return hit; }
  return links[0];
};
async function czForSendMovie(name) {
  const res = await lkGet('cinesubz/search', { q: name, query: name }, 15000);
  const movies = (Array.isArray(res.results) ? res.results : []).filter(x => x?.url && String(x.type).toLowerCase() === 'movie');
  const item = movies.find(x => String(x.title).toLowerCase().includes(name.toLowerCase())) || movies[0];
  if (!item) return null;
  const info = await czMovieInfo(item);
  const usable = (info?.links || []).filter(l => !/mega\.nz/i.test(l.link));
  if (!usable.length) return null;
  const dl = await czResolve(pickQuality(usable));
  const d = info.d;
  return {
    dl,
    meta: {
      title: d.title || item.title, year: d.year || item.year, poster: d.poster || item.poster, site: 'CineSubz',
      imdb: d.imdb_rating || item.rating, duration: d.runtime, genres: joinGenres(d.genres), story: d.description || d.story,
    },
  };
}

// ------------------------------------------------------------
//  .yt  YouTube  (search -> quality -> file)
// ------------------------------------------------------------
const isYtUrl = s => /(youtube\.com|youtu\.be)\//i.test(s);
const supun = async (p, params, timeout = 25000) => {
  if (!SUPUN_KEY) throw new Error('SUPUN_API_KEY .env eke set karala ne.');
  const r = await web.get(`${SUPUN_API}/${p}`, { params: { ...params, apikey: SUPUN_KEY }, timeout });
  return r.data;
};
const safeName = s => String(s || 'file').replace(/[^\w\s\-]/gi, '').replace(/\s+/g, '_').replace(/^_+|_+$/g, '').slice(0, 80) || 'file';

async function cmdYt(ctx, chat, msg, q) {
  const { sock } = ctx;
  const say = t => sock.sendMessage(chat, { text: t + foot(ctx) }, { quoted: msg });
  if (!q) return say(`❌ *Usage:* ${PREFIX}yt <YouTube URL or Name>\n\n📝 *Example:*\n${PREFIX}yt https://youtu.be/dQw4w9WgXcQ\n${PREFIX}yt Sinhala Cover`);
  await sock.sendMessage(chat, { react: { text: '🔍', key: msg.key } }).catch(() => {});
  try {
    if (isYtUrl(q)) return await ytDetails(ctx, chat, msg, q);
    const res = await cached(`yts:${q.toLowerCase()}`, 10 * 60 * 1000, () => supun('search/youtube/search', { q, limit: 10 }, 20000));
    const results = (res?.success && Array.isArray(res.results)) ? res.results.slice(0, 10) : [];
    if (!results.length) return say(`❌ *No results found for:* ${q}`);
    let t = `📽️ *YOUTUBE SEARCH*\n📋 « ${clip(q, 40)} »\n\n`;
    results.forEach((it, i) => { t += `*${pad(i + 1)}* ➜ ${clip(it.title, 50)}\n      ⏱ ${it.duration || 'N/A'}\n`; });
    t += `\n🔢 *Reply with a number*${foot(ctx)}`;
    const sent = await sendRich(ctx, chat, results[0].thumbnail || results[0].image || logoContent(), t, msg);
    addWait(ctx, chat, sent.key.id, 'yt_search', { results });
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await say(`❌ *API Error:* ${clip(e.message, 150)}`);
  }
}

async function ytDetails(ctx, chat, quoted, videoUrl) {
  const res = await supun('download/ytmp4/dl', { url: videoUrl, quality: '720p' });
  if (!res?.success || !res.result) throw new Error('Failed to fetch video info');
  const d = res.result;
  const formats = [];
  (d.videoStreams || []).forEach(v => {
    if (v.downloadUrl) formats.push({ type: 'video', quality: v.resolution || String(v.format || 'Video').split(' ')[0], size: v.sizeStr || 'N/A', url: v.downloadUrl, ext: 'mp4' });
  });
  const seen = new Set();                                   // same audio often comes twice
  (d.audioStreams || []).forEach(a => {
    if (a.downloadUrl && !seen.has(a.extension)) {
      seen.add(a.extension);
      formats.push({ type: 'audio', quality: String(a.format || '').match(/\[(.*?)\]/)?.[1] || 'Audio', size: a.sizeStr || 'N/A', url: a.downloadUrl, ext: ['mp3', 'm4a', 'opus', 'ogg'].includes(a.extension) ? a.extension : 'mp3' });
    }
  });
  if (!formats.length) throw new Error('No downloadable formats found');
  let list = '';
  formats.forEach((f, i) => { list += `*${pad(i + 1)}* ➜ ${f.type === 'audio' ? '🎵' : '🎬'} ${f.quality} 💾 ${f.size}\n`; });
  const t = `🎬 *${d.title}*\n\n*📥 AVAILABLE FORMATS (${formats.length})*\n${list}\n🔢 *Reply with the number to download*${foot(ctx)}`;
  const sent = await sendRich(ctx, chat, d.thumbnail || logoContent(), t, quoted);
  addWait(ctx, chat, sent.key.id, 'yt_quality', { title: d.title, formats });
}

async function handleYt(ctx, chat, msg, w, idx) {
  const { sock } = ctx;
  const quoted = msg;
  const list = w.stage === 'yt_search' ? w.data.results : w.data.formats;
  if (!(idx >= 0 && idx < list.length)) return sock.sendMessage(chat, { text: `❌ 1 - ${list.length} athara number ekak denna.` }, { quoted });
  await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
  try {
    if (w.stage === 'yt_search') {
      const it = list[idx];
      return await ytDetails(ctx, chat, quoted, it.url || `https://www.youtube.com/watch?v=${it.videoId}`);
    }
    const f = list[idx], title = w.data.title;
    return sendFile(ctx, chat, quoted, {
      title, site: 'YouTube',
      file: {
        ext: f.ext, mime: MIMES[f.ext], name: `${safeName(title)}_${safeName(f.quality)}.${f.ext}`,
        caption: real => `🎬 *${title}*\n${f.type === 'audio' ? '🎵' : '🎥'} *Quality:* ${f.quality}\n💾 *Size:* ${fmtBytes(real)}`,
      },
    }, { link: f.url, quality: f.quality, tag: '' });
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await sock.sendMessage(chat, { text: `❌ *Error:* ${clip(e.message, 200)}${foot(ctx)}` }, { quoted });
  }
}

// ------------------------------------------------------------
//  .apk  APKMody  (search -> download option -> file)
// ------------------------------------------------------------
const pickArr = r => [r?.results, r?.result, r?.data, r].find(Array.isArray) || [];

async function cmdApk(ctx, chat, msg, q) {
  const { sock } = ctx;
  const say = t => sock.sendMessage(chat, { text: t + foot(ctx) }, { quoted: msg });
  if (!q) return say(`❌ *Usage:* ${PREFIX}apk <app name>\n\n📝 *Example:*\n${PREFIX}apk whatsapp`);
  await sock.sendMessage(chat, { react: { text: '🔍', key: msg.key } }).catch(() => {});
  try {
    const res = await cached(`apks:${q.toLowerCase()}`, 10 * 60 * 1000, () => supun(APK_SEARCH_PATH, { query: q, page: 1 }, 20000));
    const results = (res?.success && Array.isArray(res.result?.items) ? res.result.items : pickArr(res)).filter(x => x?.title).slice(0, 10);
    if (!results.length) return say(`❌ *No apps found for:* ${q}`);
    let t = `📱 *APK SEARCH*\n📋 « ${clip(q, 40)} »\n\n`;
    results.forEach((it, i) => { t += `*${pad(i + 1)}* ➜ ${clip(it.title, 50)}${it.version ? `\n      🏷 ${String(it.version).split('•')[0].trim()}` : ''}\n`; });
    t += `\n🔢 *Reply with a number*${foot(ctx)}`;
    const sent = await sendRich(ctx, chat, results[0].icon || results[0].image || results[0].thumbnail || logoContent(), t, msg);
    addWait(ctx, chat, sent.key.id, 'apk_search', { results });
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await say(`❌ *API Error:* ${clip(e.message, 150)}`);
  }
}

async function handleApk(ctx, chat, msg, w, idx) {
  const { sock } = ctx;
  const quoted = msg;
  const list = w.stage === 'apk_search' ? w.data.results : w.data.info.downloads;
  if (!(idx >= 0 && idx < list.length)) return sock.sendMessage(chat, { text: `❌ 1 - ${list.length} athara number ekak denna.` }, { quoted });
  await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
  try {
    if (w.stage === 'apk_search') {
      const it = list[idx];
      const itemUrl = it.url || it.link || it.href || it.detail || it.detailUrl || it.path || '';
      if (!itemUrl) throw new Error(`Item eke url field eka hamu unee naha (keys: ${Object.keys(it).join(', ')})`);
      const res = await cached(`apki:${itemUrl}`, 15 * 60 * 1000, () => supun(APK_INFO_PATH, { url: itemUrl }));
      const d = res?.result || res?.data || res;
      const downloads = (Array.isArray(d?.downloads) ? d.downloads : []).map(x => ({
        url: fixUrl(x.url || x.downloadUrl || x.link), size: x.size || x.sizeStr || 'N/A', sizeBytes: Number(x.sizeBytes) || 0, fileName: x.fileName || '',
      })).filter(x => x.url.startsWith('http'));
      if (!downloads.length) throw new Error('Download links hamu unee naha.');
      const info = { title: d.title || it.title, version: String(d.version || it.version || 'N/A').split('•')[0].trim(), icon: d.icon || d.image || d.thumbnail || it.icon || it.image, downloads };
      let t = `📱 *${info.title}*\n📦 *Version:* ${info.version}\n\n*📥 DOWNLOAD OPTIONS (${downloads.length})*\n`;
      downloads.forEach((x, i) => { t += `*${pad(i + 1)}* ➜ 📥 ${x.fileName ? clip(x.fileName, 36) : 'APK'} 💾 ${x.size}\n`; });
      t += `\n🔢 *Reply with a number*${foot(ctx)}`;
      const sent = await sendRich(ctx, chat, info.icon || logoContent(), t, quoted);
      return addWait(ctx, chat, sent.key.id, 'apk_download', { info });
    }
    const { info } = w.data, x = list[idx];
    const ext = (String(x.fileName).match(/\.(apk|xapk|zip)$/i) || [])[1]?.toLowerCase() || 'apk';
    return sendFile(ctx, chat, quoted, {
      title: info.title, site: 'APKMody',
      file: {
        ext, mime: MIMES[ext], name: x.fileName || `${safeName(info.title)}.${ext}`,
        caption: real => `📱 *${info.title}*\n📦 *Version:* ${info.version}\n💾 *Size:* ${x.sizeBytes ? fmtBytes(x.sizeBytes) : fmtBytes(real)}`,
      },
    }, { link: x.url, quality: info.version, tag: '' });
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await sock.sendMessage(chat, { text: `❌ *Error:* ${clip(e.message, 200)}${foot(ctx)}` }, { quoted });
  }
}

// ------------------------------------------------------------
//  .pair <number>  - pairing code from inside WhatsApp (same flow as the web page)
// ------------------------------------------------------------
const pairHits = new Map();
async function requestPairCode(number) {
  const cur = sessions.get(number);
  if (cur?.open) throw new Error('This number is already connected to the bot.');
  if (cur) { try { cur.sock.ev.removeAllListeners(); cur.sock.end?.(undefined); } catch { /* ignore */ } sessions.delete(number); }
  let registered = false;
  try { registered = !!(await fs.readJson(path.join(sessionDir(number), 'creds.json'))).registered; } catch { /* no session yet */ }
  if (registered) throw new Error('This number is already paired - the bot is reconnecting. Wait a minute.');
  await fs.remove(sessionDir(number)).catch(() => {});             // stale never-registered session -> start clean
  return new Promise((resolve, reject) => {
    const fake = {                                                    // startBot() answers through an express-like res
      headersSent: false,
      json(o) { fake.headersSent = true; if (o?.code) resolve(o.code); else reject(new Error(o?.error || 'failed')); },
      status() { return { json: o => { fake.headersSent = true; reject(new Error(o?.error || 'Could not create a pairing code.')); } }; },
    };
    setTimeout(() => reject(new Error('Timeout - try again.')), 45000).unref?.();
    startBot(number, fake).catch(reject);
  });
}

async function cmdPair(ctx, chat, msg, args, isOwner, sender) {
  const { sock } = ctx;
  const say = t => sock.sendMessage(chat, { text: t + foot(ctx) }, { quoted: msg });
  const number = String(args.join('')).replace(/\D/g, '');
  if (!args.length) return say(`❌ *Usage:* ${PREFIX}pair <number>\n\n📝 *Example:*\n${PREFIX}pair 94771234567\n\n_Country code ekka, + nathuwa._`);
  if (number.length < 9 || number.length > 15) return say('❌ Valid WhatsApp number ekak denna (country code ekka). Eg: 94771234567');
  if (!isOwner) {                                                     // anti-abuse: 3 codes / 10 min per sender
    const now = Date.now(), who = numOf(sender);
    const arr = (pairHits.get(who) || []).filter(t => now - t < 10 * 60 * 1000);
    if (arr.length >= 3) return say('⏳ Godak request. Minutes kihipayak inna.');
    arr.push(now); pairHits.set(who, arr);
    if (pairHits.size > 2000) pairHits.clear();
  }
  await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
  try {
    const raw = await requestPairCode(number);
    const code = String(raw).replace(/[^A-Za-z0-9]/g, '').match(/.{1,4}/g)?.join('-') || raw;
    await sock.sendMessage(chat, { react: { text: '✅', key: msg.key } }).catch(() => {});
    await sock.sendMessage(chat, { text: `🔗 *PAIRING CODE*\n\n📱 *Number:* ${number}\n\n*1.* WhatsApp → ⋮ / Settings → *Linked Devices*\n*2.* *Link a device* → *Link with phone number instead*\n*3.* Pass me message eke code eka danna 👇\n\n⏳ _Poddak ikmanata expire wenawa._${foot(ctx)}` }, { quoted: msg });
    await sock.sendMessage(chat, { text: code });
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await say(`❌ ${clip(e.message, 160)}`);
  }
}

// ------------------------------------------------------------
//  .sc <name>  (SinhalaCartoons: search -> movie / tv show -> download)
// ------------------------------------------------------------
const SC_API = (process.env.SC_API_BASE || process.env.CARTOON_API_BASE || 'https://api.shaggytech.online/api/proxy/sinhalacartoons').replace(/\/+$/, '');
const SC_KEY = process.env.SC_API_KEY || process.env.CARTOON_API_KEY || '';      // key lives in .env

async function cmdSC(ctx, chat, msg, q) {
  const { sock } = ctx;
  const say = t => sock.sendMessage(chat, { text: t + foot(ctx) }, { quoted: msg });
  if (!q) return say(`❌ *Usage:* ${PREFIX}sc <cartoon or movie name>\n\n📝 *Example:*\n${PREFIX}sc ben 10`);
  if (!SC_KEY) return say('❌ SC_API_KEY (or CARTOON_API_KEY) .env eke set karala ne.');
  await sock.sendMessage(chat, { react: { text: '🔍', key: msg.key } }).catch(() => {});
  try {
    const res = await searchWithParams(`${SC_API}/search`, ['q', 'query'], q, { page: 1, api_key: SC_KEY }, r => r?.status && r?.results?.length);
    const items = (res?.results || []).filter(i => i?.title && i?.url);
    if (!res?.status || !items.length) return say(`❌ *No results found for:* ${q}`);
    const show = items.slice(0, 10);
    let t = `🎬 *SINHALACARTOONS*\n📋 *Search:* « ${clip(q, 40)} »\n📊 *Results:* ${items.length} (first ${show.length})\n\n`;
    show.forEach((it, i) => {
      t += `*${pad(i + 1)}* ➜ ${clip(it.title, 50)}\n      ${it.type === 'movie' ? '🎬' : '📺'} ${String(it.type || '').toUpperCase()}${it.rating ? ` • ⭐ ${it.rating}` : ''}${it.quality ? ` • 💎 ${it.quality}` : ''}\n`;
    });
    t += `\n🔢 *Reply with a number*${foot(ctx)}`;
    const sent = await sendRich(ctx, chat, show[0].poster || logoContent(), t, msg);
    addWait(ctx, chat, sent.key.id, 'sc_search', { items: show });
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await say(`❌ *API Error:* ${clip(e.message, 150)}`);
  }
}

async function scSendFile(ctx, chat, quoted, url, title, label) {
  const name = `SHAGGY_${safeName(title).replace(/\s+/g, '_')}.mp4`;
  return sendFile(ctx, chat, quoted, {
    title, site: 'SinhalaCartoons',
    file: { ext: 'mp4', mime: 'video/mp4', name, caption: real => `✅ *Download Complete!*\n\n🎬 *${title}*\n🎥 Quality : HD\n💾 Size : ${fmtBytes(real)}` },
  }, { link: fixUrl(url), quality: 'HD', tag: '' });
}

async function handleSC(ctx, chat, msg, w, idx) {
  const { sock } = ctx;
  const quoted = msg;
  const bad = n => sock.sendMessage(chat, { text: `❌ 1 - ${n} athara number ekak denna.` }, { quoted });
  try {
    if (w.stage === 'sc_search') {
      const list = w.data.items;
      if (!(idx >= 0 && idx < list.length)) return bad(list.length);
      await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
      const item = list[idx];
      const { data: res } = await web.get(`${SC_API}/${item.type === 'movie' ? 'info' : 'tvshow'}`, { params: { url: item.url, ep: 1, episode: 1, api_key: SC_KEY }, timeout: 25000 });
      if (!res?.status || !res.data) throw new Error('Details API failed');
      const d = res.data, dt = d.details || {};
      const story = d.description ? `\n\n📝 _${clip(d.description, 150)}_` : '';
      if (d.type === 'movie') {
        const t = `🎬 *${d.title}*\n\n📅 *Year:* ${dt.year || 'N/A'}\n⭐ *IMDb:* ${dt.imdb_rating || 'N/A'}\n💎 *Quality:* ${dt.quality || 'N/A'}\n🎬 *Director:* ${dt.director || 'N/A'}${story}\n\n*01* ➜ 📥 Download Movie (MP4)\n\n🔢 *Reply with 1 to download*${foot(ctx)}`;
        const sent = await sendRich(ctx, chat, d.poster || logoContent(), t, quoted);
        return addWait(ctx, chat, sent.key.id, 'sc_movie', { d });
      }
      const total = d.episodes_count || d.episodes?.length || 0;
      const t = `📺 *${d.title}*\n\n📅 *Year:* ${dt.year || 'N/A'}\n⭐ *IMDb:* ${dt.imdb_rating || 'N/A'}\n📦 *Episodes:* ${total}${story}\n\n🔢 *Reply with the episode number (1 - ${total})*${foot(ctx)}`;
      const sent = await sendRich(ctx, chat, d.poster || logoContent(), t, quoted);
      return addWait(ctx, chat, sent.key.id, 'sc_ep', { d });
    }
    if (w.stage === 'sc_movie') {
      if (idx !== 0) return bad(1);
      const d = w.data.d;
      const dl = (d.downloads || []).find(l => l.type === 'direct') || (d.downloads || [])[0];
      if (!dl?.url) throw new Error('Direct download link not found.');
      return scSendFile(ctx, chat, quoted, dl.url, d.title, 'Movie');
    }
    if (w.stage === 'sc_ep') {
      const d = w.data.d, ep = idx + 1;
      const e = (d.episodes || []).find(x => Number(x.episode_number) === ep);
      if (!e) return sock.sendMessage(chat, { text: `❌ *Episode ${ep} not found.* Total: ${d.episodes_count || d.episodes?.length || 0}${foot(ctx)}` }, { quoted });
      const url = e.direct_url || e.url;
      if (!url) throw new Error('Episode link not found.');
      return scSendFile(ctx, chat, quoted, url, `${d.title} - Ep ${ep}`, 'Episode');
    }
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await sock.sendMessage(chat, { text: `❌ *Error:* ${clip(e.message, 200)}${foot(ctx)}` }, { quoted });
  }
}

// ------------------------------------------------------------
//  .song <name>  (YouTube search -> pick -> MP3)
// ------------------------------------------------------------
const SONG_API = (process.env.SONG_API_BASE || 'https://api.shaggytech.online/api/proxy/api').replace(/\/+$/, '');
const SONG_KEY = process.env.SONG_API_KEY || SC_KEY;              // same SHAGGY key, lives in .env

async function cmdSong(ctx, chat, msg, q) {
  const { sock } = ctx;
  const say = t => sock.sendMessage(chat, { text: t + foot(ctx) }, { quoted: msg });
  if (!q) return say(`❌ *Usage:* ${PREFIX}song <song name or YouTube url>\n\n📝 *Example:*\n${PREFIX}song bowitiya mal\n${PREFIX}song https://youtu.be/q3QcfUL3O2c`);
  if (!SONG_KEY) return say('❌ SONG_API_KEY (or SC_API_KEY) .env eke set karala ne.');
  await sock.sendMessage(chat, { react: { text: '🔍', key: msg.key } }).catch(() => {});
  try {
    if (isYtUrl(q)) return await songDownload(ctx, chat, msg, { url: q.trim() });
    const res = await cached(`song:${q.toLowerCase()}`, 10 * 60 * 1000, async () =>
      (await web.get(`${SONG_API}/yt/search`, { params: { q, query: q, limit: 10, api_key: SONG_KEY }, headers: { 'User-Agent': 'Mozilla/5.0' }, timeout: 20000 })).data);
    const results = (res?.results || res?.data?.videos || []).filter(v => v?.videoId || v?.url).slice(0, 10);
    if (!res?.status || !results.length) return say(`❌ *No songs found for:* ${q}`);
    let t = `🎵 *SONG SEARCH*\n📋 « ${clip(q, 40)} »\n\n`;
    results.forEach((v, i) => { t += `*${pad(i + 1)}* ➜ ${clip(v.title, 50)}\n      ⏱ ${v.duration || 'N/A'}${v.author ? ` • 👤 ${clip(v.author, 25)}` : ''}\n`; });
    t += `\n🔢 *Reply with a number*${foot(ctx)}`;
    const sent = await sendRich(ctx, chat, results[0].thumbnail || logoContent(), t, msg);
    addWait(ctx, chat, sent.key.id, 'song_search', { results });
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await say(`❌ *API Error:* ${clip(e.message, 150)}`);
  }
}

async function songDownload(ctx, chat, quoted, v) {
  const { sock } = ctx;
  const url = v.url || `https://www.youtube.com/watch?v=${v.videoId}`;
  const { data: res } = await web.get(`${SONG_API}/ytmp3`, { params: { url, api_key: SONG_KEY }, headers: { 'User-Agent': 'Mozilla/5.0' }, timeout: 40000 });
  const d = res?.data;
  if (!res?.status || !d?.download_url) throw new Error('MP3 link hamu unee naha.');
  const title = d.title || v.title || 'Song';
  return sendFile(ctx, chat, quoted, {
    title, site: 'YouTube',
    file: {
      ext: 'mp3', mime: 'audio/mpeg', name: `${safeName(title)}.mp3`, asAudio: true,
      caption: real => `🎵 *${title}*\n🎧 *Quality:* ${d.quality || 'MP3'}\n💾 *Size:* ${fmtBytes(real)}`,
    },
  }, { link: d.download_url, quality: d.quality || 'MP3', tag: '' });
}

async function handleSong(ctx, chat, msg, w, idx) {
  const { sock } = ctx;
  const list = w.data.results;
  if (!(idx >= 0 && idx < list.length)) return sock.sendMessage(chat, { text: `❌ 1 - ${list.length} athara number ekak denna.` }, { quoted: msg });
  await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
  try { await songDownload(ctx, chat, msg, list[idx]); }
  catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await sock.sendMessage(chat, { text: `❌ *Error:* ${clip(e.message, 200)}${foot(ctx)}` }, { quoted: msg });
  }
}

// ------------------------------------------------------------
//  .lite <app name>  (LiteAPKs direct APK download)
// ------------------------------------------------------------
const LITE_API = (process.env.LITE_API_URL || 'https://api.chamindu.site/api/v1/apk/liteapks/search').replace(/\/+$/, '');
const LITE_KEY = process.env.LITE_API_KEY || API_KEY;             // key lives in .env (LITE_API_KEY)

// the APIs changed their search param name more than once -> send every name at once (+ browser User-Agent)
async function searchWithParams(url, names, q, extra, ok) {
  const params = { ...Object.fromEntries(names.map(n => [n, q])), ...extra };
  const { data } = await web.get(url, { params, headers: { 'User-Agent': 'Mozilla/5.0' }, timeout: 25000 });
  return data;
}

async function cmdLite(ctx, chat, msg, q) {
  const { sock } = ctx;
  const say = t => sock.sendMessage(chat, { text: t + foot(ctx) }, { quoted: msg });
  if (!q) return say(`❌ *Usage:* ${PREFIX}lite <app name>\n\n📝 *Example:*\n${PREFIX}lite spotify\n${PREFIX}lite capcut`);
  if (!LITE_KEY) return say('❌ LITE_API_KEY .env eke set karala ne.');
  await sock.sendMessage(chat, { react: { text: '🔍', key: msg.key } }).catch(() => {});
  try {
    const res = await searchWithParams(LITE_API, ['query', 'q'], q, { api_key: LITE_KEY }, r => r?.status && r?.data?.direct_apk);
    const d = res?.data;
    if (!res?.status || !d?.direct_apk) {
      await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
      return say(`❌ *No APK found for:* ${q}\n\n💡 _Exact app name eka danna._`);
    }
    const fileName = String(d.filename || `${safeName(q)}_mod.apk`).replace(/[\\/:*?"<>|]/g, '');
    const ext = (fileName.match(/\.(apk|xapk|zip)$/i) || [])[1]?.toLowerCase() || 'apk';
    return sendFile(ctx, chat, msg, {
      title: d.title || q, site: 'LiteAPKs',
      file: {
        ext, mime: MIMES[ext], name: /\.(apk|xapk|zip)$/i.test(fileName) ? fileName : `${fileName}.${ext}`,
        caption: real => `✅ *Download Complete!*\n\n📱 *File:* ${fileName}\n💾 *Size:* ${fmtBytes(real)}`,
      },
    }, { link: fixUrl(d.direct_apk), quality: 'APK', tag: '' });
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await say(`⚠️ *Download Failed!*\n_${clip(e.message, 150)}_\n\n💡 _Try searching with the exact app name._`);
  }
}

// ------------------------------------------------------------
//  .book <genre>  (search -> pick -> PDF / EPUB / read online)
// ------------------------------------------------------------
const BOOK_API = (process.env.BOOK_API_BASE || 'https://supunofc.site/api/book/romantic-book').replace(/\/+$/, '');
const BOOK_KEY = process.env.BOOK_API_KEY || SUPUN_KEY;          // key lives in .env (BOOK_API_KEY, or the same SUPUN_API_KEY)

async function cmdBook(ctx, chat, msg, genre) {
  const { sock } = ctx;
  const say = t => sock.sendMessage(chat, { text: t + foot(ctx) }, { quoted: msg });
  if (!genre) return say(`❌ *Usage:* ${PREFIX}book <genre>\n\n📝 *Example:*\n${PREFIX}book young-adult-romance\n${PREFIX}book romance`);
  if (!BOOK_KEY) return say('❌ BOOK_API_KEY (or SUPUN_API_KEY) .env eke set karala ne.');
  await sock.sendMessage(chat, { react: { text: '🔍', key: msg.key } }).catch(() => {});
  try {
    const { data: res } = await cached(`bk:${genre.toLowerCase()}`, 10 * 60 * 1000, () => web.get(`${BOOK_API}/search`, { params: { genre, api_key: BOOK_KEY }, timeout: 20000 }));
    if (!res?.success || !Array.isArray(res.result) || !res.result.length) return say(`❌ *No books found for:* ${genre}`);
    const seen = new Set(), unique = [];
    for (const b of res.result) if (b?.title && !seen.has(b.title)) { seen.add(b.title); unique.push(b); }   // same title twice -> keep one
    const books = unique.slice(0, 10);
    let t = `📚 *BOOK SEARCH*\n📋 *Genre:* « ${clip(genre, 40)} »\n📊 *Found:* ${unique.length} books (first ${books.length})\n\n`;
    books.forEach((b, i) => { t += `*${pad(i + 1)}* ➜ ${clip(b.title, 50)}\n      ✍️ ${!b.author || b.author === 'Unknown' ? 'Not specified' : clip(b.author, 40)}\n`; });
    t += `\n🔢 *Reply with a number*${foot(ctx)}`;
    const sent = await sendRich(ctx, chat, books[0].coverUrl || logoContent(), t, msg);
    addWait(ctx, chat, sent.key.id, 'bk_search', { books });
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await say(`❌ *API Error:* ${clip(e.message, 150)}`);
  }
}

async function handleBook(ctx, chat, msg, w, idx) {
  const { sock } = ctx;
  const quoted = msg;
  const bad = n => sock.sendMessage(chat, { text: `❌ 1 - ${n} athara number ekak denna.` }, { quoted });
  try {
    if (w.stage === 'bk_search') {
      const list = w.data.books;
      if (!(idx >= 0 && idx < list.length)) return bad(list.length);
      await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
      const book = list[idx];
      const author = !book.author || book.author === 'Unknown' ? '' : book.author;
      const { data: res } = await web.get(`${BOOK_API}/dl`, { params: { title: book.title, author, api_key: BOOK_KEY }, timeout: 25000 });
      const dl = res?.result;
      if (!res?.success || !dl) throw new Error('Download links hamu unee naha.');
      const formats = [];
      if (dl.pdfUrl) formats.push({ kind: 'pdf', label: '📄 Download PDF', url: dl.pdfUrl });
      if (dl.epubUrl) formats.push({ kind: 'epub', label: '📘 Download EPUB', url: dl.epubUrl });
      if (dl.readOnlineUrl) formats.push({ kind: 'read', label: '🌐 Read Online', url: dl.readOnlineUrl });
      if (!formats.length) throw new Error('Me book ekata formats naha.');
      let t = `📚 *${book.title}*\n✍️ *Author:* ${author || 'Not specified'}\n\n*📥 AVAILABLE FORMATS*\n`;
      formats.forEach((f, i) => { t += `*${pad(i + 1)}* ➜ ${f.label}\n`; });
      t += `\n🔢 *Reply with a number*${foot(ctx)}`;
      const sent = await sendRich(ctx, chat, book.coverUrl || logoContent(), t, quoted);
      return addWait(ctx, chat, sent.key.id, 'bk_dl', { book, formats });
    }
    if (w.stage === 'bk_dl') {
      const { book, formats } = w.data;
      if (!(idx >= 0 && idx < formats.length)) return bad(formats.length);
      const f = formats[idx];
      if (f.kind === 'read') return sock.sendMessage(chat, { text: `🌐 *Read Online*\n\n📚 ${book.title}\n🔗 ${f.url}${foot(ctx)}` }, { quoted });
      await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});
      const ext = f.kind === 'epub' ? 'epub' : 'pdf';
      const mime = ext === 'epub' ? 'application/epub+zip' : 'application/pdf';
      return sendFile(ctx, chat, quoted, {
        title: book.title, site: 'Books',
        file: { ext, mime, name: `${safeName(book.title)}.${ext}`, caption: () => `📚 *${book.title}*\n✍️ ${book.author && book.author !== 'Unknown' ? book.author : 'Not specified'}` },
      }, { link: f.url, quality: ext.toUpperCase(), tag: '' });
    }
  } catch (e) {
    await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
    await sock.sendMessage(chat, { text: `❌ *Error:* ${clip(e.message, 200)}${foot(ctx)}` }, { quoted });
  }
}

// ------------------------------------------------------------
//  Message router
// ------------------------------------------------------------
// ---------- 🧠 Hey Shaggy AI ----------
async function handleShaggyAi(ctx, chat, msg, p, sender) {
  const sock = ctx.sock;
  const ids = (ctx.aiMsgs ||= new Set());
  if (ids.has(msg.key.id)) return false;                               // our own AI message: never answer it
  const isGroup = chat.endsWith('@g.us');
  const selfChat = numOf(chat) === ctx.number;
  if (msg.key.fromMe && !selfChat) return false;
  let cfg;
  try { cfg = await ai.getConfig(ctx.number); } catch { return false; }
  if (!cfg.enabled || (isGroup ? !cfg.groups : !cfg.inbox)) return false;
  const follow = cfg.followUps && p.stanzaId && ids.has(p.stanzaId);
  const triggered = ai.matches(cfg, p.text);
  const always = cfg.inboxAlways && !isGroup && !msg.key.fromMe;
  if (!triggered && !follow && !always) return false;
  const text = p.text.trim().slice(0, 600);
  if (!text) return false;

  const last = (ctx.aiLast ||= new Map());
  const who = `${chat}|${sender}`;
  if (Date.now() - (last.get(who) || 0) < cfg.cooldownSec * 1000) return true;
  if (ctx.aiBusy?.has(who)) return true;
  last.set(who, Date.now());
  if (last.size > 500) last.delete(last.keys().next().value);
  (ctx.aiBusy ||= new Set()).add(who);
  try {
    if (cfg.typing) sock.sendPresenceUpdate('composing', chat).catch(() => {});
    const r = await ai.respond({
      number: ctx.number, key: memoryKey(ctx.number, chat, numOf(sender)), chat, user: numOf(sender), name: msg.pushName || '',
      group: isGroup, text, botName: botName(ctx), cfg,
    });
    const sent = await sock.sendMessage(chat, { text: r.reply }, { quoted: msg });
    if (sent?.key?.id) { ids.add(sent.key.id); if (ids.size > 600) ids.delete(ids.values().next().value); }
  } catch (e) {
    console.error('Shaggy AI error:', e?.message);
    if (cfg.errorReply) { try { const s2 = await sock.sendMessage(chat, { text: cfg.errorReply }, { quoted: msg }); if (s2?.key?.id) ids.add(s2.key.id); } catch { /* ignore */ } }
  } finally {
    ctx.aiBusy.delete(who);
    sock.sendPresenceUpdate('paused', chat).catch(() => {});
  }
  return true;
}

async function onMessage(ctx, msg, type) {
  if (!msg.message) return;
  const { sock } = ctx;
  const chat = msg.key.remoteJid;
  if (!chat || chat.endsWith('@newsletter')) return;

  if (chat === 'status@broadcast') { onStatus(ctx, msg).catch(e => console.error('status error:', e?.message)); return; }   // not awaited: it sleeps, must not block other messages

  const pm = unwrap(msg.message).protocolMessage;
  if (pm) {
    if (pm.type === 0 || pm.type === 'REVOKE') await onRevoke(ctx, msg, pm);
    else if ((pm.type === 14 || pm.type === 'MESSAGE_EDIT') && pm.editedMessage) await onEdit(ctx, pm.key, pm.editedMessage);
    return;
  }

  cacheMsg(ctx, msg);

  const ts = Number(msg.messageTimestamp?.low ?? msg.messageTimestamp ?? 0);
  const age = ts ? Date.now() / 1000 - ts : 0;
  if (age > 120) return;                                          // ignore offline backlog
  if (type !== 'notify' && !(msg.key.fromMe && age < 30)) return; // own-device commands only

  // 👁️ auto view-once -> bot's own number (not awaited: the download must not block other messages)
  if (!msg.key.fromMe && ctx.settings.AUTO_VV && isViewOnce(msg.message)) autoVV(ctx, msg).catch(e => console.log(`[${ctx.number}] auto vv failed:`, e?.message));

  const p = parseMsg(msg);
  const sender = msg.key.participantAlt || msg.key.participant || msg.key.remoteJidAlt || chat;
  const isOwner = !!msg.key.fromMe || ctx.owners.has(numOf(sender));

  if (ctx.settings.PRIVATE_MODE && !isOwner) return;              // private mode: owner only

  if (!msg.key.fromMe) {
    if (ctx.settings.AUTO_READ) sock.readMessages([msg.key]).catch(() => {});
    if (ctx.settings.ANTI_LINK && chat.endsWith('@g.us') && p.text) await antiLink(ctx, chat, msg, sender, p.text).catch(() => {});
    if (ctx.settings.AUTO_REACT && p.text && !p.text.startsWith(PREFIX) && Date.now() - (ctx.lastReact.get(chat) || 0) > 4000) {
      ctx.lastReact.set(chat, Date.now());
      sock.sendMessage(chat, { react: { text: LIKE_EMOJIS[Math.floor(Math.random() * LIKE_EMOJIS.length)], key: msg.key } }).catch(() => {});
    }
  }

  // ----- owner typing a new text setting (reply to the prompt) -----
  if (p.stanzaId && isOwner && p.text) {
    const tw = ctx.waiting.get(p.stanzaId);
    if (tw && tw.stage === 'set_text' && tw.exp > Date.now() && numOf(tw.chat) === numOf(chat)) {
      return handleSetText(ctx, chat, msg, p.stanzaId, tw, p.text);
    }
  }

  // ----- number replies (search / episode / quality) -----
  let wid = null;
  if (p.stanzaId && ctx.waiting.has(p.stanzaId)) wid = p.stanzaId;
  else if (!p.stanzaId && /^\d{1,3}(?:\s+\d{1,3})?$/.test(p.text)) wid = ctx.lastWait.get(chat);
  if (wid) {
    const w = ctx.waiting.get(wid);
    if (w && w.exp > Date.now() && numOf(w.chat) === numOf(chat) && (/^\d{1,3}$/.test(p.text) || (SEASON_EP_STAGES.has(w.stage) && /^\d{1,3}\s+\d{1,3}$/.test(p.text)))) {
      if ((w.stage === 'settings' || w.data?.dest) && !isOwner) return;   // owner-only menus
      return handlePick(ctx, chat, msg, w, parseInt(p.text, 10) - 1);
    }
  }

  // ----- 💬 keyword auto replies (.adauto) -----
  if (p.text && !p.text.startsWith(PREFIX) && !msg.key.fromMe && ctx.settings.AUTO_REPLY !== false) {
    const hit = autoReplyFor(ctx, p.text);
    if (hit) {
      const last = (ctx.arLast ||= new Map());
      if (Date.now() - (last.get(chat) || 0) > 3000) {
        last.set(chat, Date.now());
        if (last.size > 300) last.delete(last.keys().next().value);
        try { await sock.sendMessage(chat, { text: hit }, { quoted: msg }); } catch { /* ignore */ }
        return;
      }
    }
  }

  // ----- 🧠 "Hey Shaggy" -> natural Sinhala AI (managed from /ai) -----
  if (p.text && !p.text.startsWith(PREFIX) && ctx.settings.SHAGGY_AI !== false && await handleShaggyAi(ctx, chat, msg, p, sender)) return;

  // ----- commands -----
  if (!p.text.startsWith(PREFIX)) return;
  const [cmdRaw, ...args] = p.text.slice(PREFIX.length).trim().split(/\s+/);
  const cmd = String(cmdRaw || '').toLowerCase();
  if (!cmd) return;

  const last = ctx.cd.get(sender) || 0;
  if (Date.now() - last < 1200) return;                           // spam guard
  ctx.cd.set(sender, Date.now());

  const reply = c => sock.sendMessage(chat, c, { quoted: msg });
  fakePresence(ctx, chat);

  if (await handleExtras({
    ctx, chat, msg, cmd, args, isOwner, sender, p, web, fs, path, PREFIX, DEV, SHAGGY_PROXY, SHAGGY_KEY, botName, logoContent, numOf, clip, fmtUptime,
    groupMeta, idsOf, formatMessage, unwrap, downloadMediaMessage, logger, sessions, sessionDir, deleteSessionBackup, saveSettings, downloadToServer, dlSem, OWNER_ENV,
  })) return;

  if (['setting', 'settings'].includes(cmd)) {
    if (!isOwner) return reply({ text: `🔒 Owner only command.${foot(ctx)}` });
    if (!args.length) {
      const { text, order } = settingsMenu(ctx);
      const sent = await reply({ text });
      return addWait(ctx, chat, sent.key.id, 'settings', { order, key: sent.key });
    }
    const name = args[0].toLowerCase();
    const key = TOGGLES[name] || SETTING_DEFS.find(d => d.key.toLowerCase() === name)?.key;
    if (!key) return reply({ text: `❌ Unknown setting.\n\n${settingsText(ctx)}` });
    const a = String(args[1] || '').toLowerCase();
    if (!['on', 'off'].includes(a)) return reply({ text: `⚙️ *${TOGGLE_NAMES[key]}* is ${ctx.settings[key] ? '✅ ON' : '❌ OFF'}\nUse: ${PREFIX}setting ${TOGGLE_NAMES[key]} on/off${foot(ctx)}` });
    ctx.settings[key] = a === 'on';
    await saveSettings(ctx.number, ctx.settings);
    return reply({ text: `⚙️ *${TOGGLE_NAMES[key]}* → ${ctx.settings[key] ? '✅ ON' : '❌ OFF'}${foot(ctx)}` });
  }

  if (['menu', 'help', 'start'].includes(cmd)) return sendMenuMain(ctx, chat, msg);
  if (['fullmenu', 'commands', 'cmds'].includes(cmd)) return reply({ text: menuText(ctx) });

  if (['panel', 'login'].includes(cmd)) {
    if (!isOwner) return reply({ text: `🔒 Owner only command.${foot(ctx)}` });
    try {
      await issueLoginKey(ctx);
      if (numOf(chat) !== ctx.number) await reply({ text: `🔐 Login key eka oyage *Message yourself* chat ekata yawwa.${foot(ctx)}` });
    } catch { await reply({ text: `❌ Key eka yawanna beri una.${foot(ctx)}` }); }
    return;
  }

  if (['alive', 'ping', 'status'].includes(cmd)) {
    const t0 = Date.now();
    const s = await reply({ text: '🏓 ...' });
    const ms = Date.now() - t0;
    return sock.sendMessage(chat, {
      edit: s.key,
      text: `✅ *${botName(ctx)} is alive!*\n\n⚡ *Speed:* ${ms} ms\n⏱️ *Uptime:* ${fmtUptime(process.uptime())}\n👑 *Dev:* ${DEV}\n\n_${PREFIX}menu kiyala type karanna_`,
    }).catch(() => {});
  }

  if (['cinesubz', 'cine', 'cinesub', 'cinesubz2'].includes(cmd)) {
    if (ctx.settings.DL_CINE === false) return reply({ text: `🚫 .cine owner disable karala thiyenne.${foot(ctx)}` });
    return cmdCineShaggy(ctx, chat, msg, args);
  }
  if (['movie', 'm', 'mv', 'film', 'tv'].includes(cmd)) return cmdMovie(ctx, chat, msg, args.join(' '), ALL_SOURCES);
  if (SOURCE_BY_CMD[cmd]) return cmdMovie(ctx, chat, msg, args.join(' '), [SOURCE_BY_CMD[cmd]]);

  if (cmd === 'dz') return cmdDz(ctx, chat, msg, args.join(' '));
  if (cmd === 'cz') {
    if (ctx.settings.DL_CZ === false) return reply({ text: `🚫 .cz owner disable karala thiyenne.${foot(ctx)}` });
    return cmdCz(ctx, chat, msg, args.join(' '));
  }
  if (cmd === 'dm') {
    if (ctx.settings.DL_DM === false) return reply({ text: `🚫 .dm owner disable karala thiyenne.${foot(ctx)}` });
    return cmdDm(ctx, chat, msg, args.join(' '));
  }

  if (cmd === 'moviesend') {
    if (!isOwner) return reply({ text: `🔒 Owner only command.${foot(ctx)}` });
    return cmdMovieSetGroup(ctx, chat, msg, args);
  }
  if (cmd === 'mb') {
    if (ctx.settings.DL_MB === false) return reply({ text: `🚫 .mb owner disable karala thiyenne.${foot(ctx)}` });
    return cmdMb(ctx, chat, msg, args.join(' '));
  }
  if (cmd === 'sendmovie') {
    if (!isOwner) return reply({ text: `🔒 Owner only command.${foot(ctx)}` });
    return cmdSendMovie(ctx, chat, msg, args);
  }
  if (cmd === 'yt') {
    if (ctx.settings.DL_YT === false) return reply({ text: `🚫 .yt owner disable karala thiyenne.${foot(ctx)}` });
    return cmdYt(ctx, chat, msg, args.join(' '));
  }
  if (cmd === 'apk') {
    if (ctx.settings.DL_APK === false) return reply({ text: `🚫 .apk owner disable karala thiyenne.${foot(ctx)}` });
    return cmdApk(ctx, chat, msg, args.join(' '));
  }
  if (cmd === 'send') {
    if (!isOwner) return reply({ text: `🔒 Owner only command.${foot(ctx)}` });
    if (!ctx.settings.MOVIE_GROUP) return reply({ text: `❌ Movie group eka set karala naha.\n\n📝 Passe: ${PREFIX}moviesend <group link>${foot(ctx)}` });
    return cmdMovie(ctx, chat, msg, args.join(' '), ALL_SOURCES, { jid: ctx.settings.MOVIE_GROUP, name: ctx.settings.MOVIE_GROUP_NAME || 'Movie Group' });
  }

  if (cmd === 'react') {
    if (!isOwner) return reply({ text: `🔒 Owner only command.${foot(ctx)}` });   // uses a paid API key
    return cmdReact(ctx, chat, msg, args);
  }

  if (['pd', 'pixel', 'pixeldrain'].includes(cmd)) return cmdPixeldrain(ctx, chat, msg, args);

  if (cmd === 'song') {
    if (ctx.settings.DL_SONG === false) return reply({ text: `🚫 .song owner disable karala thiyenne.${foot(ctx)}` });
    return cmdSong(ctx, chat, msg, args.join(' '));
  }
  if (cmd === 'sc') {
    if (ctx.settings.DL_SC === false) return reply({ text: `🚫 .sc owner disable karala thiyenne.${foot(ctx)}` });
    return cmdSC(ctx, chat, msg, args.join(' '));
  }
  if (cmd === 'lite') {
    if (ctx.settings.DL_LITE === false) return reply({ text: `🚫 .lite owner disable karala thiyenne.${foot(ctx)}` });
    return cmdLite(ctx, chat, msg, args.join(' '));
  }
  if (['tt', 'tiktok', 'tts', 'fb', 'fbdl', 'facebook'].includes(cmd)) return handleSocial(sock, chat, msg, cmd, args.join(' ').trim(), foot(ctx));
  if (cmd === 'pair') return cmdPair(ctx, chat, msg, args, isOwner, sender);
  if (cmd === 'book') {
    if (ctx.settings.DL_BOOK === false) return reply({ text: `🚫 .book owner disable karala thiyenne.${foot(ctx)}` });
    return cmdBook(ctx, chat, msg, args.join(' '));
  }

  if (cmd === 'vv' || cmd === 'viewonce') {
    if (!isOwner) return reply({ text: `🔒 Owner only command.${foot(ctx)}` });
    return cmdVV(ctx, chat, msg, p);
  }

  if (TOGGLES[cmd]) {
    if (!isOwner) return reply({ text: `🔒 Owner only command.${foot(ctx)}` });
    const key = TOGGLES[cmd];
    const a = String(args[0] || '').toLowerCase();
    if (['on', 'true', 'enable', '1'].includes(a)) ctx.settings[key] = true;
    else if (['off', 'false', 'disable', '0'].includes(a)) ctx.settings[key] = false;
    else return reply({ text: `⚙️ *${TOGGLE_NAMES[key]}* is ${ctx.settings[key] ? '✅ ON' : '❌ OFF'}\n\nUse: ${PREFIX}${TOGGLE_NAMES[key]} on/off${foot(ctx)}` });
    await saveSettings(ctx.number, ctx.settings);
    return reply({ text: `⚙️ *${TOGGLE_NAMES[key]}* → ${ctx.settings[key] ? '✅ ON' : '❌ OFF'}${foot(ctx)}` });
  }
}

// ============================================================
//  🛠️ HELPERS (Shaggy / CineSubz)
// ============================================================

// 💾 Save config updates for a paired number (settings live in ctx.settings -> MongoDB / file)
async function saveUserConfig(number, updates) {
  const n = String(number).replace(/[^0-9]/g, '');
  try {
    const ctx = sessions.get(n);
    if (!ctx) return false;
    Object.assign(ctx.settings, updates);
    await saveSettings(n, ctx.settings);
    return true;
  } catch (e) {
    console.error('saveUserConfig:', e.message);
    return false;
  }
}

// "1.4 GB" / "700 MB" -> MB
const parseSizeMB = s => {
  if (!s) return 0;
  const m = s.toString().toUpperCase().replace(/\s/g, '').match(/([\d.]+)(GB|MB|KB)/);
  if (!m) return 0;
  const v = parseFloat(m[1]);
  return m[2] === 'GB' ? v * 1024 : m[2] === 'MB' ? v : 0;
};

// box style used by the Shaggy commands: ❌ ERROR / NO RESULTS ...
const formatMessage = (title, content, footer) =>
  `╭━━━〔 *${String(title || '').replace(/\*/g, '').trim()}* 〕━━━╮\n\n${String(content || '').trim()}\n\n> ${footer || `${BOT_NAME} • DEV BY ${DEV}`}`;

// 📥 Server-side downloader with progress
async function downloadToServer(url, dest, onProgress) {
  await fs.ensureDir(path.dirname(dest));
  const writer = fs.createWriteStream(dest);
  let res;
  try {
    res = await axios({
      url, method: 'GET', responseType: 'stream', timeout: 0, maxRedirects: 10,
      maxContentLength: Infinity, maxBodyLength: Infinity,
      headers: { 'User-Agent': UA, Accept: '*/*', Referer: 'https://cinesubz.net/' },
    });
  } catch (e) { writer.destroy(); await fs.remove(dest).catch(() => {}); throw e; }

  const total = parseInt(res.headers['content-length'] || '0');
  let downloaded = 0, lastPct = -1;
  res.data.on('data', chunk => {
    downloaded += chunk.length;
    if (total > 0 && onProgress) {
      const pct = Math.floor((downloaded / total) * 100);
      if (pct >= lastPct + 20) { lastPct = pct; onProgress(pct); }
    }
  });
  res.data.pipe(writer);
  try {
    await new Promise((resolve, reject) => {
      writer.on('finish', resolve);
      writer.on('error', reject);
      res.data.on('error', reject);
    });
  } catch (e) { writer.destroy(); await fs.remove(dest).catch(() => {}); throw e; }

  const stats = await fs.stat(dest);
  if (stats.size < 1024 * 50) {
    await fs.remove(dest).catch(() => {});
    throw new Error(`File too small (${(stats.size / 1024).toFixed(1)} KB) - probably error page`);
  }
  return stats;
}

// 🧹 Cleanup tmp folders on startup
setTimeout(async () => {
  try {
    await fs.remove('./tmp_cine');
    await fs.remove('./tmp_pixeldrain');
    await fs.remove('./tmp_gdl');
    await fs.remove('./tmp_pv2');
    console.log('🧹 Temp folders cleaned');
  } catch { /* ignore */ }
}, 3000).unref();

// ------------------------------------------------------------
//  📁 PIXELDRAIN (Supun API)  .pd / .pixel / .pixeldrain
// ------------------------------------------------------------
async function resolvePixeldrain(url) {
  const res = await supun('download/pixeldrain/dl', { url }, 30000);
  const f = res?.result;
  if (!res?.success || !f?.downloadUrl) throw new Error('File එක හමු නොවීය හෝ API error එකක්');
  return f;
}

async function cmdPixeldrain(ctx, chat, msg, args) {
  const { sock } = ctx;
  const say = t => sock.sendMessage(chat, { text: t + foot(ctx) }, { quoted: msg });
  const url = String(args[0] || '');
  if (!PD_RE.test(url)) return say(`❌ *Pixeldrain link එකක් ලබා දෙන්න!*\n\n*උදා:* \`${PREFIX}pd https://pixeldrain.com/u/cicSMJAX\``);

  let lf = '', held = false;
  try {
    await sock.sendMessage(chat, { react: { text: '📥', key: msg.key } }).catch(() => {});
    await say('🔍 *File එක සොයමින්...*');

    const file = await resolvePixeldrain(url);
    const name = file.name || `pixeldrain_${Date.now()}`;
    const sizeMB = (Number(file.size) || 0) / 1024 / 1024;
    const uploaded = file.uploaded ? new Date(file.uploaded).toLocaleDateString('en-GB', { timeZone: 'Asia/Colombo' }) : 'N/A';

    await say(`📁 *PIXELDRAIN FILE*\n\n📝 *Name:* ${name}\n📦 *Size:* ${file.sizeText || fmtBytes(Number(file.size))}\n📄 *Type:* ${file.mime || 'N/A'}\n📅 *Uploaded:* ${uploaded}`);

    // ⚠️ 2GB+ → link only
    if (sizeMB > 2000) return say(`⚠️ *File එක 2GB ඉක්මවයි!*\n\n🔗 *Direct Link:*\n${file.downloadUrl}\n\n_IDM එකෙන් download කරන්න._`);

    await dlSem.acquire();          // shared limit: MAX_PARALLEL_DL
    held = true;
    lf = path.join('./tmp_pixeldrain', `${Date.now()}_${name.replace(/[^a-zA-Z0-9.\- ]/g, '_').slice(-60)}`);

    await say('⏳ *Download කරමින්...* (0%)');
    let lastPctMsg = 0;
    const stats = await downloadToServer(file.downloadUrl, lf, (pct) => {
      if (pct >= lastPctMsg + 25) {
        lastPctMsg = pct;
        sock.sendMessage(chat, { text: `📥 *Download කරමින්...* (${pct}%)` }).catch(() => {});
      }
    });

    await sock.sendMessage(chat, {
      document: { url: lf },
      mimetype: file.mime || 'application/octet-stream',
      fileName: name,
      caption: `✅ *PIXELDRAIN*\n\n📁 ${name}\n📦 ${(stats.size / 1024 / 1024).toFixed(1)} MB${foot(ctx)}`,
    }, { quoted: msg });
    await sock.sendMessage(chat, { react: { text: '✅', key: msg.key } }).catch(() => {});
  } catch (e) {
    console.error('Pixeldrain error:', e.message);
    await say(`❌ දෝෂයක්: ${e.message}`).catch(() => {});
  } finally {
    if (held) dlSem.release();
    if (lf) await fs.remove(lf).catch(() => {});
  }
}

// ------------------------------------------------------------
//  🎬 CINESUBZ (Shaggy API)  .cinesubz / .cine / .cinesub / .cinesubz2
//  search -> pick (reply number) -> season / episode (TV) -> quality -> downloaded to the server -> sent as a file
// ------------------------------------------------------------
async function cmdCineShaggy(ctx, chat, msg, args) {
  const socket = ctx.sock, sender = chat;
  const FT = ctx.settings.FOOTER || `${botName(ctx)} • DEV BY ${DEV}`;
  const posterOr = u => (u ? { url: u } : logoContent());
      if (!args.length) {
          await socket.sendMessage(sender, {
              image: logoContent(),
              caption: formatMessage(
                  '❌ ERROR',
                  '*කරුණාකර චිත්‍රපටයේ හෝ TV series එකේ නම ලබා දෙන්න!*\n*උදා:* `.cinesubz spider`',
                  FT
              )
          }, { quoted: msg });
          return;
      }

      const q = args.join(' ');
      const BASE = SHAGGY_PROXY;
      const KEY = SHAGGY_KEY;
      const TMP = './tmp_cine';

      // 🧹 Listener cleanup manager
      let listeners = [];
      let timeouts = [];
      const clearAll = () => {
          listeners.forEach(h => { try { socket.ev.off('messages.upsert', h); } catch {} });
          timeouts.forEach(t => clearTimeout(t));
          listeners = [];
          timeouts = [];
      };
      const addListener = (h) => {
          listeners.push(h);
          socket.ev.on('messages.upsert', h);
      };

      // 📥 Common: resolve link (Pixeldrain first, Direct R2 fallback) + send file
      const fetchAndSend = async (selUrl, meta, replyMek) => {
          try {
              await socket.sendMessage(sender, { react: { text: '📥', key: replyMek.key } });
              await socket.sendMessage(sender, { text: '⏳ 𝙍𝙚𝙨𝙤𝙡𝙫𝙞𝙣𝙜 𝙡𝙞𝙣𝙠𝙨...' }, { quoted: replyMek });

              const dRes = await axios.get(`${BASE}/v1/cine/dl`, {
                  params: { url: selUrl, api_key: KEY }, timeout: 60000
              });
              const d = dRes.data;
              const downloads = Array.isArray(d.data?.download) ? d.data.download : [];
              const fname = d.filename || d.data?.filename || `${meta.title}.mp4`;

              // 1️⃣ Pixeldrain (Supun API)  2️⃣ Direct R2
              const sources = [];
              const pixUrl = downloads.find(x => x.server === 'pixeldrain')?.url;
              if (pixUrl) sources.push({
                  name: 'Pixeldrain',
                  get: async () => {
                      const f = await resolvePixeldrain(pixUrl);
                      return { url: f.downloadUrl, fileName: f.name || fname, sizeMB: (Number(f.size) || 0) / 1024 / 1024 || parseSizeMB(d.size || d.data?.size) };
                  }
              });
              const r2Url = d.direct_url || d.data?.direct_url
                  || (downloads.find(x => x.server === 'direct_r2') || downloads.find(x => x.server !== 'pixeldrain'))?.url;
              if (r2Url) sources.push({
                  name: 'Direct R2 Server',
                  get: async () => ({ url: r2Url, fileName: fname, sizeMB: parseSizeMB(d.size || d.data?.size) })
              });
              if (!sources.length) throw new Error('Download link නෑ');

              await dlSem.acquire();          // shared limit: MAX_PARALLEL_DL
              let lf = '';
              try {
                  await fs.ensureDir(TMP);
                  lf = path.join(TMP, `cine_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.mp4`);

                  let file = null, stats = null, lastErr = null;
                  for (const src of sources) {
                      try {
                          file = await src.get();

                          // ⚠️ 2GB+ → link only
                          if (file.sizeMB > 2000) {
                              return await socket.sendMessage(sender, {
                                  text: `⚠️ *File එක 2GB ඉක්මවයි!*\n\n${meta.icon} ${meta.title}\n${meta.extra || ''}\n📦 ${file.sizeMB.toFixed(2)} MB\n\n🔗 *Direct Link:*\n${file.url}\n\n_IDM එකෙන් download කරන්න._\n> ${FT}`
                              }, { quoted: replyMek });
                          }

                          await socket.sendMessage(sender, { text: `📥 *Downloading from ${src.name}...* (0%)` }, { quoted: replyMek });
                          let lastPctMsg = 0;
                          stats = await downloadToServer(file.url, lf, (pct) => {
                              if (pct >= lastPctMsg + 25) {
                                  lastPctMsg = pct;
                                  socket.sendMessage(sender, { text: `📥 *Downloading...* (${pct}%)` }).catch(() => {});
                              }
                          });
                          console.log(`[CineSubz] ✅ Downloaded via ${src.name}`);
                          break;
                      } catch (e) {          // resolve හෝ download fail -> ඊළඟ source එක
                          lastErr = e;
                          console.log(`[CineSubz] ${src.name} failed:`, e.message);
                      }
                  }
                  if (!stats) throw lastErr || new Error('Download fail');

                  await socket.sendMessage(sender, {
                      document: { url: lf },
                      mimetype: 'video/mp4',
                      fileName: file.fileName,
                      caption: `✅ *CINESUBZ*\n\n${meta.icon} ${meta.title}\n${meta.extra || ''}\n📦 ${(stats.size / 1024 / 1024).toFixed(1)} MB\n> ${FT}`
                  }, { quoted: replyMek });
                  await socket.sendMessage(sender, { react: { text: '✅', key: replyMek.key } });
              } finally {
                  dlSem.release();
                  if (lf) await fs.remove(lf).catch(() => {});
              }

          } catch (e) {
              console.error('CineSubz download error:', e.message);
              await socket.sendMessage(sender, {
                  text: `❌ දෝෂයක්: ${e.message}\n\n🔗 *Fallback Link:*\n${selUrl}`
              }, { quoted: replyMek });
          }
      };

      try {
          await socket.sendMessage(sender, { text: '🔍 𝙎𝙚𝙖𝙧𝙘𝙝𝙞𝙣𝙜 𝘾𝙞𝙣𝙚𝙎𝙪𝙗𝙯...' }, { quoted: msg });

          // ═══ SEARCH ═══
          const sRes = await axios.get(`${BASE}/v1/cine/search`, {
              params: { q, api_key: KEY }, timeout: 30000
          });
          const list = (sRes.data?.results || []).slice(0, 20);

          if (!list.length) {
              await socket.sendMessage(sender, {
                  image: logoContent(),
                  caption: formatMessage(
                      '❌ NO RESULTS',
                      `*"${q}" සඳහා ප්‍රතිඵල හමු නොවීය!*`,
                      FT
                  )
              }, { quoted: msg });
              return;
          }

          let lt = `🎬 *CINESUBZ : _${q}_*\n╭──────●➤\n*🔢 ʀᴇᴘʟʏ ɴᴜᴍʙᴇʀ*\n╰──────────●➤\n\n`;
          list.forEach((it, i) => {
              const ic = it.type === 'tvshow' ? '📺' : '🎥';
              lt += `*${ic} ${i + 1}.* ${it.title}\n`;
              lt += `    ↳ _${it.year || 'N/A'} • ${it.quality || it.rating || 'N/A'}_\n`;
          });
          lt += `\n> ${FT}`;

          const sMsg = await socket.sendMessage(sender, {
              image: posterOr(list[0].poster),
              caption: lt
          }, { quoted: msg });
          const sID = sMsg.key.id;

          timeouts.push(setTimeout(clearAll, 300000)); // 5min

          // ═══ USER PICKS RESULT ═══
          const onSelect = async ({ messages }) => {
              const m = messages?.[0];
              if (!m?.message || m.key.remoteJid !== sender) return;
              const t = (m.message.conversation || m.message.extendedTextMessage?.text || '').trim();
              if (m.message.extendedTextMessage?.contextInfo?.stanzaId !== sID) return;

              const idx = parseInt(t) - 1;
              if (isNaN(idx) || idx < 0 || idx >= list.length) {
                  return socket.sendMessage(sender, { text: `❌ 1-${list.length} අතර අංකයක් දෙන්න!` }, { quoted: m });
              }

              socket.ev.off('messages.upsert', onSelect);
              const chosen = list[idx];
              const isTv = chosen.type === 'tvshow';

              await socket.sendMessage(sender, { text: '⏳ 𝙁𝙚𝙩𝙘𝙝𝙞𝙣𝙜 𝙙𝙚𝙩𝙖𝙞𝙡𝙨...' }, { quoted: m });

              try {
                  // ═══════════════════════════════════════
                  // 📺 TV SHOW FLOW
                  // ═══════════════════════════════════════
                  if (isTv) {
                      const tvRes = await axios.get(`${BASE}/v1/cine/tvshow`, {
                          params: { url: chosen.url, api_key: KEY }, timeout: 60000
                      });
                      const info = tvRes.data?.data;
                      if (!info || !info.seasons?.length) throw new Error('TV show details නෑ');

                      let txt = `📺 *${info.title}*\n\n`;
                      txt += `📅 *Year:* ${info.year || 'N/A'}\n`;
                      txt += `⭐ *IMDb:* ${info.imdb_rating || info.rating || 'N/A'}\n`;
                      if (info.genres?.length) txt += `🎭 *Genres:* ${info.genres.join(', ')}\n`;
                      txt += `📀 *Seasons:* ${info.total_seasons || 0} | *Episodes:* ${info.total_episodes || 0}\n\n`;
                      if (info.description) txt += `📖 _${info.description.substring(0, 200)}..._\n\n`;
                      txt += `*╭──────●➤*\n*📀 SELECT SEASON*\n*╰──────────●➤*\n\n`;
                      info.seasons.forEach((s, i) => {
                          txt += `*${i + 1}.* Season ${s.season} — _${s.total_episodes} episodes_\n`;
                      });
                      txt += `\n> ${FT}`;

                      const tvMsg = await socket.sendMessage(sender, {
                          image: posterOr(info.poster || chosen.poster),
                          caption: txt
                      }, { quoted: m });
                      const tvID = tvMsg.key.id;

                      // ═══ PICK SEASON ═══
                      const onSeason = async ({ messages: sm }) => {
                          const smm = sm?.[0];
                          if (!smm?.message || smm.key.remoteJid !== sender) return;
                          const st = (smm.message.conversation || smm.message.extendedTextMessage?.text || '').trim();
                          if (smm.message.extendedTextMessage?.contextInfo?.stanzaId !== tvID) return;

                          const si = parseInt(st) - 1;
                          if (isNaN(si) || si < 0 || si >= info.seasons.length) {
                              return socket.sendMessage(sender, { text: `❌ 1-${info.seasons.length} අතර අංකයක් දෙන්න!` }, { quoted: smm });
                          }

                          socket.ev.off('messages.upsert', onSeason);
                          const season = info.seasons[si];
                          const eps = season.episodes || [];

                          if (!eps.length) {
                              return socket.sendMessage(sender, { text: '❌ මේ season එකේ episodes නෑ!' }, { quoted: smm });
                          }

                          let et = `📺 *${info.title}*\n📀 *Season ${season.season}*\n\n`;
                          et += `*╭──────●➤*\n*🎞 SELECT EPISODE*\n*╰──────────●➤*\n\n`;
                          eps.forEach((e, i) => {
                              et += `*${i + 1}.* E${e.episode} — ${e.title}${e.date ? ` _(${e.date})_` : ''}\n`;
                          });
                          et += `\n> ${FT}`;

                          const eMsg = await socket.sendMessage(sender, { text: et }, { quoted: smm });
                          const eID = eMsg.key.id;

                          // ═══ PICK EPISODE ═══
                          const onEpisode = async ({ messages: em }) => {
                              const emm = em?.[0];
                              if (!emm?.message || emm.key.remoteJid !== sender) return;
                              const et2 = (emm.message.conversation || emm.message.extendedTextMessage?.text || '').trim();
                              if (emm.message.extendedTextMessage?.contextInfo?.stanzaId !== eID) return;

                              const ei = parseInt(et2) - 1;
                              if (isNaN(ei) || ei < 0 || ei >= eps.length) {
                                  return socket.sendMessage(sender, { text: `❌ 1-${eps.length} අතර අංකයක් දෙන්න!` }, { quoted: emm });
                              }

                              socket.ev.off('messages.upsert', onEpisode);
                              const ep = eps[ei];

                              await socket.sendMessage(sender, { text: `⏳ E${ep.episode} 𝙙𝙚𝙩𝙖𝙞𝙡𝙨...` }, { quoted: emm });

                              try {
                                  const epRes = await axios.get(`${BASE}/v1/cine/episode`, {
                                      params: { url: ep.url, api_key: KEY }, timeout: 60000
                                  });
                                  const epData = epRes.data?.data;
                                  const links = epData?.download_links || [];
                                  if (!links.length) throw new Error('Download links නෑ');

                                  let qt = `📥 *${epData.title || `S${season.season}E${ep.episode}`}*\n\n`;
                                  qt += `*╭──────●➤*\n*📊 SELECT QUALITY*\n*╰──────────●➤*\n\n`;
                                  links.forEach((l, i) => {
                                      qt += `*${i + 1}.* ${l.meta || l.type || 'Download'}\n`;
                                  });
                                  qt += `\n> ${FT}`;

                                  const qMsg = await socket.sendMessage(sender, { text: qt }, { quoted: emm });
                                  const qID = qMsg.key.id;

                                  // ═══ PICK QUALITY → DOWNLOAD ═══
                                  const onQuality = async ({ messages: qm }) => {
                                      const qmm = qm?.[0];
                                      if (!qmm?.message || qmm.key.remoteJid !== sender) return;
                                      const qt2 = (qmm.message.conversation || qmm.message.extendedTextMessage?.text || '').trim();
                                      if (qmm.message.extendedTextMessage?.contextInfo?.stanzaId !== qID) return;

                                      const qi = parseInt(qt2) - 1;
                                      if (isNaN(qi) || qi < 0 || qi >= links.length) {
                                          return socket.sendMessage(sender, { text: `❌ 1-${links.length} අතර අංකයක් දෙන්න!` }, { quoted: qmm });
                                      }

                                      clearAll();
                                      const sel = links[qi];

                                      await fetchAndSend(sel.url, {
                                          icon: '📺',
                                          title: info.title,
                                          extra: `📌 S${season.season}E${ep.episode} — ${ep.title}`
                                      }, qmm);
                                  };

                                  addListener(onQuality);
                                  timeouts.push(setTimeout(clearAll, 180000));
                              } catch (e) {
                                  await socket.sendMessage(sender, { text: `❌ ${e.message}` }, { quoted: emm });
                              }
                          };

                          addListener(onEpisode);
                          timeouts.push(setTimeout(clearAll, 180000));
                      };

                      addListener(onSeason);
                  }

                  // ═══════════════════════════════════════
                  // 🎥 MOVIE FLOW
                  // ═══════════════════════════════════════
                  else {
                      const mRes = await axios.get(`${BASE}/v1/cine/movie`, {
                          params: { url: chosen.url, api_key: KEY }, timeout: 60000
                      });
                      const info = mRes.data?.data || mRes.data;
                      const links = info?.download_links || [];
                      if (!info || !links.length) throw new Error('Movie downloads නෑ');

                      let txt = `🎬 *${info.title}*\n\n`;
                      txt += `📅 *Year:* ${info.year || 'N/A'}\n`;
                      txt += `⭐ *IMDb:* ${info.imdb_rating || info.rating || 'N/A'}\n`;
                      txt += `⏱ *Duration:* ${info.duration || 'N/A'}\n`;
                      txt += `🎞 *Quality:* ${info.quality || 'N/A'}\n`;
                      if (info.genres?.length) txt += `🎭 *Genres:* ${info.genres.join(', ')}\n`;
                      txt += `\n`;
                      if (info.description) txt += `📖 _${info.description.substring(0, 250)}..._\n\n`;
                      txt += `*╭──────●➤*\n*📥 SELECT QUALITY*\n*╰──────────●➤*\n\n`;
                      links.forEach((l, i) => {
                          txt += `*${i + 1}.* ${l.label || `${l.quality} • ${l.size} • ${l.language || ''}`}\n`;
                      });
                      txt += `\n> ${FT}`;

                      const mMsg = await socket.sendMessage(sender, {
                          image: posterOr(info.poster || chosen.poster),
                          caption: txt
                      }, { quoted: m });
                      const mID = mMsg.key.id;

                      // ═══ PICK QUALITY → DOWNLOAD ═══
                      const onDownload = async ({ messages: dm }) => {
                          const dmm = dm?.[0];
                          if (!dmm?.message || dmm.key.remoteJid !== sender) return;
                          const dt = (dmm.message.conversation || dmm.message.extendedTextMessage?.text || '').trim();
                          if (dmm.message.extendedTextMessage?.contextInfo?.stanzaId !== mID) return;

                          const di = parseInt(dt) - 1;
                          if (isNaN(di) || di < 0 || di >= links.length) {
                              return socket.sendMessage(sender, { text: `❌ 1-${links.length} අතර අංකයක් දෙන්න!` }, { quoted: dmm });
                          }

                          clearAll();
                          const sel = links[di];

                          await fetchAndSend(sel.url, {
                              icon: '🎬',
                              title: info.title,
                              extra: `📌 ${sel.quality || 'HD'}`
                          }, dmm);
                      };

                      addListener(onDownload);
                  }
              } catch (e) {
                  clearAll();
                  await socket.sendMessage(sender, { text: `❌ දෝෂයක්: ${e.message}` }, { quoted: m });
              }
          };

          addListener(onSelect);

      } catch (e) {
          clearAll();
          await socket.sendMessage(sender, {
              image: logoContent(),
              caption: formatMessage(
                  '❌ ERROR',
                  `*දෝෂයක් ඇතිවුණා:*\n${e.message}`,
                  FT
              )
          }, { quoted: msg });
      }
}

// ------------------------------------------------------------
//  Socket lifecycle
// ------------------------------------------------------------
async function startBot(number, res = null, attempt = 0) {
  const dir = sessionDir(number);
  await fs.ensureDir(dir);

  const old = sessions.get(number);
  if (old?.sock) { try { old.sock.ev.removeAllListeners(); old.sock.end?.(undefined); } catch { /* ignore */ } }

  const { state, saveCreds } = await useMultiFileAuthState(dir);
  const wasRegistered = !!state.creds.registered;
  const { version } = await fetchLatestBaileysVersion().catch(() => ({}));

  const ctx = {
    number, sock: null, open: false, attempt,
    settings: old?.settings || await loadSettings(number),
    owners: new Set([number, ...OWNER_ENV]),
    msgs: new Map(), editSeen: new Map(), statusSeen: new Set(), waiting: new Map(), lastWait: new Map(), cd: new Map(), gm: new Map(), lastReact: new Map(), vvSeen: new Set(),
  };
  sessions.set(number, ctx);

  const sock = makeWASocket({
    auth: state,
    ...(version ? { version } : {}),
    logger,
    printQRInTerminal: false,
    browser: Browsers.macOS('Safari'),
    markOnlineOnConnect: false,          // 👈 never marks the number "online" / touches last-seen
    syncFullHistory: false,
    generateHighQualityLinkPreview: false,
    getMessage: async k => ctx.msgs.get(`${k.remoteJid}:${k.id}`)?.msg?.message,
  });
  ctx.sock = sock;

  sock.ev.on('creds.update', async () => { await saveCreds(); scheduleBackup(number); });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    for (const m of messages) {
      try { await onMessage(ctx, m, type); }
      catch (e) { console.error(`[${number}] msg error:`, e?.message); }
    }
  });
  // 📵 anti-call
  sock.ev.on('call', async calls => {
    if (!ctx.settings.ANTI_CALL) return;
    for (const c of calls) {
      if (c.status !== 'offer' || ctx.owners.has(numOf(c.from))) continue;
      try {
        await sock.rejectCall(c.id, c.from);
        await sock.sendMessage(c.from, { text: `📵 Calls allowed na. Message ekak yawanna.${foot(ctx)}` });
      } catch { /* ignore */ }
    }
  });
  // 👋 welcome / goodbye
  sock.ev.on('group-participants.update', async ev => {
    if (!ctx.settings.WELCOME || !['add', 'remove'].includes(ev.action)) return;
    let name = 'the group';
    try { name = (await groupMeta(ctx, ev.id)).subject; } catch { /* ignore */ }
    for (const part of ev.participants || []) {
      const jid = typeof part === 'string' ? part : (part.phoneNumber || part.id);
      if (numOf(jid) === numOf(sock.user?.id)) continue;
      await sock.sendMessage(ev.id, {
        text: ev.action === 'add' ? `👋 Welcome @${numOf(jid)} to *${name}*! 🎬\n\n_${PREFIX}menu_ kiyala type karanna.${foot(ctx)}` : `😢 @${numOf(jid)} left *${name}*.${foot(ctx)}`,
        mentions: [jid],
      }).catch(() => {});
    }
  });
  // fallback path for edits (some versions deliver them here)
  sock.ev.on('messages.update', async ups => {
    for (const u of ups) {
      const em = u.update?.message?.editedMessage?.message || u.update?.message?.protocolMessage?.editedMessage;
      if (em) await onEdit(ctx, u.key, em).catch(() => {});
    }
  });

  sock.ev.on('connection.update', async ({ connection, lastDisconnect }) => {
    if (sessions.get(number) !== ctx) return;

    if (connection === 'open') {
      ctx.open = true; ctx.attempt = 0;
      console.log(`✅ [${number}] connected`);
      backupSession(number);
      await sock.sendPresenceUpdate('unavailable').catch(() => {});   // stay invisible, last-seen untouched
      if (!wasRegistered) {
        await sleep(2500);
        await sock.sendMessage(jidNormalizedUser(sock.user.id), {
          image: logoContent(),
          caption: `✅ *${botName(ctx)} CONNECTED!*\n\n👑 *Dev:* ${DEV}\n🔰 *Prefix:* ${PREFIX}\n🌐 *Web panel:* /setting → number eka dala *Send key* → login key eka methanata enawa\n\n_${PREFIX}menu kiyala type karanna_${foot(ctx)}`,
        }).catch(() => {});
      }
    }

    if (connection === 'close') {
      ctx.open = false;
      const code = lastDisconnect?.error?.output?.statusCode;
      if (code === DisconnectReason.loggedOut) {
        console.log(`🚪 [${number}] logged out - session removed`);
        sessions.delete(number);
        await fs.remove(dir).catch(() => {});
        await deleteSessionBackup(number);
        return;
      }
      const wait = code === DisconnectReason.restartRequired ? 500 : Math.min(30000, 2000 * (ctx.attempt + 1));
      console.log(`♻️ [${number}] closed (${code}) - reconnecting in ${wait}ms`);
      setTimeout(() => { if (sessions.get(number) === ctx) startBot(number, null, ctx.attempt + 1).catch(e => console.error('reconnect failed:', e?.message)); }, wait);
    }
  });

  // ----- pairing code for brand-new sessions -----
  if (!state.creds.registered && res) {
    await sleep(1500);
    try {
      const code = await sock.requestPairingCode(number);
      if (!res.headersSent) res.json({ code: String(code).match(/.{1,4}/g)?.join('-') || code });
    } catch (e) {
      console.error(`[${number}] pairing code error:`, e?.message);
      sessions.delete(number);
      try { sock.ev.removeAllListeners(); sock.end?.(undefined); } catch { /* ignore */ }
      await fs.remove(dir).catch(() => {});
      await deleteSessionBackup(number);
      if (!res.headersSent) res.status(500).json({ error: 'Could not create a pairing code. Check the number (with country code) and try again.' });
    }
  }
  return ctx;
}

export async function autoReconnect() {
  await fs.ensureDir(SESS_DIR);
  await restoreSessionsFromDb();                       // 🔐 redeploy wiped the disk? bring the logins back from MongoDB
  await fs.ensureDir(TMP_DIR);
  cleanTemp(0);
  const dirs = (await fs.readdir(SESS_DIR)).filter(d => d.startsWith('session_'));
  for (const d of dirs) {
    const number = d.replace('session_', '');
    try {
      const creds = await fs.readJson(path.join(SESS_DIR, d, 'creds.json'));
      if (!creds.registered) { await fs.remove(path.join(SESS_DIR, d)); continue; }
      await startBot(number);
      await sleep(1500);
    } catch (e) { console.error(`restore ${number} failed:`, e?.message); }
  }
  console.log(`🔁 restored ${dirs.length} session(s)`);
  if (authCol) setInterval(backupAllSessions, 60 * 1000).unref();   // keep the backup fresh
}

async function cleanTemp(maxAge) {
  try {
    for (const f of await fs.readdir(TMP_DIR)) {
      const fp = path.join(TMP_DIR, f);
      if (Date.now() - (await fs.stat(fp)).mtimeMs > maxAge) await fs.remove(fp);
    }
  } catch { /* ignore */ }
}

// periodic housekeeping
setInterval(() => {
  const now = Date.now();
  for (const ctx of sessions.values()) {
    for (const [k, w] of ctx.waiting) if (w.exp < now) ctx.waiting.delete(k);
    for (const [k, v] of ctx.msgs) if (now - v.ts > 2 * 3600 * 1000) ctx.msgs.delete(k);
    for (const [k, t] of ctx.cd) if (now - t > 60000) ctx.cd.delete(k);
  }
  cleanTemp(3 * 3600 * 1000);
}, 60 * 1000).unref();

// ------------------------------------------------------------
//  Web pairing router  (/code)
// ------------------------------------------------------------
export const router = express.Router();
const hits = new Map();   // simple per-IP rate limit
const limited = ip => {
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter(t => now - t < 10 * 60 * 1000);
  arr.push(now); hits.set(ip, arr);
  if (hits.size > 2000) hits.clear();
  return arr.length > 6;
};

router.get('/', async (req, res) => {
  const number = String(req.query.number || '').replace(/\D/g, '');
  if (number.length < 9 || number.length > 15) return res.status(400).json({ error: 'Enter a valid WhatsApp number with country code (e.g. 94771234567).' });
  if (limited(req.ip)) return res.status(429).json({ error: 'Too many attempts. Please wait a few minutes.' });

  const cur = sessions.get(number);
  if (cur?.open) return res.status(409).json({ error: 'This number is already connected to the bot.' });
  if (cur) { try { cur.sock.ev.removeAllListeners(); cur.sock.end?.(undefined); } catch { /* ignore */ } sessions.delete(number); }

  // stale, never-registered session -> start clean
  try {
    const creds = await fs.readJson(path.join(sessionDir(number), 'creds.json'));
    if (!creds.registered) await fs.remove(sessionDir(number));
  } catch { /* no session yet */ }

  try { await startBot(number, res); }
  catch (e) {
    console.error('pair error:', e?.message);
    if (!res.headersSent) res.status(500).json({ error: 'Server error. Try again in a minute.' });
  }
});

// ---------- 🔐 web panel login: a random one-time key is sent to the owner's own WhatsApp ----------
const LOGIN_TTL = 5 * 60 * 1000, TOKEN_TTL = 12 * 3600 * 1000;
const loginKeys = new Map();     // number -> { key, exp, tries, sentAt }
const panelTokens = new Map();   // token  -> { n, exp }
const KEY_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const makeLoginKey = () => Array.from({ length: 8 }, () => KEY_CHARS[crypto.randomInt(KEY_CHARS.length)]).join('');
const normKey = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
async function issueLoginKey(ctx) {
  const key = makeLoginKey();
  await ctx.sock.sendMessage(jidNormalizedUser(ctx.sock.user.id), {
    text: `🔐 *WEB PANEL LOGIN KEY*\n\n🔑 *${key.slice(0, 4)}-${key.slice(4)}*\n\n⏳ Valid for 5 minutes • one use only\n🌐 ${PUBLIC_URL ? `${PUBLIC_URL}/setting` : 'Open /setting on your bot website'}\n\n_Oya request karey naththam me message eka ignore karanna._${foot(ctx)}`,
  });
  loginKeys.set(ctx.number, { key, exp: Date.now() + LOGIN_TTL, tries: 0, sentAt: Date.now() });
}
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of loginKeys) if (v.exp < now) loginKeys.delete(k);
  for (const [k, v] of panelTokens) if (v.exp < now) panelTokens.delete(k);
}, 10 * 60 * 1000).unref();

// ---------- 🌐 /setting panel API (session token from the WhatsApp key, or the optional ADMIN_KEY) ----------
const ADMIN_KEY = process.env.ADMIN_KEY || '';
const badAuth = new Map();
function adminGuard(req, res) {
  const n = String(req.query?.number || req.body?.number || '').replace(/\D/g, '');
  const now = Date.now();
  const fails = (badAuth.get(req.ip) || []).filter(t => now - t < 10 * 60 * 1000);
  if (fails.length >= 8) { res.status(429).json({ error: 'Too many failed attempts. Wait 10 minutes.' }); return false; }
  const tok = String(req.headers['x-session-token'] || '');
  if (tok) {
    const t = panelTokens.get(tok);
    if (t && t.exp > now && t.n === n) return true;
    if (t && t.exp <= now) panelTokens.delete(tok);
  }
  const ak = String(req.headers['x-admin-key'] || '');
  if (ak && ADMIN_KEY) {
    const k = Buffer.from(ak), a = Buffer.from(ADMIN_KEY);
    if (k.length === a.length && crypto.timingSafeEqual(k, a)) return true;
  }
  fails.push(now); badAuth.set(req.ip, fails);
  res.status(401).json({ error: tok || ak ? 'Session expired or wrong key. Please log in again.' : 'Please log in first.' });
  return false;
}
const panelData = ctx => ({
  online: ctx.open,
  defs: SETTING_DEFS.map(({ key, label, desc, group, warn }) => ({ key, label, desc, group, warn: warn || '' })),
  values: ctx.settings,
  texts: TEXT_DEFS.map(({ key, label, hint }) => ({ key, label, hint })),
  info: { botName: botName(ctx), botDefault: BOT_NAME, dev: DEV, prefix: PREFIX, movieGroup: ctx.settings.MOVIE_GROUP ? (ctx.settings.MOVIE_GROUP_NAME || 'Movie Group') : '', defaultCaption: DEFAULT_MOVIE_CAPTION },
});
router.get('/settings', (req, res) => {
  if (!adminGuard(req, res)) return;
  const n = String(req.query.number || '').replace(/\D/g, '');
  const ctx = sessions.get(n);
  if (!ctx) return res.status(404).json({ error: 'This number is not paired with the bot.' });
  res.set('Cache-Control', 'no-store').json(panelData(ctx));
});
router.post('/settings', (req, res) => {
  if (!adminGuard(req, res)) return;
  const n = String(req.body?.number || '').replace(/\D/g, '');
  if (!sessions.get(n)) return res.status(404).json({ error: 'This number is not paired with the bot.' });
  setSettings(n, req.body?.changes);
  res.json(panelData(sessions.get(n)));
});

router.post('/login/request', async (req, res) => {
  const n = String(req.body?.number || '').replace(/\D/g, '');
  if (n.length < 9 || n.length > 15) return res.status(400).json({ error: 'Enter a valid WhatsApp number with country code.' });
  const now = Date.now();
  const arr = (badAuth.get(`req:${req.ip}`) || []).filter(t => now - t < 10 * 60 * 1000);
  if (arr.length >= 6) return res.status(429).json({ error: 'Too many requests. Please wait a few minutes.' });
  const ctx = sessions.get(n);
  if (!ctx) return res.status(404).json({ error: 'This number is not paired with the bot.' });
  if (!ctx.open) return res.status(409).json({ error: 'Bot is offline right now. Try again in a moment.' });
  const prev = loginKeys.get(n);
  if (prev && now - prev.sentAt < 30000) return res.status(429).json({ error: 'A key was just sent. Wait 30 seconds before asking again.' });
  arr.push(now); badAuth.set(`req:${req.ip}`, arr);
  try { await issueLoginKey(ctx); res.json({ ok: true, expiresIn: LOGIN_TTL / 1000 }); }
  catch (e) { res.status(502).json({ error: 'Could not send the key on WhatsApp. Try again.' }); }
});

router.post('/login/verify', (req, res) => {
  const n = String(req.body?.number || '').replace(/\D/g, '');
  const now = Date.now();
  const fails = (badAuth.get(req.ip) || []).filter(t => now - t < 10 * 60 * 1000);
  if (fails.length >= 8) return res.status(429).json({ error: 'Too many failed attempts. Wait 10 minutes.' });
  const rec = loginKeys.get(n);
  if (!rec || rec.exp < now) return res.status(401).json({ error: 'No active key. Tap "Send key to WhatsApp" first.' });
  if (++rec.tries > 5) { loginKeys.delete(n); return res.status(429).json({ error: 'Too many wrong tries. Request a new key.' }); }
  const k = Buffer.from(normKey(req.body?.key)), a = Buffer.from(rec.key);
  if (k.length !== a.length || !crypto.timingSafeEqual(k, a)) {
    fails.push(now); badAuth.set(req.ip, fails);
    return res.status(401).json({ error: `Wrong key (${Math.max(0, 5 - rec.tries)} tries left).` });
  }
  loginKeys.delete(n);
  const token = crypto.randomBytes(24).toString('hex');
  panelTokens.set(token, { n, exp: now + TOKEN_TTL });
  res.json({ token, expiresIn: TOKEN_TTL / 1000 });
});

router.post('/moviegroup', async (req, res) => {
  if (!adminGuard(req, res)) return;
  const n = String(req.body?.number || '').replace(/\D/g, '');
  const ctx = sessions.get(n);
  if (!ctx) return res.status(404).json({ error: 'This number is not paired with the bot.' });
  if (!ctx.open) return res.status(409).json({ error: 'Bot is offline right now. Try again in a moment.' });
  const code = (String(req.body?.link || '').match(/chat\.whatsapp\.com\/([A-Za-z0-9]{10,32})/) || [])[1];
  if (!code) return res.status(400).json({ error: 'Enter a valid WhatsApp group invite link.' });
  try {
    const g = await resolveMovieGroup(ctx, code);
    ctx.settings.MOVIE_GROUP = g.jid; ctx.settings.MOVIE_GROUP_NAME = g.name;
    await saveSettings(n, ctx.settings);
    res.json(panelData(ctx));
  } catch (e) { res.status(400).json({ error: e.message }); }
});

router.get('/status', (req, res) => res.set('Cache-Control', 'no-store').json({
  bot: BOT_NAME, dev: DEV, online: botCount(), uptime: Math.floor(process.uptime()),
}));

router.get('/connected', (req, res) => {
  const n = String(req.query.number || '').replace(/\D/g, '');
  res.set('Cache-Control', 'no-store').json({ connected: !!sessions.get(n)?.open });
});

export { botCount };
export default router;

mountAiRoutes(router, { guard: adminGuard, sessions, ai, botName });
