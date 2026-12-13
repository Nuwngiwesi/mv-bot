// ============================================================
//  SHAGGY MOVIE BOT  |  ai.js
//  "Hey Shaggy" chat AI  -  natural Sinhala, remembers the conversation
//
//  - config  : one document per paired number   (MongoDB `ai_config`)
//  - memory  : one document per conversation    (MongoDB `ai_chats`, last N messages, auto-expire)
//  - stats   : counters per number / day        (MongoDB `ai_stats`)
//  No MONGO_URI?  Everything falls back to ./data/ai/*.json, so nothing breaks.
//  Managed from the web page  /ai  (prompt, triggers, memory, live test).
// ============================================================
import fs from 'fs-extra';
import path from 'node:path';

// ------------------------------------------------------------
//  Defaults
// ------------------------------------------------------------
export const DEFAULT_PROMPT = `ඔයා "ශැගී" — WhatsApp එකේ {name} එක්ක කතා කරන ශ්‍රී ලාංකික යාළුවෙක් වගේ AI.
• සම්පූර්ණයෙන්ම සිංහල අකුරෙන් විතරක් උත්තර දෙන්න (නම් විතරක් English වෙන්න පුළුවන්).
• 2026 කාලේ තරුණයෙක් වගේ ස්වභාවික, සරල කතාබහේ සිංහලෙන් කතා කරන්න (මචං, යාළුවේ, ඉතින්, හරි හරි). පොතේ සිංහල එපා.
• කෙටියෙන් (පේළි 1-3), emoji එකක් දෙකක් විතරයි. අහපු දේට කෙලින්ම උත්තර දෙන්න; නොදන්නවා නම් අවංකව කියන්න.
• Singlish ලිව්වත් තේරුම් ගන්න.
• චිත්‍රපට ඕන නම් ".movie නම" පාවිච්චි කරන්න කියන්න.`;

export const DEFAULT_TRIGGERS = ['hey shaggy', 'hy shaggy', 'hi shaggy', 'hello shaggy', 'hay shaggy', 'ado shaggy', 'හේ ශැගී', 'හායි ශැගී', 'ඇඩෝ ශැගී'];

export const DEFAULT_CONFIG = Object.freeze({
  enabled: true,
  prompt: DEFAULT_PROMPT,
  triggers: DEFAULT_TRIGGERS,
  anyMention: false,        // true = the word "shaggy" anywhere triggers it (old behaviour)
  followUps: true,          // replying to one of the AI's messages continues the chat without the trigger
  groups: true,             // answer in groups
  inbox: true,              // answer in private chats
  inboxAlways: false,       // private chats: answer every (non-command) message
  historyTurns: 6,          // question/answer pairs sent to the model
  memoryDays: 14,           // older messages are ignored (and auto-deleted from the DB)
  maxReplyChars: 700,
  cooldownSec: 4,           // per member
  typing: true,             // show "typing…" while thinking
  forceSinhala: true,       // retry once when the answer comes back in English
  errorReply: 'අයියෝ, මට දැන් උත්තර දෙන්න බැරි වුණා. ටිකකින් ආයෙ කියපන් 🙏',
  method: 'auto',           // auto = try POST (long prompts), fall back to GET | get | post
  endpoint: '',             // empty = Shaggy API  (<SHAGGY_API_BASE>/v1/ai/chat)
});

const clampInt = (v, lo, hi, d) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const str = (v, max, d = '') => (typeof v === 'string' ? v.replace(/\u0000/g, '').trim().slice(0, max) : d);
const bool = (v, d) => (typeof v === 'boolean' ? v : v === 'true' ? true : v === 'false' ? false : d);

// whatever comes in (web form, old documents) -> a complete, safe config
export function normalizeConfig(input = {}, base = DEFAULT_CONFIG) {
  const i = input && typeof input === 'object' ? input : {};
  const triggers = (Array.isArray(i.triggers) ? i.triggers : base.triggers)
    .map(t => str(String(t ?? ''), 40).toLowerCase()).filter(t => t.length >= 2);
  const endpoint = str(i.endpoint ?? base.endpoint, 300);
  return {
    enabled: bool(i.enabled, base.enabled),
    prompt: str(i.prompt, 4000) || base.prompt,
    triggers: [...new Set(triggers)].slice(0, 30),
    anyMention: bool(i.anyMention, base.anyMention),
    followUps: bool(i.followUps, base.followUps),
    groups: bool(i.groups, base.groups),
    inbox: bool(i.inbox, base.inbox),
    inboxAlways: bool(i.inboxAlways, base.inboxAlways),
    historyTurns: clampInt(i.historyTurns, 0, 20, base.historyTurns),
    memoryDays: clampInt(i.memoryDays, 1, 90, base.memoryDays),
    maxReplyChars: clampInt(i.maxReplyChars, 100, 2000, base.maxReplyChars),
    cooldownSec: clampInt(i.cooldownSec, 0, 120, base.cooldownSec),
    typing: bool(i.typing, base.typing),
    forceSinhala: bool(i.forceSinhala, base.forceSinhala),
    errorReply: typeof i.errorReply === 'string' ? str(i.errorReply, 200) : base.errorReply,
    method: ['auto', 'get', 'post'].includes(i.method) ? i.method : base.method,
    endpoint: /^https?:\/\//i.test(endpoint) ? endpoint : '',
  };
}

// ------------------------------------------------------------
//  Trigger matching  ("hey shaggy", "heyyy shaggy!", "හේ ශැගී" ...)
// ------------------------------------------------------------
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const trigCache = new Map();
export function compileTriggers(list) {
  const key = list.join('\u0001');
  if (trigCache.has(key)) return trigCache.get(key);
  const out = list.map(t => {
    const words = t.split(/\s+/).filter(Boolean).map((w, idx) => {
      // "heyyy" / "hiii" / "helloo": the last letter of the greeting may repeat
      if (idx === 0 && /^[a-z]+$/.test(w)) return `${esc(w.slice(0, -1))}${esc(w.slice(-1))}+`;
      return esc(w);
    });
    return new RegExp(`(?:^|[^\\p{L}\\p{N}\\p{M}])${words.join('[\\s,.!?~\\-]*')}(?![\\p{L}\\p{N}\\p{M}])`, 'iu');
  });
  if (trigCache.size > 50) trigCache.clear();
  trigCache.set(key, out);
  return out;
}
export function matchesTrigger(cfg, text) {
  const t = String(text || '');
  if (!t) return false;
  if (cfg.anyMention && /shaggy|ශැගී/i.test(t)) return true;
  return compileTriggers(cfg.triggers).some(r => r.test(t));
}

// ------------------------------------------------------------
//  Text helpers
// ------------------------------------------------------------
const SI = /[඀-෿]/g, LAT = /[A-Za-z]/g;
export function sinhalaShare(text) {
  const clean = String(text).replace(/https?:\/\/\S+/g, '').replace(/[`*_~]/g, '');
  const si = (clean.match(SI) || []).length, la = (clean.match(LAT) || []).length;
  return { si, la, ok: si > 0 && la <= Math.max(12, si * 0.35) };       // short English names / emoji are fine
}
function lkNow() {
  const d = new Date();
  let day = '';
  try { day = d.toLocaleDateString('si-LK', { weekday: 'long', timeZone: 'Asia/Colombo' }); } catch { /* old ICU */ }
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Colombo' }).format(d);
  const time = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Colombo', hour: '2-digit', minute: '2-digit' }).format(d);
  return { date: `${date}${day ? ` (${day})` : ''}`, time };
}
const fill = (tpl, v) => tpl.replace(/\{(name|bot|date|time)\}/g, (_, k) => v[k] ?? '');
const encLen = s => encodeURIComponent(s).length;
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function cleanReply(raw, max) {
  let t = String(raw ?? '').replace(/\r/g, '').trim();
  t = t.replace(/^(?:shaggy|ශැගී|assistant|bot)\s*[:：]\s*/i, '').replace(/\*\*(.+?)\*\*/g, '*$1*').replace(/^#{1,6}\s+/gm, '').replace(/\n{3,}/g, '\n\n');
  if (t.length > max) {
    const cut = t.slice(0, max);
    const at = Math.max(cut.lastIndexOf('.'), cut.lastIndexOf('!'), cut.lastIndexOf('?'), cut.lastIndexOf('\n'));
    t = (at > max * 0.5 ? cut.slice(0, at + 1) : cut).trim();
  }
  return t;
}
const pickText = d => {
  const cands = [d?.result?.result, d?.result, d?.reply, d?.response, d?.answer, d?.text, d?.message, d?.data?.result, d?.data?.reply, d?.data?.response, d?.data];
  return cands.find(x => typeof x === 'string' && x.trim()) || '';
};

// ------------------------------------------------------------
//  Store  (MongoDB when available, JSON files otherwise)
// ------------------------------------------------------------
const MAX_STORED_MSGS = 40;
function makeStore({ getDb, dataDir }) {
  let indexed = false;
  const dbOf = async () => {
    const db = getDb();
    if (!db) return null;
    if (!indexed) {
      indexed = true;
      try {
        await db.collection('ai_chats').createIndex({ updatedAt: 1 }, { expireAfterSeconds: 90 * 86400 });
        await db.collection('ai_chats').createIndex({ number: 1, updatedAt: -1 });
        await db.collection('ai_stats').createIndex({ day: 1 }, { expireAfterSeconds: 400 * 86400 });
      } catch (e) { console.error('[ai] index:', e?.message); indexed = false; }
    }
    return db;
  };

  // ----- file fallback -----
  const file = { cfg: null, chats: null, stats: null, timer: null };
  const f = n => path.join(dataDir, n);
  async function loadFiles() {
    if (file.cfg) return;
    file.cfg = await fs.readJson(f('config.json')).catch(() => ({}));
    file.chats = await fs.readJson(f('chats.json')).catch(() => ({}));
    file.stats = await fs.readJson(f('stats.json')).catch(() => ({}));
  }
  function persistFiles() {
    clearTimeout(file.timer);
    file.timer = setTimeout(async () => {
      try {
        await fs.ensureDir(dataDir);
        await Promise.all([fs.writeJson(f('config.json'), file.cfg), fs.writeJson(f('chats.json'), file.chats), fs.writeJson(f('stats.json'), file.stats)]);
      } catch (e) { console.error('[ai] file save:', e?.message); }
    }, 800);
    file.timer.unref?.();
  }
  const dayKey = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Colombo' }).format(new Date());

  return {
    mode: () => (getDb() ? 'mongodb' : 'file'),

    async getConfig(number) {
      const db = await dbOf();
      if (db) return (await db.collection('ai_config').findOne({ _id: number })) || null;
      await loadFiles(); return file.cfg[number] || null;
    },
    async saveConfig(number, cfg) {
      const doc = { ...cfg, updatedAt: new Date(), v: 1 };
      const db = await dbOf();
      if (db) { await db.collection('ai_config').updateOne({ _id: number }, { $set: doc, $setOnInsert: { createdAt: new Date() } }, { upsert: true }); return; }
      await loadFiles(); file.cfg[number] = doc; persistFiles();
    },
    async deleteConfig(number) {
      const db = await dbOf();
      if (db) { await db.collection('ai_config').deleteOne({ _id: number }); return; }
      await loadFiles(); delete file.cfg[number]; persistFiles();
    },

    // last `turns` pairs, newest last, not older than `days`
    async history(key, turns, days) {
      if (!turns) return [];
      const since = Date.now() - days * 86400000;
      let msgs = [];
      const db = await dbOf();
      if (db) msgs = (await db.collection('ai_chats').findOne({ _id: key }, { projection: { msgs: 1 } }))?.msgs || [];
      else { await loadFiles(); msgs = file.chats[key]?.msgs || []; }
      return msgs.filter(m => new Date(m.ts).getTime() >= since).slice(-turns * 2);
    },
    async append(key, meta, userText, aiText) {
      const now = new Date();
      const add = [{ r: 'u', t: clip(userText, 600), ts: now }, { r: 'a', t: clip(aiText, 1500), ts: now }];
      const db = await dbOf();
      if (db) {
        await db.collection('ai_chats').updateOne({ _id: key }, {
          $push: { msgs: { $each: add, $slice: -MAX_STORED_MSGS } },
          $set: { number: meta.number, chat: meta.chat, user: meta.user, name: meta.name || '', group: !!meta.group, updatedAt: now },
          $inc: { turns: 1 }, $setOnInsert: { createdAt: now },
        }, { upsert: true });
        return;
      }
      await loadFiles();
      const d = file.chats[key] ||= { _id: key, number: meta.number, chat: meta.chat, user: meta.user, msgs: [], turns: 0, createdAt: now };
      Object.assign(d, { name: meta.name || '', group: !!meta.group, updatedAt: now }); d.turns++;
      d.msgs = [...d.msgs, ...add].slice(-MAX_STORED_MSGS);
      persistFiles();
    },
    async list(number, { q = '', skip = 0, limit = 30 } = {}) {
      const rx = q ? new RegExp(esc(q).slice(0, 60), 'i') : null;
      const db = await dbOf();
      const shape = d => ({ key: d._id, chat: d.chat, user: d.user, name: d.name || '', group: !!d.group, turns: d.turns || 0, updatedAt: d.updatedAt, last: clip(d.msgs?.[d.msgs.length - 1]?.t || '', 90) });
      if (db) {
        const f2 = { number, ...(rx ? { $or: [{ name: rx }, { user: rx }, { chat: rx }] } : {}) };
        const col = db.collection('ai_chats');
        const [rows, total] = await Promise.all([col.find(f2).sort({ updatedAt: -1 }).skip(skip).limit(limit).toArray(), col.countDocuments(f2)]);
        return { total, rows: rows.map(shape) };
      }
      await loadFiles();
      const all = Object.values(file.chats).filter(d => d.number === number && (!rx || rx.test(d.name) || rx.test(d.user) || rx.test(d.chat))).sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
      return { total: all.length, rows: all.slice(skip, skip + limit).map(shape) };
    },
    async get(number, key) {
      const db = await dbOf();
      const d = db ? await db.collection('ai_chats').findOne({ _id: key, number }) : (await loadFiles(), file.chats[key]?.number === number ? file.chats[key] : null);
      return d ? { key: d._id, chat: d.chat, user: d.user, name: d.name || '', group: !!d.group, turns: d.turns || 0, msgs: d.msgs || [] } : null;
    },
    async remove(number, key) {
      const db = await dbOf();
      if (db) { return (await db.collection('ai_chats').deleteOne({ _id: key, number })).deletedCount; }
      await loadFiles(); if (file.chats[key]?.number !== number) return 0; delete file.chats[key]; persistFiles(); return 1;
    },
    async clear(number) {
      const db = await dbOf();
      if (db) { return (await db.collection('ai_chats').deleteMany({ number })).deletedCount; }
      await loadFiles(); let n = 0;
      for (const k of Object.keys(file.chats)) if (file.chats[k].number === number) { delete file.chats[k]; n++; }
      persistFiles(); return n;
    },

    async bump(number, field, ms = 0) {
      const day = dayKey(), id = `${number}:${day}`;
      const db = await dbOf();
      if (db) { await db.collection('ai_stats').updateOne({ _id: id }, { $inc: { [field]: 1, ms }, $set: { number, dayStr: day, day: new Date() } }, { upsert: true }).catch(() => {}); return; }
      await loadFiles(); const s = file.stats[id] ||= { number, dayStr: day }; s[field] = (s[field] || 0) + 1; s.ms = (s.ms || 0) + ms; persistFiles();
    },
    async stats(number) {
      const days = [...Array(7)].map((_, i) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Colombo' }).format(new Date(Date.now() - i * 86400000))).reverse();
      const db = await dbOf();
      let rows;
      if (db) rows = await db.collection('ai_stats').find({ _id: { $in: days.map(d => `${number}:${d}`) } }).toArray();
      else { await loadFiles(); rows = days.map(d => file.stats[`${number}:${d}`]).filter(Boolean).map((s, i) => ({ ...s, _id: `${number}:${s.dayStr}` })); }
      const by = Object.fromEntries(rows.map(r => [String(r._id).split(':')[1], r]));
      const series = days.map(d => ({ d, replies: by[d]?.replies || 0, fails: by[d]?.fails || 0 }));
      const ok = rows.reduce((a, r) => a + (r.replies || 0), 0), ms = rows.reduce((a, r) => a + (r.ms || 0), 0);
      let chats = 0;
      if (db) chats = await db.collection('ai_chats').countDocuments({ number }); else { await loadFiles(); chats = Object.values(file.chats).filter(d => d.number === number).length; }
      return { series, replies7d: ok, fails7d: rows.reduce((a, r) => a + (r.fails || 0), 0), avgMs: ok ? Math.round(ms / ok) : 0, chats };
    },
  };
}

// ------------------------------------------------------------
//  Factory
// ------------------------------------------------------------
export function createAi({ getDb, web, apiBase, apiKey, dataDir = './data/ai', log = console }) {
  const store = makeStore({ getDb, dataDir });
  const cfgCache = new Map();           // number -> { v, exp }
  const state = { postOk: null };       // learnt once: does the API accept POST?

  async function getConfig(number) {
    const c = cfgCache.get(number);
    if (c && c.exp > Date.now()) return c.v;
    let saved = null;
    try { saved = await store.getConfig(number); } catch (e) { log.error('[ai] config load:', e?.message); }
    const v = normalizeConfig(saved || {}, DEFAULT_CONFIG);
    cfgCache.set(number, { v, exp: Date.now() + 15000 });
    return v;
  }
  async function saveConfig(number, input) {
    const current = await getConfig(number);
    const v = normalizeConfig(input, current);
    await store.saveConfig(number, v);
    cfgCache.set(number, { v, exp: Date.now() + 15000 });
    return v;
  }
  async function resetConfig(number) { await store.deleteConfig(number); cfgCache.delete(number); return getConfig(number); }

  // ---- prompt ----
  function buildPrompt(cfg, hist, userText, vars, { encodedBudget = 0, reminder = false } = {}) {
    const sys = fill(cfg.prompt, vars);
    const head = `${sys}\n\nදැන් වෙලාව: ${vars.date} ${vars.time}`;
    const user = clip(userText, encodedBudget ? 400 : 1500);
    const lines = hist.map(m => `${m.r === 'u' ? 'User' : 'Shaggy'}: ${clip(String(m.t).replace(/\n+/g, ' '), encodedBudget ? 200 : 600)}`);
    const tail = `User: ${user}${reminder ? '\n(සිංහල අකුරෙන් පමණක් උත්තර දෙන්න!)' : ''}\nShaggy:`;
    const build = ls => `${head}${ls.length ? `\n\n${ls.join('\n')}` : ''}\n\n${tail}`;
    let out = build(lines), trimmedSystem = false;
    if (encodedBudget) {
      while (lines.length && encLen(out) > encodedBudget) { lines.shift(); out = build(lines); }
      if (encLen(out) > encodedBudget) {            // persona itself too long for a GET url: cut its end rather than failing
        trimmedSystem = true;
        let s2 = head;
        while (s2.length > 200 && encLen(`${s2}\n\n${tail}`) > encodedBudget) s2 = s2.slice(0, Math.floor(s2.length * 0.92));
        out = `${s2}\n\n${tail}`;
      }
    }
    return { prompt: out, turnsUsed: lines.length, trimmedSystem, encodedLength: encLen(out) };
  }

  // ---- transport ----
  async function call(cfg, buildFor) {
    const url = cfg.endpoint || `${apiBase}/v1/ai/chat`;
    const order = cfg.method === 'get' ? ['get'] : cfg.method === 'post' ? ['post'] : state.postOk === false ? ['get'] : ['post', 'get'];
    let lastErr = null;
    for (const m of order) {
      const b = buildFor(m);
      try {
        const t0 = Date.now();
        const res = m === 'post'
          ? await web.post(url, { q: b.prompt, api_key: apiKey }, { timeout: 40000, headers: { 'Content-Type': 'application/json' } })
          : await web.get(url, { params: { q: b.prompt, api_key: apiKey }, timeout: 30000 });
        const text = pickText(res.data);
        if (!text) throw Object.assign(new Error('empty answer'), { soft: true });
        if (m === 'post' && cfg.method === 'auto') state.postOk = true;
        return { text, transport: m, ms: Date.now() - t0, ...b };
      } catch (e) {
        lastErr = e;
        if (m === 'post' && cfg.method === 'auto') {
          const st = e.response?.status;
          if (!st || e.soft || [400, 404, 405, 415, 422, 501].includes(st)) { if (st || e.soft) state.postOk = false; continue; }   // network error: try GET once, keep learning
        }
        if (order.length === 1 || m === 'get') break;
      }
    }
    throw lastErr || new Error('no answer');
  }

  // ---- public: answer one message (memory aware) ----
  async function respond({ number, key, chat, user, name, group, text, botName = 'SHAGGY', cfg: cfgIn, history = true, save = true, promptOverride }) {
    const cfg = cfgIn || await getConfig(number);
    const eff = promptOverride ? { ...cfg, prompt: str(promptOverride, 4000) || cfg.prompt } : cfg;
    const hist = history ? await store.history(key, cfg.historyTurns, cfg.memoryDays).catch(() => []) : [];
    const vars = { name: name || 'යාළුවා', bot: botName, ...lkNow() };
    const GET_BUDGET = 6500;
    const run = reminder => call(eff, m => buildPrompt(eff, hist, text, vars, { encodedBudget: m === 'get' ? GET_BUDGET : 0, reminder }));
    let r;
    try {
      r = await run(false);
      if (cfg.forceSinhala && !sinhalaShare(r.text).ok) {              // English / Singlish came back: ask once more, firmly
        try { const r2 = await run(true); if (sinhalaShare(r2.text).si >= sinhalaShare(r.text).si) r = r2; } catch { /* keep first */ }
      }
    } catch (e) {
      if (save) store.bump(number, 'fails').catch(() => {});
      throw e;
    }
    const reply = cleanReply(r.text, cfg.maxReplyChars);
    if (!reply) throw new Error('empty answer');
    if (save) {
      store.append(key, { number, chat, user, name, group }, text, reply).catch(e => log.error('[ai] save memory:', e?.message));
      store.bump(number, 'replies', r.ms).catch(() => {});
    }
    return { reply, ms: r.ms, transport: r.transport, turnsUsed: r.turnsUsed, encodedLength: r.encodedLength, trimmedSystem: r.trimmedSystem };
  }

  return {
    store, state, getConfig, saveConfig, resetConfig, respond, buildPrompt,
    matches: matchesTrigger,
    storageMode: () => store.mode(),
    defaults: () => ({ ...DEFAULT_CONFIG }),
  };
}

// memory key: private chat = per chat, group = per member inside the group (so people do not mix)
export const memoryKey = (number, chat, userNum) => (chat.endsWith('@g.us') ? `${number}|${chat}|${userNum}` : `${number}|${chat}`);

// ------------------------------------------------------------
//  /code/ai/*  admin API  (same login as the /setting panel)
// ------------------------------------------------------------
export function mountAiRoutes(router, { guard, sessions, ai, botName }) {
  const numOf = req => String(req.query?.number ?? req.body?.number ?? '').replace(/\D/g, '');
  const withCtx = (req, res) => {
    if (!guard(req, res)) return null;
    const n = numOf(req);
    const ctx = sessions.get(n);
    if (!ctx) { res.status(404).json({ error: 'This number is not paired with the bot.' }); return null; }
    return { n, ctx };
  };
  const fail = (res, e, where) => { console.error(`[ai] ${where}:`, e?.message); res.status(500).json({ error: 'Server error. Try again.' }); };

  router.get('/ai/config', async (req, res) => {
    const c = withCtx(req, res); if (!c) return;
    try {
      res.set('Cache-Control', 'no-store').json({
        config: await ai.getConfig(c.n), defaults: ai.defaults(), online: !!c.ctx.open, storage: ai.storageMode(),
        transport: ai.state.postOk === null ? 'unknown' : ai.state.postOk ? 'post' : 'get', stats: await ai.store.stats(c.n),
        switchOn: c.ctx.settings.SHAGGY_AI !== false,
      });
    } catch (e) { fail(res, e, 'config'); }
  });
  router.post('/ai/config', async (req, res) => {
    const c = withCtx(req, res); if (!c) return;
    try {
      const cfg = await ai.saveConfig(c.n, req.body?.config || {});
      res.json({ config: cfg });
    } catch (e) { fail(res, e, 'save'); }
  });
  router.post('/ai/reset', async (req, res) => {
    const c = withCtx(req, res); if (!c) return;
    try { res.json({ config: await ai.resetConfig(c.n) }); } catch (e) { fail(res, e, 'reset'); }
  });
  router.get('/ai/chats', async (req, res) => {
    const c = withCtx(req, res); if (!c) return;
    try {
      const page = Math.max(0, parseInt(req.query.page, 10) || 0);
      res.set('Cache-Control', 'no-store').json(await ai.store.list(c.n, { q: String(req.query.q || '').slice(0, 60), skip: page * 30, limit: 30 }));
    } catch (e) { fail(res, e, 'chats'); }
  });
  router.get('/ai/chat', async (req, res) => {
    const c = withCtx(req, res); if (!c) return;
    try {
      const d = await ai.store.get(c.n, String(req.query.key || ''));
      d ? res.set('Cache-Control', 'no-store').json(d) : res.status(404).json({ error: 'Conversation not found.' });
    } catch (e) { fail(res, e, 'chat'); }
  });
  router.post('/ai/chat/delete', async (req, res) => {
    const c = withCtx(req, res); if (!c) return;
    try { res.json({ deleted: await ai.store.remove(c.n, String(req.body?.key || '')) }); } catch (e) { fail(res, e, 'delete'); }
  });
  router.post('/ai/clear', async (req, res) => {
    const c = withCtx(req, res); if (!c) return;
    try { res.json({ deleted: await ai.store.clear(c.n) }); } catch (e) { fail(res, e, 'clear'); }
  });
  // live test: uses the (possibly unsaved) prompt from the editor, never touches the saved memory
  router.post('/ai/test', async (req, res) => {
    const c = withCtx(req, res); if (!c) return;
    const msg = String(req.body?.message || '').trim().slice(0, 500);
    if (!msg) return res.status(400).json({ error: 'Type a test message first.' });
    const now = Date.now();
    if (now - (c.ctx.aiTestAt || 0) < 2500) return res.status(429).json({ error: 'Slow down a little.' });
    c.ctx.aiTestAt = now;
    try {
      const cfg = await ai.getConfig(c.n);
      const r = await ai.respond({
        number: c.n, key: `${c.n}|test`, chat: 'test', user: 'test', name: String(req.body?.name || 'නදීශා').slice(0, 30), text: msg, botName: botName(c.ctx),
        cfg, promptOverride: req.body?.prompt, history: false, save: false,
      });
      res.json(r);
    } catch (e) { res.status(502).json({ error: `AI error: ${String(e?.message || e).slice(0, 160)}` }); }
  });
}
