// ============================================================
//  SHAGGY MOVIE BOT  |  DEV BY NETHUM AKASH
//  index.js : web server + request analyzer + bot bootstrap
// ============================================================
import express from 'express';
import compression from 'compression';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';
import dotenv from 'dotenv';
import { router as pairRouter, autoReconnect, botCount } from './pair.js';

dotenv.config();
EventEmitter.defaultMaxListeners = 200;

const __dir = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 8000;
const app = express();

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(compression());
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'X-Frame-Options': 'SAMEORIGIN',
  });
  next();
});

// ---------- 📊 Request analyzer ----------
const stats = {
  started: Date.now(),
  total: 0,
  totalMs: 0,
  byPath: new Map(),
  byStatus: {},
  byMethod: {},
  visitors: new Set(),
  recent: [],   // last 40 requests (no IPs, no query strings)
  stamps: [],   // timestamps for requests-per-minute
};
// polling endpoints used by the page itself are not counted
const QUIET = new Set(['/analytics', '/code/status', '/code/connected', '/healthz']);

app.use((req, res, next) => {
  const t0 = process.hrtime.bigint();
  res.on('finish', () => {
    if (QUIET.has(req.path)) return;
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    const p = req.path.length > 60 ? req.path.slice(0, 60) + '…' : req.path;
    stats.total++;
    stats.totalMs += ms;
    stats.byPath.set(p, (stats.byPath.get(p) || 0) + 1);
    if (stats.byPath.size > 300) stats.byPath.delete(stats.byPath.keys().next().value);
    const sc = String(res.statusCode).charAt(0) + 'xx';
    stats.byStatus[sc] = (stats.byStatus[sc] || 0) + 1;
    stats.byMethod[req.method] = (stats.byMethod[req.method] || 0) + 1;
    const ip = req.headers['x-forwarded-for'] || req.ip || '';
    stats.visitors.add(crypto.createHash('sha1').update(ip + (req.headers['user-agent'] || '')).digest('hex').slice(0, 10));
    if (stats.visitors.size > 5000) stats.visitors.clear();
    stats.recent.unshift({ t: Date.now(), m: req.method, p, s: res.statusCode, ms: Math.round(ms) });
    if (stats.recent.length > 40) stats.recent.pop();
    stats.stamps.push(Date.now());
    if (stats.stamps.length > 600) stats.stamps.shift();
  });
  next();
});

app.get('/analytics', (req, res) => {
  const now = Date.now();
  res.set('Cache-Control', 'no-store').json({
    uptime: Math.floor(process.uptime()),
    bots: botCount(),
    total: stats.total,
    unique: stats.visitors.size,
    avgMs: stats.total ? Math.round(stats.totalMs / stats.total) : 0,
    rpm: stats.stamps.filter(t => now - t < 60000).length,
    byStatus: stats.byStatus,
    byMethod: stats.byMethod,
    top: [...stats.byPath.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([path, count]) => ({ path, count })),
    recent: stats.recent.slice(0, 15),
  });
});

app.get('/healthz', (req, res) => res.json({ ok: true }));

// ---------- Routes ----------
app.use(express.json({ limit: '100kb' }));
app.use('/code', pairRouter);
app.get(['/', '/pair', '/setting'], (req, res) => res.sendFile(path.join(__dir, 'main.html')));
app.get('/ai', (req, res) => res.sendFile(path.join(__dir, 'ai.html')));

app.use((req, res) => res.status(404).json({ error: 'Not found' }));

// ---------- Safety nets ----------
process.on('uncaughtException', e => console.error('uncaughtException:', e?.message || e));
process.on('unhandledRejection', e => console.error('unhandledRejection:', e?.message || e));

app.listen(PORT, async () => {
  console.log(`
╔══════════════════════════════════════╗
║        🎬  SHAGGY MOVIE BOT  🎬       ║
║        DEV BY  NETHUM AKASH          ║
╠══════════════════════════════════════╣
║  🌐 http://localhost:${String(PORT).padEnd(16)}║
╚══════════════════════════════════════╝`);
  await autoReconnect();
});
