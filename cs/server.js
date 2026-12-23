/* 智能客服 · 服务端（无 AI 版）
 * 独立 Node 服务：自带数据库、API 与管理后台；回复走本地知识库检索，不调用任何 AI 接口。
 * 知识库来源：后台手工录入 / CMS 发布时同步的 FAQ 与文章。
 * 配置读取 data/config.json；默认仅监听本机 127.0.0.1，部署到反向代理后用 host 字段指定绑定地址。
 */
'use strict';
const express = require('express');
const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const AI = require('./ai-core');

const ROOT = __dirname;
const CFG_PATH = path.join(ROOT, 'data/config.json');
const DB_PATH = path.join(ROOT, 'data/cs.db');

// 配置：独立文件，与旧系统无关
const DEFAULT_CFG = {
  port: 8795,
  host: '127.0.0.1',   // 本地默认只监听本机；Docker/反代部署时可改为 0.0.0.0 或网桥地址
  adminPassword: '',   // 首次启动自动生成随机密码并写入本文件
  aiEnabled: false,    // 纯本地知识库智能客服：默认且推荐保持 false，不调用任何 AI 接口
  aiProxyUrl: '',
  aiProxyToken: '',
  aiApiUrl: '',
  aiApiKey: '',
  aiApiModel: '',
  siteName: '智能客服',
  contactEmail: '',
  cmsApiBase: '',      // CMS 后台地址（如 http://127.0.0.1:18950），用于发布同步与转询盘
  cmsJwtSecret: '',    // 与站点 CMS 的 jwtSecret 保持一致
  cmsInternalSecret: '',
  cmsDbPath: ''        // 站点 CMS 的 SQLite 路径（如 /opt/generic-cms-v2/data/cms.db），文章同步用
};
let CFG = { ...DEFAULT_CFG };
if (fs.existsSync(CFG_PATH)) {
  try { CFG = { ...DEFAULT_CFG, ...JSON.parse(fs.readFileSync(CFG_PATH, 'utf8')) }; } catch (e) {}
} else {
  fs.writeFileSync(CFG_PATH, JSON.stringify(CFG, null, 2));
}
AI.configureAI(CFG.aiProxyUrl, CFG.aiProxyToken, CFG.aiEnabled);
AI.configureOpenAI(CFG.aiApiUrl, CFG.aiApiKey, CFG.aiApiModel);
try { AI.configureAliases(JSON.parse(fs.readFileSync(path.join(ROOT, 'kb-aliases.json'), 'utf8'))); }
catch (e) { console.log('[kb-aliases] 未加载:', e.message); }

// ===== 多语言：五语挂件配置 + 知识库译文（zh/en/fr/ru/es）=====
const KB_I18N_PATH = path.join(ROOT, 'kb-i18n.json');
let KB_I18N = {};
function loadKbI18n() { try { KB_I18N = JSON.parse(fs.readFileSync(KB_I18N_PATH, 'utf8')) || {}; } catch (e) { KB_I18N = {}; } }
function saveKbI18n() {
  try { const tmp = KB_I18N_PATH + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(KB_I18N, null, 1), 'utf8'); fs.renameSync(tmp, KB_I18N_PATH); } catch (e) { console.warn('[kb-i18n] save failed:', e.message); }
}
loadKbI18n();

const WIDGET_I18N = {
  en: { title: 'Smart Assistant', subtitle: 'Online · usually replies in minutes',
        quick: ['What services do you offer?', 'How can I contact you?', 'Talk to a person'] },
  fr: { title: 'Assistant intelligent', subtitle: 'En ligne · réponse en quelques minutes',
        quick: ['Quels services proposez-vous ?', 'Comment vous contacter ?', 'Parler à un conseiller'] },
  ru: { title: 'Умный помощник', subtitle: 'Онлайн · обычно отвечает за несколько минут',
        quick: ['Какие услуги вы предоставляете?', 'Как с вами связаться?', 'Связаться с сотрудником'] },
  es: { title: 'Asistente inteligente', subtitle: 'En línea · suele responder en minutos',
        quick: ['¿Qué servicios ofrecen?', '¿Cómo puedo contactarlos?', 'Hablar con una persona'] }
};

const SRV_T = {
  handoff: {
    zh: e => '好的，正在为您转接人工客服，请稍候。您也可以留下邮箱 ' + e + '，我们会尽快联系您。',
    en: e => 'Sure — transferring you to a human colleague now. You can also leave your email or write to ' + e + ', and we will get back to you shortly.',
    fr: e => 'Bien sûr, je vous mets en relation avec un conseiller. Vous pouvez aussi laisser votre e-mail ou écrire à ' + e + ' : nous reviendrons vers vous rapidement.',
    ru: e => 'Хорошо, сейчас переведу вас на сотрудника. Вы также можете оставить свой e-mail или написать на ' + e + ', и мы скоро свяжемся с вами.',
    es: e => 'Claro, te paso ahora con una persona de nuestro equipo. También puedes dejar tu correo o escribir a ' + e + ' y te responderemos en breve.'
  },
  attach: {
    zh: '收到您的图片/附件了，正在为您转接人工客服查看，请稍候。',
    en: 'Got your image/file. I am transferring it to a human colleague to review — please hold on.',
    fr: 'J\'ai bien reçu votre image/fichier. Je le transmets à un conseiller pour vérification — patientez un instant.',
    ru: 'Получил ваше изображение/файл. Передаю сотруднику для просмотра — пожалуйста, подождите.',
    es: 'He recibido tu imagen/archivo. Lo estoy pasando a una persona de nuestro equipo para revisarlo; espera un momento.'
  },
  closed: {
    zh: '会话已结束。如需进一步帮助，随时可以再次联系我们。',
    en: 'This conversation has ended. If you need further help, feel free to contact us again anytime.',
    fr: 'La conversation est terminée. Si vous avez besoin d\'aide supplémentaire, n\'hésitez pas à nous recontacter.',
    ru: 'Диалог завершён. Если понадобится помощь, вы можете снова связаться с нами в любое время.',
    es: 'La conversación ha finalizado. Si necesitas más ayuda, puedes volver a contactarnos cuando quieras.'
  },
  empty: { zh: '消息不能为空', en: 'Message cannot be empty', fr: 'Le message ne peut pas être vide', ru: 'Сообщение не может быть пустым', es: 'El mensaje no puede estar vacío' },
  error: { zh: '服务暂时不可用，请稍后再试或转人工', en: 'Service temporarily unavailable. Please try again later or ask for a human colleague.', fr: 'Service temporairement indisponible. Réessayez plus tard ou demandez un conseiller.', ru: 'Сервис временно недоступен. Попробуйте позже или попросите соединить с сотрудником.', es: 'Servicio temporalmente no disponible. Inténtalo más tarde o pide hablar con una persona.' }
};
function srvText(kind, lang, arg) {
  const m = SRV_T[kind] || {};
  const f = m[lang] || m.zh || (() => '');
  return typeof f === 'function' ? f(arg) : f;
}

// 多语言知识库：自动补译（新 FAQ/文章/手工条目 → 调站点同款免费翻译端点，写入 kb-i18n.json 缓存）
function protectBrand(s) { return String(s || ''); }
function kbHash(q, a) { return crypto.createHash('sha1').update(String(q || '') + '\n' + String(a || '')).digest('hex').slice(0, 12); }
function kbKeyOf(row) {
  const src = String(row.source || '');
  if (src.indexOf('cms-article:') === 0) return { bucket: 'articles', key: String(row.id || '').replace(/^article-/, '') || row.question };
  if (src === 'cms_faq') return { bucket: 'faqs', key: String(row.question || '').trim() };
  return { bucket: 'ids', key: row.id };
}
function trForRow(row, lang) {
  const k = kbKeyOf(row);
  const b = KB_I18N[k.bucket] || {};
  const ent = b[k.key];
  return ent && ent[lang] ? ent[lang] : null;
}
async function googleTranslate(text, lang) {
  const url = 'https://clients5.google.com/translate_a/single?client=dict-chrome-ex&sl=zh-CN&tl=' + encodeURIComponent(lang) + '&dt=t&q=' + encodeURIComponent(text);
  const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36' }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const j = await r.json();
  const segs = Array.isArray(j && j[0]) ? j[0] : [];
  let out = '';
  for (const x of segs) if (Array.isArray(x) && typeof x[0] === 'string') out += x[0];
  out = out.trim();
  if (!out) throw new Error('empty translation');
  return out;
}
const TR_LANGS = ['en', 'fr', 'ru', 'es'];
const trPending = new Set();
const trFailed = new Map();
let trChain = Promise.resolve();
function scheduleKbTranslations() {
  let rows = [];
  try { rows = db.prepare('SELECT id,question,answer,source FROM kb WHERE enabled=1').all(); } catch (e) { return; }
  for (const row of rows) {
    if (!row.answer || !row.question) continue;
    const k = kbKeyOf(row);
    const h = kbHash(row.question, row.answer);
    for (const lang of TR_LANGS) {
      const bucket = KB_I18N[k.bucket] || (KB_I18N[k.bucket] = {});
      const rec = bucket[k.key] || (bucket[k.key] = {});
      const ent = rec[lang];
      if (ent && ent.a && (!ent.h || ent.h === h)) continue;
      const pk = k.bucket + '|' + k.key + '|' + lang;
      if (trPending.has(pk)) continue;
      const failAt = trFailed.get(pk) || 0;
      if (Date.now() - failAt < 30 * 60 * 1000) continue;
      trPending.add(pk);
      trChain = trChain.then(async () => {
        try {
          const qTr = await googleTranslate(protectBrand(row.question), lang);
          let aSrc = protectBrand(row.answer);
          if (aSrc.length > 1200) aSrc = aSrc.slice(0, 1200);
          const aTr = await googleTranslate(aSrc, lang);
          if (aTr) {
            if (!KB_I18N[k.bucket]) KB_I18N[k.bucket] = {};
            if (!KB_I18N[k.bucket][k.key]) KB_I18N[k.bucket][k.key] = {};
            KB_I18N[k.bucket][k.key][lang] = { q: qTr || row.question, a: aTr, h };
            saveKbI18n();
            console.log('[kb-i18n] translated', lang, k.key.slice(0, 40));
          }
          trFailed.delete(pk);
        } catch (e) {
          trFailed.set(pk, Date.now());
          console.warn('[kb-i18n] translate failed', lang, k.key.slice(0, 30), e.message);
        } finally { trPending.delete(pk); }
      }).catch(() => {});
    }
  }
}
const CMS_JWT_SECRET = CFG.cmsJwtSecret || '';
const CMS_INTERNAL_SECRET = CFG.cmsInternalSecret || '';
if (!CMS_JWT_SECRET || !CMS_INTERNAL_SECRET) { console.error('[fatal] cmsJwtSecret / cmsInternalSecret 未配置，拒绝启动'); process.exit(1); }
const CMS_API_BASE = CFG.cmsApiBase || 'http://127.0.0.1:18900';

// 数据库
const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.exec(`
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  status TEXT DEFAULT 'bot',
  lang TEXT DEFAULT 'zh',
  visitor_id TEXT,
  page TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  assignee TEXT,
  transfer_note TEXT,
  lead_product TEXT DEFAULT '',
  lead_market TEXT DEFAULT '',
  lead_email TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conv_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  at TEXT DEFAULT (datetime('now')),
  model TEXT,
  out_of_scope INTEGER DEFAULT 0,
  attachment TEXT,
  reply_by TEXT
);
CREATE TABLE IF NOT EXISTS kb (
  id TEXT PRIMARY KEY,
  question TEXT,
  answer TEXT NOT NULL,
  source TEXT DEFAULT 'manual',
  enabled INTEGER DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT UNIQUE NOT NULL,
  pass_hash TEXT NOT NULL,
  name TEXT DEFAULT '',
  role TEXT DEFAULT 'agent',
  status TEXT DEFAULT 'active',
  created_at TEXT DEFAULT (datetime('now')),
  last_login_at TEXT
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS login_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT, user_name TEXT, ok INTEGER DEFAULT 0,
  ip TEXT, at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS leads (
  id TEXT PRIMARY KEY,
  name TEXT DEFAULT '', email TEXT DEFAULT '', product TEXT DEFAULT '',
  market TEXT DEFAULT '', note TEXT DEFAULT '', status TEXT DEFAULT 'new',
  source TEXT DEFAULT '', created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS canned_replies (
  id TEXT PRIMARY KEY,
  title TEXT DEFAULT '',
  content TEXT NOT NULL,
  category TEXT DEFAULT '通用',
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT DEFAULT (datetime('now')),
  user TEXT, user_name TEXT,
  action TEXT, detail TEXT,
  ip TEXT
);
CREATE INDEX IF NOT EXISTS idx_audit_at ON audit_log(at);
CREATE INDEX IF NOT EXISTS idx_msg_conv ON messages(conv_id);
CREATE INDEX IF NOT EXISTS idx_kb_enabled ON kb(enabled);
`);
// 迁移：旧库加 attachment 列
try { db.prepare('SELECT attachment FROM messages LIMIT 1').get(); }
catch (e) { db.exec('ALTER TABLE messages ADD COLUMN attachment TEXT'); }
try { db.prepare('SELECT reply_by FROM messages LIMIT 1').get(); }
catch (e) { db.exec('ALTER TABLE messages ADD COLUMN reply_by TEXT'); }
// 会话关闭原因字段
try { db.prepare('SELECT close_reason FROM conversations LIMIT 1').get(); }
catch (e) { db.exec("ALTER TABLE conversations ADD COLUMN close_reason TEXT DEFAULT ''"); }
// 会话标签 / 优先级字段
try { db.prepare('SELECT tags FROM conversations LIMIT 1').get(); }
catch (e) { db.exec("ALTER TABLE conversations ADD COLUMN tags TEXT DEFAULT ''"); }
try { db.prepare('SELECT priority FROM conversations LIMIT 1').get(); }
catch (e) { db.exec("ALTER TABLE conversations ADD COLUMN priority TEXT DEFAULT 'normal'"); }
// 访客会话令牌：只有持有 token 的浏览器才能读取/续用对应会话
try { db.prepare('SELECT visitor_token FROM conversations LIMIT 1').get(); }
catch (e) { db.exec("ALTER TABLE conversations ADD COLUMN visitor_token TEXT DEFAULT ''"); }

// 会话超时自动关闭配置（分钟），0=不启用
function getIdleConfig() {
  const get = (k, d) => { try { const r = db.prepare('SELECT value FROM settings WHERE key=?').get(k); return r ? JSON.parse(r.value) : d; } catch (e) { return d; } };
  const s = get('session_timeout', {});
  return {
    human: Number(s.human) || 0,   // 人工会话无消息超时
    bot: Number(s.bot) || 0        // AI 会话无消息超时
  };
}
// 关闭会话（带原因）
function closeConversation(id, reason) {
  const c = getConv(id);
  const lang = (c && c.lang) || 'zh';
  db.prepare("UPDATE conversations SET status='closed', close_reason=?, updated_at=? WHERE id=?").run(reason || '', nowISO(), id);
  const msg = lang === 'zh' ? ('会话已结束（' + (reason || '超时自动关闭') + '）。如需继续咨询，请重新发送消息。') : srvText('closed', lang);
  try { db.prepare("INSERT INTO messages (conv_id,role,content,model) VALUES (?,?,?,?)").run(id, 'bot', msg, 'system'); } catch (e) {}
}
// 未答上的问题（本地知识库没命中、已转人工的访客原话，供后台补齐知识库）
db.exec('CREATE TABLE IF NOT EXISTS unanswered (id INTEGER PRIMARY KEY AUTOINCREMENT, norm TEXT UNIQUE, text TEXT, lang TEXT, count INTEGER DEFAULT 1, first_at TEXT, last_at TEXT)');
function logUnanswered(text, lang) {
  try {
    const norm = String(text || '').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '').slice(0, 90);
    if (!norm) return;
    const t = String(text || '').trim().slice(0, 200);
    db.prepare('INSERT INTO unanswered (norm,text,lang,count,first_at,last_at) VALUES (?,?,?,1,?,?) ON CONFLICT(norm) DO UPDATE SET count=count+1, last_at=excluded.last_at, text=excluded.text')
      .run(norm, t, lang || 'zh', nowISO(), nowISO());
  } catch (e) {}
}
const pendingClarify = new Map();

// 定时扫描：超时会话自动关闭
function sweepIdleConversations() {
  const cfg = getIdleConfig();
  if (!cfg.human && !cfg.bot) return;
  const rows = db.prepare("SELECT id,status,updated_at FROM conversations WHERE status IN ('bot','needs_human','human_active')").all();
  const now = Date.now();
  let closed = 0;
  for (const c of rows) {
    const minutes = (c.status === 'bot') ? cfg.bot : cfg.human;
    if (!minutes) continue;
    const last = Date.parse(c.updated_at);
    if (!isNaN(last) && now - last > minutes * 60 * 1000) {
      const reason = c.status === 'bot' ? '客户长时间未回复，会话自动结束' : '长时间无新消息，会话自动结束';
      closeConversation(c.id, reason);
      closed++;
    }
  }
  if (closed) console.log('[idle-sweep] 自动关闭会话:', closed);
}

// 密码哈希（scrypt + 随机盐）
function hashPassword(pw, salt) {
  salt = salt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(pw), salt, 32).toString('hex');
  return salt + ':' + hash;
}
function verifyPassword(pw, stored) {
  try {
    const [salt, hash] = String(stored).split(':');
    const test = crypto.scryptSync(String(pw), salt, 32).toString('hex');
    return crypto.timingSafeEqual(Buffer.from(test, 'hex'), Buffer.from(hash, 'hex'));
  } catch (e) { return false; }
}
// 默认管理员账号（首次初始化）
if (CFG.adminPassword && db.prepare('SELECT COUNT(*) n FROM users').get().n === 0) {
  db.prepare('INSERT INTO users (id,username,pass_hash,name,role,status) VALUES (?,?,?,?,?,?)')
    .run(uid('u'), 'admin', hashPassword(CFG.adminPassword), '系统管理员', 'admin', 'active');
}

// 知识库：不内置站点专属种子内容；由后台「知识库」录入，或 CMS 发布时同步 FAQ / 文章
const SEED_KB = [];
const insertKb = db.prepare('INSERT OR IGNORE INTO kb (id,question,answer,source) VALUES (?,?,?,?)');
for (const [id, q, a] of SEED_KB) insertKb.run(id, q, a, 'seed');

const app = express();
app.disable('x-powered-by');
// 仅信任本机与 Docker 网关（Caddy 容器），避免伪造 X-Forwarded-For
app.set('trust proxy', (ip) => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1' || /^172\.23\.\d{1,3}\.\d{1,3}$/.test(String(ip || '')));
const CS_CSP = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'self'; base-uri 'self'; form-action 'self'; object-src 'none'";
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  res.setHeader('Content-Security-Policy', CS_CSP);
  next();
});
function clientIp(req) { return req.ip || req.socket.remoteAddress || 'unknown'; }
function pruneLimitMap(map, maxSize) {
  maxSize = maxSize || 5000;
  if (!map || map.size <= maxSize) return;
  const now = Date.now();
  for (const kv of map) {
    const v = kv[1];
    if (!v || (v.until && v.until <= now) || (v.start && now - v.start > 30 * 60 * 1000)) map.delete(kv[0]);
  }
  while (map.size > maxSize) { const k0 = map.keys().next().value; if (k0 === undefined) break; map.delete(k0); }
}
function tooMany(map, ip, max, windowMs) {
  const now = Date.now();
  const rec = map.get(ip);
  if (!rec || now - rec.start > windowMs) {
    map.set(ip, { start: now, count: 1 });
    pruneLimitMap(map);
    return false;
  }
  rec.count += 1;
  return rec.count > max;
}
function sameToken(a, b) {
  try {
    if (typeof a !== 'string' || typeof b !== 'string' || !a || a.length !== b.length) return false;
    return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
  } catch (e) { return false; }
}
function safeStr(v, max) {
  return typeof v === 'string' ? v.slice(0, max) : '';
}
function safeFilename(name, ext) {
  let base = path.basename(String(name || '').replace(/\\/g, '/'));
  base = base.replace(/[\x00-\x1f\x7f<>:"'&`]/g, '').trim().slice(0, 80) || ('file' + ext);
  if (!/\.[A-Za-z0-9]+$/.test(base)) base += ext;
  return base;
}
function validFileMagic(buf, ext) {
  if (!buf || !buf.length) return false;
  if (ext === '.png') return buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  if (ext === '.jpg' || ext === '.jpeg') return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  if (ext === '.gif') { const h = buf.slice(0, 6).toString('ascii'); return h === 'GIF87a' || h === 'GIF89a'; }
  if (ext === '.webp') return buf.length >= 12 && buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP';
  if (ext === '.pdf') return buf.length >= 5 && buf.slice(0, 5).toString('ascii') === '%PDF-';
  if (ext === '.zip' || ext === '.docx' || ext === '.xlsx') return buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05 || buf[2] === 0x07);
  if (ext === '.doc' || ext === '.xls') return buf.length >= 8 && buf[0] === 0xd0 && buf[1] === 0xcf && buf[2] === 0x11 && buf[3] === 0xe0;
  if (ext === '.txt') return buf.indexOf(0) === -1;
  return false;
}
const UPLOAD_DIR = path.join(ROOT, 'data/uploads');
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });
const MAX_UPLOAD = 5 * 1024 * 1024; // 5MB
const ALLOW_EXT = new Set(['.png','.jpg','.jpeg','.gif','.webp','.pdf','.txt','.doc','.docx','.xls','.xlsx','.zip']);
const uploadRate = new Map(), uploadAdminRate = new Map(), chatRate = new Map(), messagesRate = new Map(), adminLoginFails = new Map();
function isAdminAuthToken(tk) {
  try {
    if (typeof tk !== 'string' || !tk) return false;
    const s = db.prepare('SELECT user_id FROM sessions WHERE token=?').get(tk);
    if (!s) return false;
    const u = db.prepare('SELECT role,status FROM users WHERE id=?').get(s.user_id);
    return !!(u && u.status === 'active' && u.role === 'admin');
  } catch (e) { return false; }
}
function cleanAttachment(a) {
  if (!a || typeof a !== 'object' || Array.isArray(a)) return null;
  const u = typeof a.url === 'string' ? a.url : '';
  if (!/^\/uploads\/f-[a-f0-9]{16}\.(png|jpe?g|gif|webp|pdf|txt|docx?|xlsx?|zip)$/.test(u)) return null;
  const fn = path.basename(u);
  if (!fs.existsSync(path.join(UPLOAD_DIR, fn))) return null;
  const ext = path.extname(fn).toLowerCase();
  return { url: u, filename: safeFilename(a.filename || fn, ext), mime: typeof a.mime === 'string' ? a.mime.slice(0, 100) : '', size: Number(a.size) || 0 };
}

app.use(express.json({ limit: '8mb' }));
app.use(express.static(path.join(ROOT, 'public')));
// 附件访问：禁止嗅探与脚本执行，非图片强制下载
app.use('/uploads', express.static(UPLOAD_DIR, {
  setHeaders(res, filePath) {
    const ext = path.extname(filePath).toLowerCase();
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'");
    if (['.png','.jpg','.jpeg','.gif','.webp'].indexOf(ext) === -1) res.setHeader('Content-Disposition', 'attachment');
  }
}));

// 上传附件：base64 → 本地文件（客户/客服通用）
app.post('/api/upload', (req, res) => {
  try {
    const ip = clientIp(req);
    const tk = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    const admin = isAdminAuthToken(tk);
    if (tooMany(admin ? uploadAdminRate : uploadRate, ip, admin ? 80 : 10, 10 * 60 * 1000)) {
      return res.status(429).json({ error: '上传过于频繁，请稍后再试' });
    }
    const b = req.body;
    if (!b || typeof b !== 'object' || Array.isArray(b)) return res.status(400).json({ error: '请求格式错误' });
    if (typeof b.data !== 'string' || typeof b.filename !== 'string' || !b.data || !b.filename.trim()) return res.status(400).json({ error: '缺少文件数据' });
    if (b.filename.length > 200) return res.status(400).json({ error: '文件名过长' });
    if (b.mime !== undefined && b.mime !== null && typeof b.mime !== 'string') return res.status(400).json({ error: '文件类型格式错误' });
    const ext = path.extname(b.filename).toLowerCase();
    if (!ALLOW_EXT.has(ext)) return res.status(415).json({ error: '不支持的文件类型: ' + ext });
    if (b.data.length > 7500000) return res.status(413).json({ error: '文件不能超过 5MB' });
    const buf = Buffer.from(b.data.replace(/^data:[^;]+;base64,/, ''), 'base64');
    if (!buf.length) return res.status(400).json({ error: '文件为空' });
    if (buf.length > MAX_UPLOAD) return res.status(413).json({ error: '文件不能超过 5MB' });
    if (!validFileMagic(buf, ext)) return res.status(415).json({ error: '文件内容与扩展名不符' });
    const saved = uid('f') + ext;
    fs.writeFileSync(path.join(UPLOAD_DIR, saved), buf);
    res.json({ ok: true, url: '/uploads/' + saved, filename: safeFilename(b.filename, ext), mime: typeof b.mime === 'string' ? b.mime.slice(0, 100) : '', size: buf.length });
  } catch (e) { res.status(500).json({ error: '上传失败' }); }
});

// 工具
function uid(prefix) { return prefix + '-' + crypto.randomBytes(8).toString('hex'); }
function nowISO() { return new Date().toISOString(); }
function getConv(id) { return db.prepare('SELECT * FROM conversations WHERE id=?').get(id); }
function createConv(body) {
  const id = uid('c');
  const lang = AI.normalizeLang(body && body.lang) || 'zh';
  const vt = crypto.randomBytes(16).toString('hex');
  db.prepare(`INSERT INTO conversations (id,status,lang,visitor_id,page,lead_product,lead_market,lead_email,visitor_token)
              VALUES (?,?,?,?,?,?,?,?,?)`).run(id, 'bot', lang, safeStr(body && body.visitorId, 80) || uid('v'), safeStr(body && body.page, 300), safeStr(body && body.product, 100), safeStr(body && body.market, 100), safeStr(body && body.email, 120), vt);
  return getConv(id);
}
function addMsg(convId, role, content, extra) {
  const model = (extra && extra.model) ? String(extra.model) : null;
  const oos = (extra && extra.outOfScope) ? 1 : 0;
  const att = (extra && extra.attachment) ? JSON.stringify(extra.attachment) : null;
  const replyBy = (extra && extra.replyBy) ? String(extra.replyBy) : null;
  const info = db.prepare('INSERT INTO messages (conv_id,role,content,model,out_of_scope,attachment,reply_by) VALUES (?,?,?,?,?,?,?)')
    .run(convId, role, String(content || ''), model, oos, att, replyBy);
  db.prepare('UPDATE conversations SET updated_at=? WHERE id=?').run(nowISO(), convId);
  return Number(info.lastInsertRowid);
}
// 从客户消息中提取邮箱，自动建线索（一个会话+邮箱只建一次）
function ensureLeadFromMessage(conv, text) {
  if (!conv || !text) return;
  const m = String(text).match(/[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}/);
  if (!m) return;
  const email = m[0].toLowerCase();
  if (db.prepare("SELECT id FROM leads WHERE source LIKE ? AND email=?").get('conv:' + conv.id + '%', email)) return;
  const id = uid('l');
  db.prepare('INSERT INTO leads (id,name,email,product,market,note,status,source) VALUES (?,?,?,?,?,?,?,?)')
    .run(id, '', email, conv.lead_product || '', conv.lead_market || '', '来自官网客服会话，客户主动留下邮箱', 'new', 'conv:' + conv.id);
  console.log('[lead] 自动建线索:', email);
  notifyCmsLead({ lead_id: id, name: '', email: email, product: conv.lead_product || '', market: conv.lead_market || '', note: '来自官网 AI 客服会话，客户主动留下邮箱', source: 'conv:' + conv.id, conv_id: conv.id, page: conv.page || '' });
}

function kbArticles(lang) {
  const rows = db.prepare('SELECT id,question,answer,source FROM kb WHERE enabled=1').all();
  const l = AI.normalizeLang(lang) || 'zh';
  if (l === 'zh') return rows;
  const out = [];
  for (const r of rows) {
    const tr = trForRow(r, l);
    if (tr && tr.a) out.push({ id: r.id, question: tr.q || r.question, answer: tr.a, zhQ: r.question, src: r.source });
    // 暂无译文的新条目跳过（后台自动翻译补齐后即可命中；中文仍可正常使用）
  }
  return out;
}

// 转人工识别（五语）
const HANDOFF_RE = /(?:转人工|人工(?!智能)|真人|human|real person|live agent|talk to (?:a )?(?:person|human|agent|representative)|speak to (?:a )?(?:person|human|agent|representative)|\boperator\b|conseiller|parler à (?:un|une)|un humain|оператор|живой человек|сотрудник|связаться с (?:вами|человеком|сотрудником)|позвать человека|asesor|persona real|hablar con (?:una|un)|agente humano)/i;
function isHandoff(text) { return HANDOFF_RE.test(String(text || '')); }
function convMessages(convId) {
  return db.prepare('SELECT role,content FROM messages WHERE conv_id=? ORDER BY id DESC LIMIT 8').all(convId).reverse();
}

// ===== 前端 API =====
// 前端轮询：拉取会话新消息（after=最后一条消息id，只返回之后的）
app.get('/api/messages', (req, res) => {
  if (tooMany(messagesRate, clientIp(req), 180, 60 * 1000)) return res.status(429).json({ items: [], error: 'too_many' });
  const convId = typeof req.query.conversationId === 'string' ? req.query.conversationId : '';
  const vt = typeof req.query.visitorToken === 'string' ? req.query.visitorToken : '';
  const after = parseInt(req.query.after || '0', 10) || 0;
  const conv = convId ? getConv(convId) : null;
  if (!conv || !vt || !conv.visitor_token || !sameToken(vt, conv.visitor_token)) return res.json({ items: [] });
  const rows = db.prepare("SELECT id,role,content,at,attachment FROM messages WHERE conv_id=? AND id>? AND role!='note' ORDER BY id").all(convId, after);
  rows.forEach(r => { try { r.attachment = r.attachment ? JSON.parse(r.attachment) : null; } catch (e) { r.attachment = null; } });
  res.json({ items: rows });
});
// 公开配置：widget 动态读取（含外观设置）
app.get('/api/config', (req, res) => {
  const get = (k, d) => { try { const r = db.prepare('SELECT value FROM settings WHERE key=?').get(k); return r ? JSON.parse(r.value) : d; } catch (e) { return d; } };
  const w = get('widget', {});
  const lang = AI.normalizeLang(req.query.lang) || 'zh';
  const base = { brand: w.brand || String(CFG.siteName || 'S').trim().slice(0, 1).toUpperCase(), color: w.color || '#153e5c', position: w.position || 'right' };
  let widget;
  if (lang === 'zh') {
    widget = Object.assign(base, {
      title: w.title || CFG.siteName,
      subtitle: w.subtitle || '智能客服在线 · 通常几分钟内回复',
      welcome: w.welcome || '',
      quick: w.quick || []
    });
  } else {
    const wt = WIDGET_I18N[lang] || WIDGET_I18N.en;
    widget = Object.assign(base, { title: wt.title, subtitle: wt.subtitle, welcome: '', quick: wt.quick });
  }
  res.json({ siteName: CFG.siteName, email: CFG.contactEmail, lang, widget });
});

// 访客发消息/附件 → AI 回答
app.post('/api/chat', async (req, res) => {
  try {
    if (tooMany(chatRate, clientIp(req), 30, 60 * 1000)) return res.status(429).json({ error: '请求过于频繁，请稍后再试' });
    const body = (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) ? req.body : {};
    if (body.message !== undefined && body.message !== null && typeof body.message !== 'string') return res.status(400).json({ error: '消息格式错误' });
    if (body.conversationId !== undefined && body.conversationId !== null && typeof body.conversationId !== 'string') return res.status(400).json({ error: '会话格式错误' });
    if (body.lang !== undefined && body.lang !== null && typeof body.lang !== 'string') return res.status(400).json({ error: '语言参数错误' });
    if (body.attachment !== undefined && body.attachment !== null && (typeof body.attachment !== 'object' || Array.isArray(body.attachment))) return res.status(400).json({ error: '附件格式错误' });
    const text = typeof body.message === 'string' ? body.message.trim() : '';
    const reqLang = AI.normalizeLang(body.lang);
    const vt = typeof body.visitorToken === 'string' ? body.visitorToken : '';
    const att = cleanAttachment(body.attachment);
    const hasAtt = !!(att && att.url);
    let conv = (typeof body.conversationId === 'string' && body.conversationId) ? getConv(body.conversationId) : null;
    if (conv && (!vt || !conv.visitor_token || !sameToken(vt, conv.visitor_token))) conv = null;
    if (conv && conv.status === 'closed') conv = null; // 已结束的会话不再复用，自动开新会话
    // 回复语言按访客提问文本自动识别；挂件 UI 语言仍由网站语言决定（lang 字段只作会话归属）
    const askLang = AI.detectLang(text, null) || reqLang || (conv && conv.lang) || 'zh';
    if (!text && !hasAtt) return res.status(400).json({ error: srvText('empty', askLang) });
    if (!conv) conv = createConv(Object.assign({}, body, { lang: reqLang || AI.detectLang(text, null) }));
    else if (reqLang && reqLang !== conv.lang) {
      // 网站语言切换后复用旧会话时，同步会话语言，后续回复跟随站点语言
      db.prepare('UPDATE conversations SET lang=? WHERE id=?').run(reqLang, conv.id);
      conv.lang = reqLang;
    }
    const extra = hasAtt ? { attachment: att } : null;

    // 转人工指令：直接转，不调 AI
    if (isHandoff(text)) {
      addMsg(conv.id, 'user', text || '[图片]', extra);
      ensureLeadFromMessage(conv, text);
      db.prepare("UPDATE conversations SET status='needs_human', transfer_note=? WHERE id=?").run('访客主动转人工', conv.id);
      const reply = srvText('handoff', askLang, CFG.contactEmail);
      const mid = addMsg(conv.id, 'bot', reply, { model: 'handoff' });
      return res.json({ conversationId: conv.id, visitorToken: conv.visitor_token, reply, status: 'needs_human', lastMsgId: mid });
    }

    // 人工已接管的会话：AI 静默，消息只入库等人工回复
    if (conv.status === 'human_active') {
      addMsg(conv.id, 'user', text || '[图片]', extra);
      ensureLeadFromMessage(conv, text);
      const last = db.prepare('SELECT MAX(id) m FROM messages WHERE conv_id=?').get(conv.id).m;
      return res.json({ conversationId: conv.id, visitorToken: conv.visitor_token, reply: null, status: 'human_active', lastMsgId: last });
    }

    // 只发图片/附件（无文字）：AI 看不懂，直接转人工
    if (hasAtt && !text) {
      addMsg(conv.id, 'user', '[图片/附件]', extra);
      ensureLeadFromMessage(conv, text);
      db.prepare("UPDATE conversations SET status='needs_human', transfer_note=? WHERE id=?").run('客户发送附件，需人工查看', conv.id);
      const reply = srvText('attach', askLang);
      const mid = addMsg(conv.id, 'bot', reply, { model: 'handoff' });
      return res.json({ conversationId: conv.id, visitorToken: conv.visitor_token, reply, status: 'needs_human', lastMsgId: mid });
    }

    addMsg(conv.id, 'user', text, extra);
    ensureLeadFromMessage(conv, text);

    // 澄清选项：访客回复数字（1/2/3）→ 直接取对应条目的答案
    const pend = pendingClarify.get(conv.id);
    if (pend && Date.now() - pend.at < 10 * 60 * 1000) {
      pendingClarify.delete(conv.id);
      const mm = text.trim().match(/^(?:第)?([1-9])(?:个|项|条|号)?$/);
      if (mm && pend.options[Number(mm[1]) - 1]) {
        const opt = pend.options[Number(mm[1]) - 1];
        const midPick = addMsg(conv.id, 'bot', opt.answer, { model: 'kb-local-pick' });
        return res.json({ conversationId: conv.id, visitorToken: conv.visitor_token, reply: opt.answer, status: conv.status, lastMsgId: midPick });
      }
    } else if (pend) {
      pendingClarify.delete(conv.id);
    }

    const history = convMessages(conv.id).slice(0, -1);
    const result = await AI.aiAnswer(text, history, kbArticles(askLang), askLang, { email: CFG.contactEmail });
    if (result.clarify && result.clarify.length) {
      pendingClarify.set(conv.id, { options: result.clarify, at: Date.now() });
      if (pendingClarify.size > 300) { const k0 = pendingClarify.keys().next().value; pendingClarify.delete(k0); }
    }
    if (result.unanswered) logUnanswered(text, askLang);
    const mid = addMsg(conv.id, 'bot', result.reply, result);

    let status = conv.status;
    if (result.needHuman || result.outOfScope) status = 'needs_human';
    db.prepare('UPDATE conversations SET status=? WHERE id=?').run(status, conv.id);

    res.json({ conversationId: conv.id, visitorToken: conv.visitor_token, reply: result.reply, status, lang: result.lang, model: result.model, lastMsgId: mid });
  } catch (e) {
    console.error('[chat error]', e.message);
    const lg = AI.detectLang(String((req.body && req.body.message) || ''), null) || AI.normalizeLang(req.body && req.body.lang) || 'zh';
    res.status(500).json({ error: srvText('error', lg) });
  }
});

// ===== CMS 单点登录 / 内部服务认证 =====
function verifyCmsJwt(token) {
  try {
    const parts = String(token || '').split('.');
    if (parts.length !== 3) return null;
    const h = parts[0], p = parts[1], sig = parts[2];
    const expect = crypto.createHmac('sha256', CMS_JWT_SECRET).update(h + '.' + p).digest('base64url');
    if (expect.length !== sig.length || !crypto.timingSafeEqual(Buffer.from(expect), Buffer.from(sig))) return null;
    const payload = JSON.parse(Buffer.from(p, 'base64url').toString('utf8'));
    if (payload.exp && Date.now() / 1000 > payload.exp) return null;
    return payload;
  } catch (e) { return null; }
}
function notifyCmsLead(lead) {
  try {
    fetch(CMS_API_BASE + '/api/internal/cs-lead', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-cms-internal': CMS_INTERNAL_SECRET }, body: JSON.stringify(lead), signal: AbortSignal.timeout(5000) }).catch(function () {});
  } catch (e) {}
}

// ===== 管理后台 API（Bearer token）=====
// 认证：AI 客服 session token / CMS 内部服务 / CMS JWT 单点登录
function adminAuth(req, res, next) {
  if (req.headers['x-cms-internal'] === CMS_INTERNAL_SECRET) {
    req.user = { username: 'cms-sync', name: 'CMS同步', role: 'admin' };
    return next();
  }
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const s = db.prepare('SELECT user_id FROM sessions WHERE token=?').get(token);
  if (s) {
    const u = db.prepare('SELECT * FROM users WHERE id=?').get(s.user_id);
    if (!u || u.status !== 'active') return res.status(401).json({ error: '账号已停用' });
    req.user = u;
    return next();
  }
  const cu = verifyCmsJwt(token);
  if (cu && cu.username) {
    req.user = { id: 'cms-' + cu.username, username: cu.username, name: cu.display_name || cu.username, role: cu.role === 'admin' ? 'admin' : 'agent', status: 'active' };
    return next();
  }
  return res.status(401).json({ error: '未授权' });
}
function adminOnly(req, res, next) {
  if (!req.user || req.user.role !== 'admin') return res.status(403).json({ error: '仅管理员可操作' });
  next();
}
// 审计日志
function reqIp(req) { return req.ip || req.socket.remoteAddress || ''; }
function audit(req, action, detail) {
  try {
    db.prepare('INSERT INTO audit_log (user,user_name,action,detail,ip) VALUES (?,?,?,?,?)')
      .run(req.user ? req.user.username : '', req.user ? (req.user.name || '') : '', action, detail || '', reqIp(req));
  } catch (e) {}
}
// 登录：用户名 + 密码（同 IP 连续失败 5 次锁 15 分钟）
app.post('/api/admin/login', (req, res) => {
  const ip = clientIp(req);
  const rec = adminLoginFails.get(ip);
  if (rec && rec.until > Date.now()) return res.status(429).json({ error: '登录失败次数过多，请 15 分钟后再试' });
  if (rec && rec.until && rec.until <= Date.now()) adminLoginFails.delete(ip);
  const body = (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) ? req.body : {};
  const username = typeof body.username === 'string' ? body.username.trim().toLowerCase() : '';
  const pw = typeof body.password === 'string' ? body.password : '';
  const u = username ? db.prepare('SELECT * FROM users WHERE username=?').get(username) : null;
  const ok = !!(u && u.status === 'active' && verifyPassword(pw, u.pass_hash));
  db.prepare('INSERT INTO login_logs (username,user_name,ok,ip) VALUES (?,?,?,?)')
    .run(username, u ? u.name : '', ok ? 1 : 0, ip);
  try { db.prepare('INSERT INTO audit_log (user,user_name,action,detail,ip) VALUES (?,?,?,?,?)').run(username, u?u.name:'', ok?'登录成功':'登录失败', '', reqIp(req)); } catch(e){}
  if (!ok) {
    const cur = adminLoginFails.get(ip) || { count: 0 };
    cur.count += 1;
    if (cur.count >= 5) { cur.until = Date.now() + 15 * 60 * 1000; cur.count = 0; }
    adminLoginFails.set(ip, cur);
    pruneLimitMap(adminLoginFails);
    return res.status(401).json({ error: '用户名或密码错误' });
  }
  adminLoginFails.delete(ip);
  const token = crypto.randomBytes(24).toString('hex');
  db.prepare('INSERT INTO sessions (token,user_id) VALUES (?,?)').run(token, u.id);
  db.prepare('UPDATE users SET last_login_at=? WHERE id=?').run(nowISO(), u.id);
  res.json({ token, user: { username: u.username, name: u.name, role: u.role } });
});
app.post('/api/admin/logout', adminAuth, (req, res) => {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  db.prepare('DELETE FROM sessions WHERE token=?').run(token);
  res.json({ ok: true });
});
app.get('/api/admin/me', adminAuth, (req, res) => {
  res.json({ user: { username: req.user.username, name: req.user.name, role: req.user.role } });
});
// ===== 用户管理（仅管理员）=====
app.get('/api/admin/users', adminAuth, adminOnly, (req, res) => {
  const rows = db.prepare('SELECT id,username,name,role,status,created_at,last_login_at FROM users ORDER BY created_at').all();
  res.json({ items: rows });
});
app.post('/api/admin/users', adminAuth, adminOnly, (req, res) => {
  const username = String(req.body.username || '').trim().toLowerCase();
  const pw = String(req.body.password || '');
  if (!username || !pw) return res.status(400).json({ error: '用户名和密码必填' });
  if (!/^[a-z0-9_-]{3,20}$/.test(username)) return res.status(400).json({ error: '用户名需 3-20 位小写字母/数字/下划线/横线' });
  if (db.prepare('SELECT id FROM users WHERE username=?').get(username)) return res.status(400).json({ error: '用户名已存在' });
  const id = uid('u');
  db.prepare('INSERT INTO users (id,username,pass_hash,name,role,status) VALUES (?,?,?,?,?,?)')
    .run(id, username, hashPassword(pw), String(req.body.name || '').trim(), req.body.role === 'admin' ? 'admin' : 'agent', 'active');
  audit(req, '新建用户', username);
  res.json({ ok: true, id });
});
app.put('/api/admin/users/:id', adminAuth, adminOnly, (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(req.params.id);
  if (!u) return res.status(404).json({ error: '用户不存在' });
  const name = String(req.body.name !== undefined ? req.body.name : u.name).trim();
  const role = (req.body.role === 'admin' || req.body.role === 'agent') ? req.body.role : u.role;
  const status = (req.body.status === 'disabled' || req.body.status === 'active') ? req.body.status : u.status;
  // 不能停用/降级最后一个管理员
  if (u.role === 'admin' && (role !== 'admin' || status !== 'active')) {
    const admins = db.prepare("SELECT COUNT(*) n FROM users WHERE role='admin' AND status='active'").get().n;
    if (admins <= 1) return res.status(400).json({ error: '不能停用或降级最后一个管理员' });
  }
  db.prepare('UPDATE users SET name=?,role=?,status=? WHERE id=?').run(name, role, status, u.id);
  if (req.body.password) db.prepare('UPDATE users SET pass_hash=? WHERE id=?').run(hashPassword(String(req.body.password)), u.id);
  if (status === 'disabled') db.prepare('DELETE FROM sessions WHERE user_id=?').run(u.id);
  audit(req, '编辑用户', u.username + ' → ' + role + '/' + status);
  res.json({ ok: true });
});
app.delete('/api/admin/users/:id', adminAuth, adminOnly, (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(req.params.id);
  if (!u) return res.status(404).json({ error: '用户不存在' });
  if (u.username === 'admin') return res.status(400).json({ error: '不能删除默认管理员' });
  db.prepare('DELETE FROM sessions WHERE user_id=?').run(u.id);
  db.prepare('DELETE FROM users WHERE id=?').run(u.id);
  audit(req, '删除用户', u.username);
  res.json({ ok: true });
});
app.get('/api/admin/login-logs', adminAuth, adminOnly, (req, res) => {
  res.json({ items: db.prepare('SELECT * FROM login_logs ORDER BY id DESC LIMIT 100').all() });
});
app.get('/api/admin/stats', adminAuth, (req, res) => {
  res.json({
    conversations: db.prepare('SELECT COUNT(*) n FROM conversations').get().n,
    messages: db.prepare('SELECT COUNT(*) n FROM messages').get().n,
    kb: db.prepare('SELECT COUNT(*) n FROM kb WHERE enabled=1').get().n,
    needsHuman: db.prepare("SELECT COUNT(*) n FROM conversations WHERE status='needs_human'").get().n
  });
});
app.get('/api/admin/conversations', adminAuth, (req, res) => {
  const rows = db.prepare(`SELECT c.*, (SELECT content FROM messages WHERE conv_id=c.id ORDER BY id DESC LIMIT 1) last_msg,
    (SELECT COUNT(*) FROM messages WHERE conv_id=c.id AND role='user') user_msgs
    FROM conversations c ORDER BY c.updated_at DESC LIMIT 100`).all();
  res.json({ items: rows });
});
app.get('/api/admin/conversations/:id/messages', adminAuth, (req, res) => {
  const rows = db.prepare('SELECT * FROM messages WHERE conv_id=? ORDER BY id').all(req.params.id);
  rows.forEach(r => { try { r.attachment = r.attachment ? JSON.parse(r.attachment) : null; } catch (e) { r.attachment = null; } });
  res.json({ items: rows });
});
app.post('/api/admin/conversations/:id/reply', adminAuth, (req, res) => {
  const conv = getConv(req.params.id);
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  const text = String(req.body.message || '').trim();
  const att = req.body.attachment || null;
  if (!text && !(att && att.url)) return res.status(400).json({ error: '消息不能为空' });
  const replyBy = (req.user && (req.user.name || req.user.username)) || '管理员';
  addMsg(conv.id, 'agent', text || '[附件]', { attachment: att, replyBy });
  db.prepare("UPDATE conversations SET status='human_active', assignee=?, updated_at=? WHERE id=?").run(replyBy, nowISO(), conv.id);
  res.json({ ok: true });
});
app.get('/api/admin/kb', adminAuth, adminOnly, (req, res) => {
  res.json({ items: db.prepare('SELECT * FROM kb ORDER BY updated_at DESC').all() });
});
app.post('/api/admin/kb', adminAuth, adminOnly, (req, res) => {
  const id = uid('kb');
  db.prepare('INSERT INTO kb (id,question,answer,source) VALUES (?,?,?,?)')
    .run(id, req.body.question || '', req.body.answer || '', 'manual');
  scheduleKbTranslations();
  res.json({ ok: true, id });
});
app.put('/api/admin/kb/:id', adminAuth, adminOnly, (req, res) => {
  db.prepare('UPDATE kb SET question=?,answer=?,updated_at=? WHERE id=?')
    .run(req.body.question || '', req.body.answer || '', nowISO(), req.params.id);
  scheduleKbTranslations();
  res.json({ ok: true });
});
app.delete('/api/admin/kb/:id', adminAuth, adminOnly, (req, res) => {
  db.prepare('DELETE FROM kb WHERE id=?').run(req.params.id);
  res.json({ ok: true });
});
// KB 批量保存（后台整表编辑）
app.post('/api/admin/kb/bulk', adminAuth, adminOnly, (req, res) => {
  const items = req.body.items || [];
  const upsert = db.prepare('INSERT INTO kb (id,question,answer,source,updated_at) VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET question=excluded.question,answer=excluded.answer,updated_at=excluded.updated_at');
  const del = db.prepare('DELETE FROM kb WHERE id=?');
  const keep = [];
  try {
    for (const k of items) {
      if (!k.answer && !k.question) continue;
      upsert.run(k.id || uid('kb'), k.question || '', k.answer || '', k.source || 'manual', nowISO());
      keep.push(k.id);
    }
    // 删除不在草稿里的手工条目（保留 seed / cms 来源）
    for (const row of db.prepare("SELECT id,source FROM kb WHERE source='manual'").all()) {
      if (!keep.includes(row.id)) del.run(row.id);
    }
    scheduleKbTranslations();
    res.json({ ok: true, count: keep.length });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// P0：CMS FAQ 同步（官网首页 FAQ -> AI 客服知识库，source='cms_faq'）
// 未答上的问题：访客问了但知识库没匹配上（已转人工），后台补齐后可自动作答
app.get('/api/admin/unanswered', adminAuth, adminOnly, (req, res) => {
  res.json({ items: db.prepare('SELECT * FROM unanswered ORDER BY count DESC, last_at DESC LIMIT 200').all() });
});
app.post('/api/admin/unanswered/:id/dismiss', adminAuth, adminOnly, (req, res) => {
  db.prepare('DELETE FROM unanswered WHERE id=?').run(Number(req.params.id) || 0);
  res.json({ ok: true });
});
app.post('/api/admin/unanswered/:id/to-kb', adminAuth, adminOnly, (req, res) => {
  const row = db.prepare('SELECT * FROM unanswered WHERE id=?').get(Number(req.params.id) || 0);
  if (!row) return res.status(404).json({ ok: false, error: '记录不存在' });
  const answer = String((req.body && req.body.answer) || '').trim();
  if (!answer) return res.status(400).json({ ok: false, error: '请填写回答' });
  const question = String((req.body && req.body.question) || row.text || '').trim().slice(0, 200);
  const id = uid('kb');
  db.prepare('INSERT INTO kb (id,question,answer,source) VALUES (?,?,?,?)').run(id, question, answer, 'from-unanswered');
  db.prepare('DELETE FROM unanswered WHERE id=?').run(row.id);
  scheduleKbTranslations();
  try { audit(req, '未命中问题入库', question.slice(0, 40)); } catch (e) {}
  res.json({ ok: true, id });
});

app.post('/api/admin/kb/faq-sync', adminAuth, adminOnly, (req, res) => {
  const items = Array.isArray(req.body.items) ? req.body.items : [];
  try {
    const tx = db.transaction(() => {
      db.prepare("DELETE FROM kb WHERE source='cms_faq'").run();
      const ins = db.prepare("INSERT INTO kb (id,question,answer,source,enabled,updated_at) VALUES (?,?,?,?,?,?)");
      for (const it of items) {
        const q = String(it.question || '').trim();
        const a = String(it.answer || '').trim();
        if (!q || !a) continue;
        ins.run(uid('faq'), q, a, 'cms_faq', 1, nowISO());
      }
    });
    tx();
    scheduleKbTranslations();
    const n = db.prepare("SELECT COUNT(*) n FROM kb WHERE source='cms_faq'").get().n;
    res.json({ ok: true, synced: n });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 会话关闭
app.post('/api/admin/conversations/:id/close', adminAuth, (req, res) => {
  const c = getConv(req.params.id);
  db.prepare("UPDATE conversations SET status='closed', close_reason=?, updated_at=? WHERE id=?").run('客服手动结束', nowISO(), req.params.id);
  addMsg(req.params.id, 'bot', srvText('closed', (c && c.lang) || 'zh'));
  audit(req, '关闭会话', req.params.id);
  res.json({ ok: true });
});

// ===== 线索管理=====
app.get('/api/admin/leads', adminAuth, adminOnly, (req, res) => {
  const q = String(req.query.q || '');
  const rows = db.prepare('SELECT * FROM leads ORDER BY created_at DESC LIMIT 500').all();
  res.json({ items: q ? rows.filter(r => [r.name,r.email,r.product,r.market].join(' ').toLowerCase().includes(q.toLowerCase())) : rows });
});
app.post('/api/admin/leads', adminAuth, adminOnly, (req, res) => {
  const id = uid('l');
  db.prepare('INSERT INTO leads (id,name,email,product,market,note,status,source) VALUES (?,?,?,?,?,?,?,?)')
    .run(id, req.body.name || '', req.body.email || '', req.body.product || '', req.body.market || '',
         req.body.note || '', req.body.status || 'new', req.body.source || 'manual');
  if (req.body.email) notifyCmsLead({ lead_id: id, name: req.body.name || '', email: req.body.email || '', product: req.body.product || '', market: req.body.market || '', note: req.body.note || '来自 AI 客服线索管理', source: req.body.source || 'manual', page: '' });
  res.json({ ok: true, id });
});
app.put('/api/admin/leads/:id', adminAuth, adminOnly, (req, res) => {
  db.prepare('UPDATE leads SET name=?,email=?,product=?,market=?,note=?,status=?,updated_at=? WHERE id=?')
    .run(req.body.name || '', req.body.email || '', req.body.product || '', req.body.market || '',
         req.body.note || '', req.body.status || 'new', nowISO(), req.params.id);
  res.json({ ok: true });
});
app.delete('/api/admin/leads/:id', adminAuth, adminOnly, (req, res) => {
  db.prepare('DELETE FROM leads WHERE id=?').run(req.params.id);
  audit(req, '删除线索', req.params.id);
  res.json({ ok: true });
});

// ===== 快捷回复（话术库）=====
app.get('/api/admin/canned', adminAuth, (req, res) => {
  res.json({ items: db.prepare('SELECT * FROM canned_replies ORDER BY category,created_at').all() });
});
app.post('/api/admin/canned', adminAuth, (req, res) => {
  const id = uid('cr');
  db.prepare('INSERT INTO canned_replies (id,title,content,category) VALUES (?,?,?,?)')
    .run(id, req.body.title || '', String(req.body.content || ''), req.body.category || '通用');
  audit(req, '新建话术', req.body.title || '');
  res.json({ ok: true, id });
});
app.put('/api/admin/canned/:id', adminAuth, (req, res) => {
  db.prepare('UPDATE canned_replies SET title=?,content=?,category=?,updated_at=? WHERE id=?')
    .run(req.body.title || '', String(req.body.content || ''), req.body.category || '通用', nowISO(), req.params.id);
  audit(req, '编辑话术', req.body.title || req.params.id);
  res.json({ ok: true });
});
app.delete('/api/admin/canned/:id', adminAuth, (req, res) => {
  db.prepare('DELETE FROM canned_replies WHERE id=?').run(req.params.id);
  audit(req, '删除话术', req.params.id);
  res.json({ ok: true });
});

// ===== 审计日志 =====
app.get('/api/admin/audit', adminAuth, adminOnly, (req, res) => {
  const limit = Math.min(500, parseInt(req.query.limit || '200', 10) || 200);
  const action = String(req.query.action || '');
  const rows = action
    ? db.prepare('SELECT * FROM audit_log WHERE action LIKE ? ORDER BY id DESC LIMIT ?').all('%' + action + '%', limit)
    : db.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?').all(limit);
  res.json({ items: rows });
});

// ===== 会话标签 / 优先级 =====
app.put('/api/admin/conversations/:id/meta', adminAuth, (req, res) => {
  const tags = Array.isArray(req.body.tags) ? req.body.tags.join(',') : String(req.body.tags || '');
  const priority = ['low','normal','high'].indexOf(req.body.priority) >= 0 ? req.body.priority : 'normal';
  db.prepare('UPDATE conversations SET tags=?,priority=? WHERE id=?').run(tags, priority, req.params.id);
  audit(req, '修改会话标记', req.params.id + ' → ' + (req.body.priority || 'normal') + ' / ' + tags);
  res.json({ ok: true });
});

// ===== 内部备注（私注，客户不可见）=====
app.post('/api/admin/conversations/:id/note', adminAuth, (req, res) => {
  const content = String(req.body.content || '').trim();
  if (!content) return res.status(400).json({ error: '备注不能为空' });
  const mid = addMsg(req.params.id, 'note', content, { replyBy: req.user.name || req.user.username });
  audit(req, '添加内部备注', req.params.id);
  res.json({ ok: true, lastMsgId: mid });
});

// ===== 配置读写：挂件外观 / 邮件设置=====
app.get('/api/admin/settings', adminAuth, adminOnly, (req, res) => {
  const out = {};
  for (const r of db.prepare('SELECT key,value FROM settings').all()) {
    try { out[r.key] = JSON.parse(r.value); } catch (e) { out[r.key] = r.value; }
  }
  if (!out.session_timeout) out.session_timeout = { human: 0, bot: 0 };
  res.json({ settings: out });
});
// 手动触发一次超时扫描
app.post('/api/admin/sweep-idle', adminAuth, adminOnly, (req, res) => {
  const before = db.prepare("SELECT COUNT(*) n FROM conversations WHERE status IN ('bot','needs_human','human_active')").get().n;
  sweepIdleConversations();
  const after = db.prepare("SELECT COUNT(*) n FROM conversations WHERE status IN ('bot','needs_human','human_active')").get().n;
  res.json({ ok: true, closed: before - after });
});
app.put('/api/admin/settings', adminAuth, adminOnly, (req, res) => {
  const stmt = db.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
  for (const [k, v] of Object.entries(req.body.settings || req.body)) {
    stmt.run(k, JSON.stringify(v));
  }
  // 同步站点信息到公开 config（转人工话术用）
  if (req.body.settings && req.body.settings.site) {
    CFG.siteName = req.body.settings.site.name || CFG.siteName;
    CFG.contactEmail = req.body.settings.site.email || CFG.contactEmail;
    fs.writeFileSync(CFG_PATH, JSON.stringify(CFG, null, 2));
  }
  if (req.body.widget) {
    CFG.siteName = req.body.widget.title || CFG.siteName;
    fs.writeFileSync(CFG_PATH, JSON.stringify(CFG, null, 2));
  }
  audit(req, '修改设置', Object.keys(req.body.settings || req.body).join(','));
  res.json({ ok: true });
});

// 文章自动纳库：从 CMS 数据库只读同步（不改 CMS）
// CMS 数据库路径由 config.json 的 cmsDbPath 指定（不同站点路径不同，不写死）
app.post('/api/admin/sync-articles', adminAuth, adminOnly, (req, res) => {
  try {
    if (!CFG.cmsDbPath) return res.status(400).json({ error: '未配置 cmsDbPath（站点 CMS 的 data/cms.db 路径）' });
    const Sqlite = require('better-sqlite3');
    const cdb = new Sqlite(CFG.cmsDbPath, { readonly: true });
    const arts = cdb.prepare("SELECT title,excerpt,body,slug FROM articles WHERE status='published'").all();
    cdb.close();
    let added = 0, updated = 0, removed = 0;
    // 删除已从 CMS 移除的文章条目（只删 cms-article 来源的）
    const validIds = arts.map(a => 'article-' + a.slug);
    const stale = db.prepare("SELECT id FROM kb WHERE source LIKE 'cms-article:%'").all();
    for (const row of stale) {
      if (!validIds.includes(row.id)) { db.prepare('DELETE FROM kb WHERE id=?').run(row.id); removed++; }
    }
    for (const a of arts) {
      const text = String(a.body || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      if (!a.title || !text) continue;
      const id = 'article-' + a.slug;
      const exist = db.prepare('SELECT id FROM kb WHERE id=?').get(id);
      if (exist) {
        db.prepare('UPDATE kb SET question=?,answer=?,source=?,updated_at=? WHERE id=?')
          .run(a.title, (a.excerpt ? a.excerpt + ' ' : '') + text.slice(0, 1200), 'cms-article:' + a.slug, nowISO(), id);
        updated++;
      } else {
        db.prepare('INSERT INTO kb (id,question,answer,source) VALUES (?,?,?,?)')
          .run(id, a.title, (a.excerpt ? a.excerpt + ' ' : '') + text.slice(0, 1200), 'cms-article:' + a.slug);
        added++;
      }
    }
    scheduleKbTranslations();
    res.json({ ok: true, total: arts.length, added, updated, removed });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

const PORT = CFG.port;
const HOST = CFG.host || '127.0.0.1';
app.listen(PORT, HOST, () => {
  console.log('===================================');
  console.log(' 智能客服（独立系统）');
  console.log(' 监听: ' + HOST + ':' + PORT);
  console.log(' 端口: ' + PORT);
  console.log(' 模式: 纯本地知识库智能客服（AI 未启用）');
  console.log(' 知识库: ' + db.prepare('SELECT COUNT(*) n FROM kb').get().n + ' 条');
  console.log('===================================');
  sweepIdleConversations();
  setInterval(sweepIdleConversations, 60 * 1000);
  setTimeout(scheduleKbTranslations, 1500);
});
