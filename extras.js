// ============================================================
//  SHAGGY MOVIE BOT  |  extras.js
//  System / media / tools / admin / AI / downloader commands
//  (ported from the SHAGGY switch-case bot to the mv-bot structure)
//
//  handleExtras(D) -> true when the command was handled here
// ============================================================
import os from 'node:os';

const COMMANDS = new Set([
  'alive', 'ping', 'system', 'bots', 'sessions', 'jid', 'owner', 'groupinfo', 'ginfo', 'tagall', 'everyone',
  'sticker', 's', 'toimg', 'toimage', 'calc', 'calculate', 'weather', 'qr', 'qrcode', 'short', 'shorten', 'tinyurl',
  'set', 'adauto', 'addauto', 'delauto', 'autorep', 'autoreplies', 'reset', 'resetsession', 'restart', 'reboot', 'stop', 'shutdown',
  'ai', 'chat', 'gpt', 'shaggy', 'gdl', 'gdrive', 'gd', 'ytmp3', 'mp3', 'ytmp4', 'mp4', 'ytv', 'yts', 'ytsearch', 'tt2', 'tiktokdl', 'ttsearch',
]);
export const isExtraCommand = cmd => COMMANDS.has(cmd);

// settings the owner can change with  .set KEY value   (name in the old bot -> key in mv-bot)
const SET_TEXT = { BOT_NAME: 'BOT_NAME', BOT_FOOTER: 'FOOTER', FOOTER: 'FOOTER', MOVIE_FOOTER: 'MOVIE_FOOTER', MOVIE_CAPTION: 'MOVIE_CAPTION' };
const SET_BOOL = {
  STATUS_VIEW: 'STATUS_VIEW', AUTO_LIKE: 'STATUS_LIKE', ANTI_DELETE: 'ANTI_DELETE', ALWAYS_MSG_SEEN: 'AUTO_READ',
  AUTO_TYPING: 'AUTO_TYPING', AUTO_RECORDING: 'AUTO_RECORDING',
};
const TRUE = ['true', 'on', '1', 'yes', 'enable'], FALSE = ['false', 'off', '0', 'no', 'disable'];
const safeFile = s => String(s || 'file').replace(/[^a-zA-Z0-9 ._-]/g, '_').slice(0, 60);
const streamToBuffer = async stream => { const c = []; for await (const x of stream) c.push(x); return Buffer.concat(c); };

export async function handleExtras(D) {
  const { ctx, chat, msg, cmd, args, isOwner, sender, p } = D;
  if (!COMMANDS.has(cmd)) return false;

  const { sock } = ctx;
  const { web, fs, path, PREFIX, DEV, SHAGGY_PROXY: BASE, SHAGGY_KEY: KEY, botName, logoContent, numOf, clip, fmtUptime, groupMeta, idsOf } = D;
  const FT = ctx.settings.FOOTER || `${botName(ctx)} • DEV BY ${DEV}`;
  const reply = t => sock.sendMessage(chat, { text: t }, { quoted: msg });
  const react = (e, key = msg.key) => sock.sendMessage(chat, { react: { text: e, key } }).catch(() => {});
  const ownerOnly = async () => { await reply('❌ *Owner only!*'); return true; };
  const isGroup = chat.endsWith('@g.us');
  const box = (title, body) => D.formatMessage(title, body, FT);

  switch (cmd) {
    // ═════════════ ⚡ SYSTEM / INFO ═════════════
    case 'alive': {
      const u = process.uptime();
      await sock.sendMessage(chat, {
        image: logoContent(),
        caption: `✨ *${botName(ctx)} IS ALIVE* ✨\n\n╭──────●➤\n  ⏱️ *Uptime:* ${Math.floor(u / 86400)}d ${Math.floor((u % 86400) / 3600)}h ${Math.floor((u % 3600) / 60)}m ${Math.floor(u % 60)}s\n  🌐 *Mode:* ${ctx.settings.PRIVATE_MODE ? 'private' : 'public'}\n  🔖 *Prefix:* ${PREFIX}\n  📡 *Status:* ✅ Online\n  💻 *Platform:* ${process.platform} ${process.arch}\n╰──────●➤\n\n> ${FT}`,
      }, { quoted: msg });
      return true;
    }

    case 'ping': {
      const start = Date.now();
      await reply('🏓 *Pinging...*');
      const latency = Date.now() - start;
      const speed = latency < 100 ? '⚡ Excellent' : latency < 300 ? '🟢 Good' : latency < 800 ? '🟡 Average' : '🔴 Slow';
      await reply(`🏓 *PONG!*\n\n╭──────●➤\n  ⚡ *Latency:* ${latency} ms\n  📶 *Speed:* ${speed}\n  🕐 *Time:* ${new Date().toLocaleTimeString('en-GB', { timeZone: 'Asia/Colombo' })}\n╰──────●➤\n\n> ${FT}`);
      return true;
    }

    case 'system': {
      const up = process.uptime();
      const totalMem = (os.totalmem() / 1024 ** 3).toFixed(2), freeMem = (os.freemem() / 1024 ** 3).toFixed(2);
      const usedMem = (totalMem - freeMem).toFixed(2);
      const cpu = os.cpus()[0]?.model || 'Unknown';
      await reply(box('💻 SYSTEM INFO',
        `🖥️ *OS:* ${os.type()} ${os.release()}\n🔧 *Arch:* ${os.arch()}\n🧠 *CPU:* ${cpu.substring(0, 40)}\n⚙️ *Cores:* ${os.cpus().length}\n\n💾 *Total RAM:* ${totalMem} GB\n🔵 *Used:* ${usedMem} GB\n🟢 *Free:* ${freeMem} GB\n\n⏱️ *Bot Uptime:* ${Math.floor(up / 3600)}h ${Math.floor((up % 3600) / 60)}m\n📦 *Node:* ${process.version}`));
      return true;
    }

    case 'bots': case 'sessions': {
      if (!isOwner) return ownerOnly();
      const all = [...D.sessions.values()];
      let txt = `🤖 *ACTIVE BOT SESSIONS (${all.length})*\n\n`;
      all.forEach((c, i) => { txt += `${i + 1}. +${c.number} ${c.open ? '🟢' : '🔴'}\n`; });
      await reply(`${txt}\n> ${FT}`);
      return true;
    }

    case 'jid': {
      await reply(box('🆔 JID INFO',
        `💬 *Chat JID:*\n\`${chat}\`\n\n👤 *Sender JID:*\n\`${sender}\`\n\n🤖 *Bot JID:*\n\`${sock.user?.id}\`\n\n📱 *Sender Number:* ${numOf(sender)}\n\n👥 *Is Group:* ${isGroup ? 'Yes' : 'No'}`));
      return true;
    }

    case 'owner': {
      const ownerNum = D.OWNER_ENV[0] || ctx.number;
      const vcard = `BEGIN:VCARD\nVERSION:3.0\nFN:Bot Owner\nORG:${DEV}\nTEL;type=CELL;type=VOICE;waid=${ownerNum}:+${ownerNum}\nEND:VCARD`;
      await sock.sendMessage(chat, { contacts: { displayName: 'Bot Owner', contacts: [{ vcard }] } }, { quoted: msg });
      return true;
    }

    case 'groupinfo': case 'ginfo': {
      if (!isGroup) { await reply('❌ *Group only!*'); return true; }
      const gm = await groupMeta(ctx, chat);
      const parts = gm.participants || [];
      await reply(box('👥 GROUP INFO',
        `📛 *Name:* ${gm.subject || 'N/A'}\n👤 *Members:* ${parts.length}\n👑 *Admins:* ${parts.filter(x => x.admin).length}\n🆔 *Group ID:* \`${chat}\`\n\n📝 *Description:*\n${gm.desc?.substring(0, 300) || 'No description'}`));
      return true;
    }

    case 'tagall': case 'everyone': {
      if (!isGroup) { await reply('❌ *Group only!*'); return true; }
      const gm = await groupMeta(ctx, chat);
      const parts = gm.participants || [];
      const admins = new Set(parts.filter(x => x.admin).flatMap(idsOf));
      const who = [numOf(sender), numOf(msg.key.participantAlt), numOf(msg.key.participant)].filter(Boolean);
      if (!isOwner && !who.some(i => admins.has(i))) { await reply('❌ *Admin only!*'); return true; }
      let t = `📢 *${args.join(' ') || '📢 Attention Everyone!'}*\n\n`;
      parts.forEach((x, i) => { t += `${i + 1}. @${numOf(x.phoneNumber || x.id)}\n`; });
      await sock.sendMessage(chat, { text: `${t}\n> ${FT}`, mentions: parts.map(x => x.id) }, { quoted: msg });
      return true;
    }

    // ═════════════ 🎨 MEDIA ═════════════
    case 'sticker': case 's': case 'toimg': case 'toimage': {
      const toImg = cmd === 'toimg' || cmd === 'toimage';
      // the replied-to message, else the message itself (image sent with the command as caption)
      const src = p.quoted ? D.unwrap(p.quoted) : p.m;
      const key = p.quoted ? { remoteJid: chat, id: p.stanzaId, participant: p.ctx?.participant, fromMe: false } : msg.key;
      const media = toImg ? src.stickerMessage : (src.imageMessage || src.stickerMessage);
      if (!media) {
        await reply(toImg ? '❌ *Sticker එකක් reply කරන්න!*' : src.videoMessage ? '❌ *Video stickers support නෑ. Image එකක් හෝ Sticker එකක් reply කරන්න!*' : '❌ *Image හෝ Sticker එකක් reply කරන්න!*');
        return true;
      }
      let sharp;
      try { sharp = (await import('sharp')).default; }
      catch { await reply('❌ *sharp* package එක install කරලා නෑ. Server එකේ `npm install` run කරන්න.'); return true; }
      try {
        await react('🎨');
        const buf = await D.downloadMediaMessage({ key, message: src }, 'buffer', {}, { logger: D.logger, reuploadRequest: sock.updateMediaMessage });
        if (toImg) {
          const png = await sharp(buf).png().toBuffer();
          await sock.sendMessage(chat, { image: png, caption: `✅ *Sticker → Image*\n> ${FT}` }, { quoted: msg });
        } else {
          const webp = await sharp(buf).resize(512, 512, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).webp({ quality: 80 }).toBuffer();
          await sock.sendMessage(chat, { sticker: webp }, { quoted: msg });
        }
        await react('✅');
      } catch (e) { await reply(`❌ *${toImg ? 'Error' : 'Sticker error'}:* ${e.message}`); }
      return true;
    }

    // ═════════════ 🛠️ TOOLS ═════════════
    case 'calc': case 'calculate': {
      if (!args.length) { await reply('❌ *Usage:* `.calc 2+2*3`'); return true; }
      const expr = args.join(' ').replace(/[^0-9+\-*/(). %]/g, '').slice(0, 120);
      try {
        // only digits and operators survive the filter above
        const result = Function(`"use strict"; return (${expr})`)();
        if (typeof result !== 'number' || !Number.isFinite(result)) throw new Error('bad');
        await reply(`🧮 *${expr}* = *${result}*`);
      } catch { await reply('❌ *Invalid math expression!*'); }
      return true;
    }

    case 'weather': {
      if (!args.length) { await reply('❌ *Usage:* `.weather Colombo`'); return true; }
      const city = args.join(' ');
      try {
        await react('🌤️');
        const res = await web.get(`https://wttr.in/${encodeURIComponent(city)}?format=j1`, { timeout: 15000 });
        const cur = res.data.current_condition[0];
        await reply(box(`🌤️ WEATHER — ${city}`,
          `🌡️ *Temp:* ${cur.temp_C}°C (Feels ${cur.FeelsLikeC}°C)\n☁️ *Condition:* ${cur.weatherDesc[0].value}\n💧 *Humidity:* ${cur.humidity}%\n💨 *Wind:* ${cur.windspeedKmph} km/h\n👁️ *Visibility:* ${cur.visibility} km`));
      } catch (e) { await reply(`❌ *Weather error:* ${e.message}`); }
      return true;
    }

    case 'qr': case 'qrcode': {
      if (!args.length) { await reply('❌ *Usage:* `.qr text or url`'); return true; }
      const t = args.join(' ');
      await sock.sendMessage(chat, {
        image: { url: `https://api.qrserver.com/v1/create-qr-code/?size=500x500&data=${encodeURIComponent(t)}` },
        caption: `🔳 *QR Generated*\n📝 \`${t}\`\n\n> ${FT}`,
      }, { quoted: msg });
      return true;
    }

    case 'short': case 'shorten': case 'tinyurl': {
      if (!args.length || !/^https?:\/\//i.test(args[0])) { await reply('❌ *Usage:* `.short https://example.com/long-url`'); return true; }
      try {
        const res = await web.get(`https://tinyurl.com/api-create.php?url=${encodeURIComponent(args[0])}`);
        await reply(box('🔗 URL SHORTENED', `📎 *Original:*\n${args[0]}\n\n✨ *Short URL:*\n${res.data}`));
      } catch (e) { await reply(`❌ *Error:* ${e.message}`); }
      return true;
    }

    // ═════════════ ⚙️ ADMIN ═════════════
    case 'set': {
      if (!isOwner) return ownerOnly();
      const s = ctx.settings;
      if (!args.length) {
        await reply(`⚙️ *BOT SETTINGS PANEL*\n\n╭──────●➤\n  🌐 *MODE:* \`${s.PRIVATE_MODE ? 'private' : 'public'}\`\n  📸 *STATUS_VIEW:* \`${!!s.STATUS_VIEW}\`\n  ❤️ *AUTO_LIKE:* \`${!!s.STATUS_LIKE}\`\n  🗑️ *ANTI_DELETE:* \`${!!s.ANTI_DELETE}\`\n  👀 *ALWAYS_MSG_SEEN:* \`${!!s.AUTO_READ}\`\n  🤖 *BOT_NAME:* \`${botName(ctx)}\`\n╰──────●➤\n\n*📝 Change:* \`.set KEY value\`\n\n*Examples:*\n\`.set mode private\`\n\`.set statusview true\`\n\`.set antidelete true\`\n\`.set botname MY-BOT\`\n\`.set botfooter My footer\`\n\n_Prefix & logo are set in .env (PREFIX / LOGO_URL). More switches: ${PREFIX}setting_\n\n> ${FT}`);
        return true;
      }
      const key = args[0].toUpperCase().replace(/[^A-Z_]/g, '');
      const norm = { BOTNAME: 'BOT_NAME', BOTFOOTER: 'BOT_FOOTER', MOVIEFOOTER: 'MOVIE_FOOTER', MOVIECAPTION: 'MOVIE_CAPTION', STATUSVIEW: 'STATUS_VIEW', AUTOLIKE: 'AUTO_LIKE', ANTIDELETE: 'ANTI_DELETE', ALWAYSMSGSEEN: 'ALWAYS_MSG_SEEN', AUTOTYPING: 'AUTO_TYPING', AUTORECORDING: 'AUTO_RECORDING' }[key] || key;
      const value = args.slice(1).join(' ').trim();
      if (['PREFIX', 'BOT_IMAGE'].includes(norm)) { await reply(`⚠️ *${norm}* eka .env eken wenas karanna (${norm === 'PREFIX' ? 'PREFIX' : 'LOGO_URL'}) — restart ekak oni.`); return true; }
      const allowed = ['MODE', ...Object.keys(SET_TEXT), ...Object.keys(SET_BOOL)];
      if (!allowed.includes(norm)) { await reply(`❌ *Invalid setting!*\n✅ Allowed: \`${allowed.join(', ')}\``); return true; }
      if (!value) { await reply('❌ *Value required!*'); return true; }
      let shown = value;
      if (norm === 'MODE') {
        const v = value.toLowerCase();
        if (!['public', 'private'].includes(v)) { await reply('❌ *MODE must be:* public / private'); return true; }
        s.PRIVATE_MODE = v === 'private'; shown = v;
      } else if (SET_TEXT[norm]) {
        s[SET_TEXT[norm]] = clip(value, 300);
      } else {
        const v = value.toLowerCase();
        if (!TRUE.includes(v) && !FALSE.includes(v)) { await reply('❌ *Value must be:* true / false'); return true; }
        s[SET_BOOL[norm]] = TRUE.includes(v); shown = String(TRUE.includes(v));
      }
      await D.saveSettings(ctx.number, s);
      await reply(box('✅ SETTING UPDATED', `🔑 *${norm}*\n➡️ \`${shown}\`\n\n💾 *Saved*`));
      return true;
    }

    case 'adauto': case 'addauto': {
      if (!isOwner) return ownerOnly();
      const raw = args.join(' ');
      if (!raw.includes('|')) { await reply(box('❌ FORMAT ERROR', '*Usage:* `.adauto keyword | reply text`\n*Example:* `.adauto hi | Hello 👋`')); return true; }
      const [kw, ...rest] = raw.split('|');
      const keyword = kw.trim().toLowerCase().slice(0, 60), text = rest.join('|').trim().slice(0, 1000);
      if (!keyword || !text) { await reply('❌ *Keyword & reply required!*'); return true; }
      const map = (ctx.settings.AUTO_REPLIES ||= {});
      if (!(keyword in map) && Object.keys(map).length >= 100) { await reply('❌ *Max 100 auto replies.* `.delauto` one first.'); return true; }
      map[keyword] = text;
      await D.saveSettings(ctx.number, ctx.settings);
      await reply(box('✅ AUTO REPLY SAVED', `📌 *Keyword:* \`${keyword}\`\n💬 *Reply:* ${text}`));
      return true;
    }

    case 'delauto': {
      if (!isOwner) return ownerOnly();
      if (!args.length) { await reply('❌ *Usage:* `.delauto keyword`'); return true; }
      const keyword = args.join(' ').trim().toLowerCase();
      const map = ctx.settings.AUTO_REPLIES || {};
      if (!(keyword in map)) { await reply(`❌ *Keyword \`${keyword}\` not found!*`); return true; }
      delete map[keyword];
      await D.saveSettings(ctx.number, ctx.settings);
      await reply(`✅ *Deleted auto reply for* \`${keyword}\``);
      return true;
    }

    case 'autorep': case 'autoreplies': {
      const all = Object.entries(ctx.settings.AUTO_REPLIES || {});
      if (!all.length) { await reply('📭 *No auto replies set yet!*'); return true; }
      let t = `📋 *AUTO REPLIES (${all.length})*\n\n`;
      all.slice(0, 50).forEach(([k, v], i) => { t += `*${i + 1}.* \`${k}\`\n     → ${v.length > 40 ? v.slice(0, 40) + '...' : v}\n`; });
      await reply(`${t}\n> ${FT}`);
      return true;
    }

    case 'reset': case 'resetsession': {
      if (!isOwner) return ownerOnly();
      if (!args.length) { await reply('❌ *Usage:* `.reset 947XXXXXXXXX`'); return true; }
      const num = args[0].replace(/\D/g, '');
      if (num.length < 9) { await reply('❌ *Invalid number!*'); return true; }
      try {
        const c = D.sessions.get(num);
        D.sessions.delete(num);
        if (c) {
          try { await c.sock.logout(); } catch { /* already closed */ }
          try { c.sock.ev.removeAllListeners(); c.sock.end?.(undefined); } catch { /* ignore */ }
        }
        await fs.remove(D.sessionDir(num));
        await D.deleteSessionBackup(num);
        await reply(`✅ *Session reset for +${num}*`);
      } catch (e) { await reply(`❌ *Error:* ${e.message}`); }
      return true;
    }

    case 'restart': case 'reboot': {
      if (!isOwner) return ownerOnly();
      await reply('🔄 *Restarting bot...*\n_This may take a few seconds._');
      setTimeout(() => process.exit(0), 2000);
      return true;
    }

    case 'stop': case 'shutdown': {
      if (!isOwner) return ownerOnly();
      await reply('🛑 *Shutting down bot...*');
      setTimeout(() => process.exit(1), 2000);
      return true;
    }

    // ═════════════ 🤖 AI CHAT (100% Sinhala) ═════════════
    case 'ai': case 'chat': case 'gpt': case 'shaggy': {
      if (!args.length) { await reply('❌ *කරුණාකර ප්‍රශ්නයක් ලබා දෙන්න!*\n\n*උදා:* `.ai ඔයා කවුද?`'); return true; }
      const q = args.join(' ').slice(0, 500);
      await reply('🤔 *හිතනවා...*');
      try {
        const prompt = `ඔබ "SHAGGY" නම් සුහදශීලී ශ්‍රී ලාංකික WhatsApp සහායකයා. ඔබ නිරන්තරයෙන්ම පිළිතුරු දිය යුත්තේ 100% පිරිසිදු සිංහල භාෂාවෙන් පමණි (සිංහල අකුරු). කිසිම විටෙක ඉංග්‍රීසි, දෙමළ හෝ වෙනත් භාෂාවකින් පිළිතුරු දෙන්න එපා. කෙටියෙන්, සුහදශීලීව, ප්‍රයෝජනවත් ලෙස පිළිතුරු දෙන්න. පරිශීලකයා ඇසූ ප්‍රශ්නය: "${q}"`;
        const res = await web.get(`${BASE}/v1/ai/chat`, { params: { q: prompt, api_key: KEY }, timeout: 30000 });
        const out = res.data?.result?.result || res.data?.result;
        if (!out || typeof out !== 'string') throw new Error('පිළිතුරක් ලැබුණේ නැත');
        await reply(`🤖 *SHAGGY AI*\n\n${out}\n\n> ${FT}`);
      } catch (e) { await reply(`❌ දෝෂයක්: ${e.message}`); }
      return true;
    }

    // ═════════════ ☁️ GOOGLE DRIVE ═════════════
    case 'gdl': case 'gdrive': case 'gd': {
      if (!args.length || !args[0].includes('drive.google.com')) {
        await sock.sendMessage(chat, { image: logoContent(), caption: box('❌ ERROR', '*Google Drive link එකක් ලබා දෙන්න!*\n\n*උදා:* `.gdl https://drive.google.com/file/d/xxx/view`') }, { quoted: msg });
        return true;
      }
      const TMP = './tmp_gdl';
      let lf = null;
      try {
        await react('📥');
        await reply('🔍 *File එක සොයමින්...*');
        const res = await web.get(`${BASE}/v1/gdrive/dl`, { params: { url: args[0], api_key: KEY }, timeout: 30000 });
        const d = res.data?.data;
        if (!d?.download_url) throw new Error('Download link ලැබුණේ නැත');
        const sizeMB = (d.file_size_bytes || 0) / 1024 / 1024;
        if (sizeMB > 2000) {
          await reply(`📁 *${d.file_name}*\n\n📦 *Size:* ${d.file_size}\n⚠️ *2GB ඉක්මවයි — direct send කළ නොහැක*\n\n🔗 *Direct Link:*\n${d.download_url}\n\n_IDM එකෙන් download කරන්න._\n> ${FT}`);
          return true;
        }
        await reply(`⏳ *Download කරමින්...* (${d.file_size})`);
        await fs.ensureDir(TMP);
        lf = path.join(TMP, `gdl_${Date.now()}.${String(d.extension || 'bin').replace(/[^a-z0-9]/gi, '')}`);
        await D.dlSem.acquire();
        let stats;
        try { stats = await D.downloadToServer(d.download_url, lf, pct => { sock.sendMessage(chat, { text: `📥 *Download කරමින්...* (${pct}%)` }).catch(() => {}); }); }
        finally { D.dlSem.release(); }
        await sock.sendMessage(chat, {
          document: { url: lf }, mimetype: d.mime_type || 'application/octet-stream', fileName: d.file_name,
          caption: `✅ *Google Drive*\n\n📁 *${d.file_name}*\n📦 *${(stats.size / 1024 / 1024).toFixed(1)} MB*\n> ${FT}`,
        }, { quoted: msg });
        await react('✅');
      } catch (e) { await reply(`❌ දෝෂයක්: ${e.message}`); }
      finally { if (lf) fs.remove(lf).catch(() => {}); }
      return true;
    }

    // ═════════════ 🎵 YOUTUBE MP3 / 🎬 MP4 ═════════════
    case 'ytmp3': case 'mp3': {
      if (!args.length || !args[0].includes('youtu')) { await reply('❌ *YouTube link එකක් ලබා දෙන්න!*\n\n*උදා:* `.ytmp3 https://youtu.be/xxx`'); return true; }
      try {
        await react('🎵');
        await reply('⏳ *MP3 ලබා ගනිමින්...*');
        const res = await web.get(`${BASE}/v1/yt/mp3`, { params: { url: args[0], api_key: KEY }, timeout: 60000 });
        const d = res.data?.data;
        if (!d?.download_url) throw new Error('MP3 link ලැබුණේ නැත');
        await sock.sendMessage(chat, { audio: { url: d.download_url }, mimetype: 'audio/mpeg', fileName: `${safeFile(d.title || 'audio')}.mp3` }, { quoted: msg });
        if (d.thumbnail) await sock.sendMessage(chat, { image: { url: d.thumbnail }, caption: `✅ *MP3 ලබා ගත්තා!*\n\n🎵 *${d.title}*\n⏱️ ${d.duration}\n🎧 ${d.quality}\n> ${FT}` }, { quoted: msg });
        await react('✅');
      } catch (e) { await reply(`❌ දෝෂයක්: ${e.message}`); }
      return true;
    }

    case 'ytmp4': case 'mp4': case 'ytv': {
      if (!args.length || !args[0].includes('youtu')) { await reply('❌ *YouTube link එකක් ලබා දෙන්න!*\n\n*උදා:* `.ytmp4 https://youtu.be/xxx`'); return true; }
      try {
        await react('🎬');
        await reply('⏳ *Video ලබා ගනිමින්...*');
        const res = await web.get(`${BASE}/v1/yt/mp4`, { params: { url: args[0], api_key: KEY }, timeout: 60000 });
        const info = res.data?.info, r = res.data?.result;
        if (!info || !r?.downloadUrl) throw new Error('Video link ලැබුණේ නැත');
        await sock.sendMessage(chat, {
          video: { url: r.downloadUrl }, mimetype: 'video/mp4', fileName: `${safeFile(info.title || 'video').slice(0, 50)}.mp4`,
          caption: `✅ *YouTube Video*\n\n🎬 *${info.title}*\n👤 ${info.channel}\n⏱️ ${info.duration}\n📊 ${r.quality || 'N/A'}\n📦 ${r.sizeFormatted || 'N/A'}\n> ${FT}`,
        }, { quoted: msg });
        await react('✅');
      } catch (e) { await reply(`❌ දෝෂයක්: ${e.message}`); }
      return true;
    }

    // ═════════════ 🔍 YOUTUBE SEARCH (reply a number -> audio / video) ═════════════
    case 'yts': case 'ytsearch': {
      if (!args.length) { await reply('❌ *සෙවිය යුතු වචනය ලබා දෙන්න!*\n\n*උදා:* `.yts sinhala song`'); return true; }
      const q = args.join(' ');
      let h1 = null, h2 = null, tm = null;
      const clearAll = () => {
        if (h1) { sock.ev.off('messages.upsert', h1); h1 = null; }
        if (h2) { sock.ev.off('messages.upsert', h2); h2 = null; }
        if (tm) { clearTimeout(tm); tm = null; }
      };
      const textOf = m => (m.message?.conversation || m.message?.extendedTextMessage?.text || '').trim();
      try {
        await react('🔍');
        await reply('🔍 *සොයමින්...*');
        const res = await web.get(`${BASE}/v1/yt/search`, { params: { q, api_key: KEY }, timeout: 30000 });
        const videos = (res.data?.results || res.data?.data?.videos || []).slice(0, 15);
        if (!videos.length) { await reply('❌ *ප්‍රතිඵල නොමැත!*'); return true; }
        let list = `🔍 *YouTube Search:* _${q}_\n╭──────●➤\n`;
        videos.forEach((v, i) => { list += `\n*${i + 1}.* ${String(v.title).substring(0, 65)}\n   ⏱️ ${v.duration} • 👤 ${v.author || 'N/A'}\n`; });
        list += `\n╰──────────●➤\n👉 *Reply 1-${videos.length}* තෝරන්න\n> ${FT}`;
        const sent = await sock.sendMessage(chat, v0(videos[0], list), { quoted: msg });
        tm = setTimeout(clearAll, 180000);
        h1 = async ({ messages }) => {
          const m = messages?.[0];
          if (!m?.message || m.key.remoteJid !== chat) return;
          if (m.message.extendedTextMessage?.contextInfo?.stanzaId !== sent.key.id) return;
          const idx = parseInt(textOf(m)) - 1;
          if (isNaN(idx) || idx < 0 || idx >= videos.length) { await sock.sendMessage(chat, { text: `❌ 1-${videos.length} අතර අංකයක් දෙන්න!` }, { quoted: m }); return; }
          sock.ev.off('messages.upsert', h1); h1 = null;
          const v = videos[idx];
          const ask = await sock.sendMessage(chat, v0(v, `🎯 *${String(v.title).substring(0, 60)}*\n\n⏱️ ${v.duration}\n\n*👇 Reply Number:*\n*1.* 🎵 Audio (MP3)\n*2.* 🎬 Video (MP4)`), { quoted: m });
          h2 = async ({ messages: ms2 }) => {
            const m2 = ms2?.[0];
            if (!m2?.message || m2.key.remoteJid !== chat) return;
            if (m2.message.extendedTextMessage?.contextInfo?.stanzaId !== ask.key.id) return;
            const t2 = textOf(m2);
            if (!['1', '2'].includes(t2)) return;
            clearAll();
            await react('⏳', m2.key);
            await sock.sendMessage(chat, { text: '⏳ *Download වෙමින්...*' }, { quoted: m2 });
            try {
              if (t2 === '1') {
                const r = await web.get(`${BASE}/v1/yt/mp3`, { params: { url: v.url, api_key: KEY }, timeout: 60000 });
                const d = r.data?.data;
                if (!d?.download_url) throw new Error('MP3 නෑ');
                await sock.sendMessage(chat, { audio: { url: d.download_url }, mimetype: 'audio/mpeg', fileName: `${safeFile(v.title || 'audio')}.mp3` }, { quoted: m2 });
              } else {
                const r = await web.get(`${BASE}/v1/yt/mp4`, { params: { url: v.url, api_key: KEY }, timeout: 60000 });
                const d = r.data?.result, info = r.data?.info;
                if (!d?.downloadUrl) throw new Error('Video නෑ');
                await sock.sendMessage(chat, { video: { url: d.downloadUrl }, mimetype: 'video/mp4', fileName: `${safeFile(v.title || 'video').slice(0, 50)}.mp4`, caption: `✅ *${info?.title || v.title}*\n📊 ${d.quality || 'N/A'}\n> ${FT}` }, { quoted: m2 });
              }
              await react('✅', m2.key);
            } catch (e) { await sock.sendMessage(chat, { text: `❌ ${e.message}` }, { quoted: m2 }); }
          };
          sock.ev.on('messages.upsert', h2);
        };
        sock.ev.on('messages.upsert', h1);
      } catch (e) { clearAll(); await reply(`❌ දෝෂයක්: ${e.message}`); }
      return true;
    }

    // ═════════════ 🎵 TIKTOK v2 (pick: no watermark / watermark / audio) ═════════════
    case 'tt2': case 'tiktokdl': {
      if (!args.length || !/^https?:\/\//i.test(args[0])) {
        await sock.sendMessage(chat, { image: logoContent(), caption: box('❌ ERROR', '*TikTok URL එක දෙන්න!*\n\n*Usage:* `.tt2 <url>`') }, { quoted: msg });
        return true;
      }
      try {
        await react('⬇️');
        await reply('⏳ Fetching TikTok...');
        const res = await web.get(`${BASE}/v1/social/tiktok`, { params: { url: args[0], api_key: KEY }, timeout: 30000 });
        const r = res.data?.result;
        if (!res.data?.status || !r) throw new Error('Failed');
        const cap = `🎵 *TIKTOK*\n\n📝 *Title:* ${r.title}\n👤 *Author:* ${r.author?.nickname || 'N/A'}\n👀 *Views:* ${r.stats?.views?.toLocaleString() || 'N/A'}\n❤️ *Likes:* ${r.stats?.likes?.toLocaleString() || 'N/A'}\n⏱ *Duration:* ${r.duration}s\n\n*📥 Reply:*\n1️⃣ No Watermark\n2️⃣ With Watermark\n3️⃣ Audio Only`;
        const sent = await sock.sendMessage(chat, r.cover ? { image: { url: r.cover }, caption: cap } : { text: cap }, { quoted: msg });
        const handler = async ({ messages }) => {
          const m = messages?.[0];
          if (!m?.message || m.key.remoteJid !== chat) return;
          if (m.message.extendedTextMessage?.contextInfo?.stanzaId !== sent.key.id) return;
          const t = (m.message.conversation || m.message.extendedTextMessage?.text || '').trim();
          if (!['1', '2', '3'].includes(t)) return;
          sock.ev.off('messages.upsert', handler);
          await react('⬇️', m.key);
          try {
            if (t === '1') await sock.sendMessage(chat, { video: { url: r.downloads.no_watermark }, mimetype: 'video/mp4', caption: `✅ *No Watermark*\n\n${r.title}` }, { quoted: m });
            else if (t === '2') await sock.sendMessage(chat, { video: { url: r.downloads.watermark || r.downloads.hd }, mimetype: 'video/mp4', caption: `✅ *With Watermark*\n\n${r.title}` }, { quoted: m });
            else await sock.sendMessage(chat, { audio: { url: r.downloads.audio }, mimetype: 'audio/mpeg', fileName: `tiktok_${r.id}.mp3` }, { quoted: m });
            await react('✅', m.key);
          } catch (e) { await sock.sendMessage(chat, { text: `❌ Send fail: ${e.message}` }, { quoted: m }); }
        };
        sock.ev.on('messages.upsert', handler);
        setTimeout(() => sock.ev.off('messages.upsert', handler), 120000).unref?.();
      } catch (e) { await reply(`❌ ${e.message}`); }
      return true;
    }

    case 'ttsearch': {
      if (!args.length) { await sock.sendMessage(chat, { image: logoContent(), caption: box('❌ ERROR', '*Keyword දෙන්න! උදා: .ttsearch car*') }, { quoted: msg }); return true; }
      const q = args.join(' ');
      try {
        await reply('🔍 TikTok search...');
        const res = await web.get(`${BASE}/v1/social/tiktok-search`, { params: { q, api_key: KEY }, timeout: 30000 });
        const data = res.data;
        const items = (data.result || data.results || data.data || data.videos || []).slice(0, 15);
        if (!items.length) { await reply(`❌ *No results for:* _${q}_\n> ${FT}`); return true; }
        let t = `🎵 *TIKTOK SEARCH: _${q}_*\n\n`;
        items.forEach((it, i) => { t += `*${i + 1}.* ${(it.title || it.desc || it.description || it.aweme_desc || '').substring(0, 60)}\n`; });
        await reply(`${t}\n👉 වීඩියෝ එකක් download කරන්න URL එක copy කරලා \`.tt2 <url>\` use කරන්න.\n> ${FT}`);
      } catch (e) { await reply(`❌ ${e.message}`); }
      return true;
    }
  }
  return false;

  // image + caption when a thumbnail exists, otherwise plain text
  function v0(v, caption) { return v?.thumbnail ? { image: { url: v.thumbnail }, caption } : { text: caption }; }
}

// keyword auto replies  (.adauto hi | Hello)  -> text to send, or null
export function autoReplyFor(ctx, text) {
  const map = ctx.settings.AUTO_REPLIES;
  if (!map || !text) return null;
  const k = String(text).trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(map, k) ? map[k] : null;
}
