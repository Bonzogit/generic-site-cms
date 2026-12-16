const express = require('express');
const http = require('http');
const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const nodemailer = require('nodemailer');
const { optimize } = require('./optimizer');

const PORT = 18950;
const DB_PATH = '/opt/generic-cms/data/cms.db';
const JWT_SECRET = process.env.JWT_SECRET || 'generic-cms-secret-2026';
const OPS_ROUTE = '/ops-4484f5a7e3';
const OPS_PASS_FILE = '/opt/generic-cms/data/.ops_passcode';
const OPS_SENSITIVE_KEYS = new Set(['google_verify','bing_verify','baidu_verify','sogou_verify','bytedance_verify','baidu_push_token','indexnow_key']);
const CS_INTERNAL_BASE = 'http://172.23.0.1:8895';
const CS_ADMIN_HTML = '/opt/generic-cs/public/index.html';
const CMS_INTERNAL_SECRET = 'generic-cms-internal-2026';
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.exec(fs.readFileSync('/opt/generic-cms/schema.sql', 'utf8'));

// ---- P0 迁移：新表 / 新列 / 默认设置（幂等，可重复启动）----
db.exec(`
CREATE TABLE IF NOT EXISTS page_copy (
  page_file TEXT NOT NULL, slot TEXT NOT NULL, label TEXT DEFAULT '',
  content TEXT DEFAULT '', updated_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (page_file, slot)
);
CREATE TABLE IF NOT EXISTS page_seo (
  page_file TEXT PRIMARY KEY, title TEXT DEFAULT '', description TEXT DEFAULT '',
  og_image TEXT DEFAULT '', noindex INTEGER DEFAULT 0,
  updated_at TEXT DEFAULT (datetime('now'))
);`);
try {
  const fcols = db.prepare('PRAGMA table_info(faqs)').all().map(r => r.name);
  const ucols = db.prepare('PRAGMA table_info(users)').all().map(r => r.name);
  if (!ucols.includes('status')) db.exec("ALTER TABLE users ADD COLUMN status TEXT DEFAULT 'active'");
  if (!fcols.includes('enabled')) db.exec('ALTER TABLE faqs ADD COLUMN enabled INTEGER DEFAULT 1');
  if (!fcols.includes('updated_at')) db.exec('ALTER TABLE faqs ADD COLUMN updated_at TEXT');
  db.exec("UPDATE faqs SET enabled=1 WHERE enabled IS NULL");
} catch (e) { console.error('faqs migrate:', e.message); }
try {
  const insSet = db.prepare('INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)');
  [
    ['site_phone', '+86 771 000 0000'], ['site_address', '中国 · 广西 · 南宁'],
    ['social_instagram', 'https://www.instagram.com/'], ['social_linkedin', 'https://www.linkedin.com/'], ['social_vimeo', 'https://vimeo.com/'],
    ['theme_primary', '#0a5cfc'], ['theme_bg', '#ffffff'], ['theme_text', '#0d0c11'], ['theme_accent', '#efeef4'],
  ].forEach(([k, v]) => insSet.run(k, v));
} catch (e) { console.error('settings seed:', e.message); }


// ---- 全面升级迁移（幂等）----
try {
  db.exec(`
  CREATE TABLE IF NOT EXISTS inquiry_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    inquiry_id INTEGER NOT NULL,
    content TEXT DEFAULT '',
    author TEXT DEFAULT '',
    created_at TEXT DEFAULT (datetime('now','localtime'))
  );
  CREATE TABLE IF NOT EXISTS page_views (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    path TEXT DEFAULT '/',
    referrer TEXT DEFAULT '',
    channel TEXT DEFAULT 'direct',
    source TEXT DEFAULT '',
    visitor TEXT DEFAULT '',
    created_at TEXT DEFAULT (datetime('now','localtime'))
  );
  CREATE INDEX IF NOT EXISTS idx_pv_time ON page_views(created_at);
  CREATE INDEX IF NOT EXISTS idx_pv_path ON page_views(path);
  CREATE TABLE IF NOT EXISTS audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT DEFAULT '',
    role TEXT DEFAULT '',
    method TEXT DEFAULT '',
    path TEXT DEFAULT '',
    detail TEXT DEFAULT '',
    created_at TEXT DEFAULT (datetime('now','localtime'))
  );
  CREATE TABLE IF NOT EXISTS products (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    slug TEXT UNIQUE,
    category TEXT DEFAULT '',
    summary TEXT DEFAULT '',
    description TEXT DEFAULT '',
    image TEXT DEFAULT '',
    pdf TEXT DEFAULT '',
    features TEXT DEFAULT '',
    specs TEXT DEFAULT '',
    sort INTEGER DEFAULT 0,
    status TEXT DEFAULT 'published',
    seo_title TEXT DEFAULT '',
    seo_description TEXT DEFAULT '',
    created_at TEXT DEFAULT (datetime('now','localtime')),
    updated_at TEXT DEFAULT (datetime('now','localtime'))
  );
  `);
  const icols = db.prepare('PRAGMA table_info(inquiries)').all().map(r => r.name);
  ['phone','country','market','website','gos_source','gos_channel','gos_landing','gos_first_seen'].forEach(c => { if (!icols.includes(c)) db.exec("ALTER TABLE inquiries ADD COLUMN " + c + " TEXT DEFAULT ''"); });
  if (!icols.includes('assigned_to')) db.exec("ALTER TABLE inquiries ADD COLUMN assigned_to TEXT DEFAULT ''");
  if (!icols.includes('next_follow_at')) db.exec("ALTER TABLE inquiries ADD COLUMN next_follow_at TEXT DEFAULT ''");
  if (!icols.includes('updated_at')) db.exec("ALTER TABLE inquiries ADD COLUMN updated_at TEXT DEFAULT ''");
  const acols = db.prepare('PRAGMA table_info(articles)').all().map(r => r.name);
  if (!acols.includes('publish_at')) db.exec("ALTER TABLE articles ADD COLUMN publish_at TEXT DEFAULT ''");
  const insSet2 = db.prepare('INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)');
  [
    ['whatsapp_number', ''], ['whatsapp_enabled', '0'],
    ['auto_reply_enabled', '0'], ['auto_reply_subject', '感谢您的咨询 - {{site_name}}'],
    ['auto_reply_body', '您好 {{name}}，\n\n我们已经收到您的咨询，会在 1-2 个工作日内回复您。\n\n如有紧急事项，可直接回复本邮件。\n\n{{site_name}}'],
    ['cookie_notice_enabled', '0'], ['cookie_notice_text', '我们使用 Cookie 以改善浏览体验与网站分析，继续浏览即表示同意。'],
  ].forEach(([k, v]) => insSet2.run(k, v));
} catch (e) { console.error('upgrade migrate:', e.message); }

const app = express();
app.use(express.json({ limit: '10mb' }));
app.use(express.text({ type: ['text/plain'], limit: '2mb' }));
app.use(express.urlencoded({ extended: true }));

// ---- CORS：允许官网前端跨域提交询盘 ----
const ALLOWED_ORIGINS = new Set([
  'https://aeline.nbshunyikeji.com',
  'https://www.aeline.nbshunyikeji.com',
  'https://cms2.nbshunyikeji.com',
]);
app.use((req, res, next) => {
  const origin = req.headers.origin || '';
  if (ALLOWED_ORIGINS.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// ---- 访问统计采集（公开，供官网 track.js 调用）----
const trackLimits = new Map();
app.post('/api/track', (req, res) => {
  try {
    const ip = req.ip || req.socket.remoteAddress || '';
    const now = Date.now();
    const rec = trackLimits.get(ip) || { count: 0, until: 0 };
    if (rec.until > now) return res.status(204).end();
    rec.count++;
    if (rec.count > 240) { rec.until = now + 60000; rec.count = 0; }
    trackLimits.set(ip, rec);
    const ua = String(req.headers['user-agent'] || '');
    if (/bot|crawl|spider|slurp|curl|wget|python|headless|monitor/i.test(ua)) return res.status(204).end();
    let b = req.body || {};
    if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = {}; } }
    const pth = String(b.path || '/').split('?')[0].slice(0, 200) || '/';
    const ref = String(b.referrer || '').slice(0, 300);
    let channel = String(b.channel || '').trim().slice(0, 40);
    let source = String(b.source || '').trim().slice(0, 80);
    if (!channel) {
      const host = (() => { try { return new URL(ref).hostname.replace(/^www\./, ''); } catch (e) { return ''; } })();
      if (!host || /aeline\.nbshunyikeji\.com$/.test(host)) { channel = 'direct'; source = ''; }
      else if (/google|bing|baidu|sogou|so\.com|yandex|duckduckgo|sm\.cn/.test(host)) { channel = 'search'; source = host; }
      else if (/chatgpt|openai|perplexity|claude|anthropic|doubao|deepseek|gemini|kimi|yiyan|tongyi/.test(host)) { channel = 'ai'; source = host; }
      else if (/facebook|instagram|linkedin|twitter|x\.com|tiktok|youtube|pinterest|whatsapp|weixin|weibo|xiaohongshu/.test(host)) { channel = 'social'; source = host; }
      else { channel = 'referral'; source = host; }
    }
    const day = new Date().toISOString().slice(0, 10);
    const visitor = require('crypto').createHash('md5').update(ip + '|' + ua + '|' + day).digest('hex').slice(0, 16);
    db.prepare("INSERT INTO page_views(path,referrer,channel,source,visitor,created_at) VALUES(?,?,?,?,?,datetime('now','localtime'))")
      .run(pth, ref, channel, source, visitor);
    res.status(204).end();
  } catch (e) { res.status(204).end(); }
});

// ---- 官网公开配置（挂件/WhatsApp/Cookie 提示）----
app.get('/api/site-config', (req, res) => {
  const st = getSettingsObj();
  res.set('Cache-Control', 'public, max-age=60');
  res.json({
    site_name: st.site_name || '界外出海',
    whatsapp_enabled: st.whatsapp_enabled === '1',
    whatsapp_number: st.whatsapp_number || '',
    cookie_notice_enabled: st.cookie_notice_enabled === '1',
    cookie_notice_text: st.cookie_notice_text || ''
  });
});


// ---- Auth ----
function auth(req, res, next) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch (e) {
    res.status(401).json({ error: '未登录或登录已过期' });
  }
}

function isOps(u){ return !!(u && u.ops === true); }
function opsAuth(req, res, next) {
  auth(req, res, () => {
    if (!isOps(req.user)) return res.status(403).json({ error: '仅内部运营入口可用' });
    next();
  });
}

function adminOnly(req, res, next) {
  if (req.user && req.user.role === 'admin') return next();
  res.status(403).json({ error: '仅管理员可操作' });
}

// 登录失败限流：同一 IP 连续失败 5 次，锁定 15 分钟（防暴力破解）
const loginFails = new Map();
const LOGIN_MAX_FAIL = 5, LOGIN_LOCK_MS = 15 * 60 * 1000;
app.post('/api/login', (req, res) => {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  const rec = loginFails.get(ip);
  if (rec && rec.until > Date.now()) {
    return res.status(429).json({ error: '登录失败次数过多，请 15 分钟后再试' });
  }
  if (rec && rec.until && rec.until <= Date.now()) loginFails.delete(ip);

  const { username, password } = req.body;
  const u = db.prepare('SELECT * FROM users WHERE username=?').get(username);
  if (!u || u.status === 'disabled' || !bcrypt.compareSync(password, u.password_hash)) {
    const cur = loginFails.get(ip) || { count: 0 };
    cur.count += 1;
    if (cur.count >= LOGIN_MAX_FAIL) {
      cur.until = Date.now() + LOGIN_LOCK_MS;
      cur.count = 0;
    }
    loginFails.set(ip, cur);
    return res.status(401).json({ error: '账号或密码错误' });
  }
  loginFails.delete(ip);
  const role = u.role || 'admin';
  const token = jwt.sign({ id: u.id, username: u.username, role: role, display_name: u.display_name || u.username, email: u.email || '' }, JWT_SECRET, { expiresIn: '30d' });
  res.json({ token, user: { id: u.id, username: u.username, display_name: u.display_name || u.username, role: role, email: u.email || '' } });
});

// 内部运营入口登录（独立口令，与客户后台账号分离）
const opsFails = new Map();
app.post('/api/internal/login', (req, res) => {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  const rec = opsFails.get(ip);
  if (rec && rec.until > Date.now()) return res.status(429).json({ error: '口令错误次数过多，请 15 分钟后再试' });
  if (rec && rec.until && rec.until <= Date.now()) opsFails.delete(ip);
  const pass = String((req.body && req.body.passcode) || '').trim();
  let real = '';
  try { real = fs.readFileSync(OPS_PASS_FILE, 'utf8').trim(); } catch (e) {}
  let ok = false;
  try { ok = !!(real && pass && pass.length === real.length && require('crypto').timingSafeEqual(Buffer.from(pass), Buffer.from(real))); } catch (e) { ok = false; }
  if (!ok) {
    const cur = opsFails.get(ip) || { count: 0 };
    cur.count += 1;
    if (cur.count >= 5) { cur.until = Date.now() + 15 * 60 * 1000; cur.count = 0; }
    opsFails.set(ip, cur);
    return res.status(401).json({ error: '内部口令错误' });
  }
  opsFails.delete(ip);
  const token = jwt.sign({ username: 'ops', role: 'ops', display_name: '内部运营', ops: true }, JWT_SECRET, { expiresIn: '12h' });
  res.json({ token, user: { username: 'ops', display_name: '内部运营' } });
});

app.get('/api/me', auth, (req, res) => {
  if (req.user && req.user.ops) return res.json({ user: { username: 'ops', role: 'ops', display_name: '内部运营' } });
  let u = null;
  try {
    if (req.user.id) u = db.prepare('SELECT id,username,display_name,email,role,COALESCE(status,\'active\') status FROM users WHERE id=?').get(req.user.id);
    if (!u && req.user.username) u = db.prepare('SELECT id,username,display_name,email,role,COALESCE(status,\'active\') status FROM users WHERE username=?').get(req.user.username);
  } catch (e) {}
  res.json({ user: u || req.user });
});

app.put('/api/password', auth, (req, res) => {
  const { old_password, new_password } = req.body;
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(req.user.id);
  if (!bcrypt.compareSync(old_password, u.password_hash)) return res.status(400).json({ error: '原密码错误' });
  db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(bcrypt.hashSync(new_password, 10), u.id);
  res.json({ ok: true });
});

// ---- 角色权限守卫：admin 全部 / editor 内容 / agent 客服与询盘 ----
app.use((req, res, next) => {
  if (!req.path.startsWith('/api/')) return next();
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  if (!token) return next();
  let u = null;
  try { u = jwt.verify(token, JWT_SECRET); } catch (e) { return next(); }
  if (!u || u.ops) return next();
  if (u.role === 'agent') {
    const p = req.path, m = req.method;
    const ok = ['/api/me','/api/password','/api/stats','/api/overview'].includes(p)
      || (p === '/api/settings' && m === 'GET')
      || p.startsWith('/api/cs')
      || (p === '/api/inquiries' && m === 'GET')
      || (p === '/api/inquiries/export' && m === 'GET')
      || (/^\/api\/inquiries\/\d+$/.test(p) && (m === 'PUT' || m === 'GET'))
      || (/^\/api\/inquiries\/\d+\/notes$/.test(p) && (m === 'GET' || m === 'POST'))
      || ((p === '/api/users' || p === '/api/users-lite') && m === 'GET')
      || (p === '/api/search' && m === 'GET');
    if (!ok) return res.status(403).json({ error: '当前账号无此操作权限' });
  } else if (u.role === 'editor') {
    const p = req.path, m = req.method;
    if (p.startsWith('/api/users') || p.startsWith('/api/backup') || p.startsWith('/api/email') || p.startsWith('/api/cs') || p.startsWith('/api/audit-logs') || p.startsWith('/api/seo/audit') || p.startsWith('/api/seo/perf') || p.startsWith('/api/seo/file') || p.startsWith('/api/seo/crawlers') || p.startsWith('/api/seo/indexnow') || p.startsWith('/api/seo/baidu-push') || p.startsWith('/api/seo/crawl-check')) {
      return res.status(403).json({ error: '当前账号无此操作权限' });
    }
    if (p === '/api/settings' && m === 'PUT' && req.body) {
      const blockedKeys = ['inject_head','inject_body','staging_mode','google_verify','bing_verify','baidu_verify','sogou_verify','bytedance_verify','baidu_push_token','indexnow_key','notify_email','smtp_host','smtp_port','smtp_user','smtp_password','mail_on_publish','auto_reply_enabled','auto_reply_subject','auto_reply_body'];
      if (Object.keys(req.body).some(k => blockedKeys.includes(k))) return res.status(403).json({ error: '当前账号无此操作权限' });
    }
  }
  next();
});

// ---- 操作日志 ----
app.use((req, res, next) => {
  if (!['POST','PUT','DELETE'].includes(req.method)) return next();
  if (!req.path.startsWith('/api/')) return next();
  if (/^\/api\/(track|cs|login|internal|preview)/.test(req.path)) return next();
  if (/^\/api\/seo\/(perf|audit|crawlers|crawl-check)/.test(req.path)) return next();
  const h = req.headers.authorization || '';
  const tk = h.startsWith('Bearer ') ? h.slice(7) : '';
  let u = null; try { u = jwt.verify(tk, JWT_SECRET); } catch (e) {}
  if (!u) return next();
  res.on('finish', () => {
    try {
      if (res.statusCode >= 400) return;
      const b = req.body || {};
      let detail = '';
      for (const k of ['title','name','question','status','username','subject']) {
        if (b[k] && typeof b[k] === 'string') detail += k + '=' + b[k].slice(0, 50) + ' ';
      }
      if (!detail && req.params && req.params.id) detail = 'id=' + req.params.id;
      if (!detail && req.path === '/api/publish') detail = '发布静态站';
      db.prepare("INSERT INTO audit_logs(username,role,method,path,detail,created_at) VALUES(?,?,?,?,?,datetime('now','localtime'))")
        .run(u.username || 'ops', u.role || (u.ops ? 'ops' : ''), req.method, req.path.slice(0, 120), detail.slice(0, 200));
    } catch (e) {}
  });
  next();
});
// ---- CMS 统一用户管理 ----
app.get('/api/users-lite', auth, (req, res) => {
  const rows = db.prepare("SELECT id,username,display_name,role FROM users WHERE COALESCE(status,'active')='active' ORDER BY id").all();
  res.json({ items: rows });
});
app.get('/api/users', auth, adminOnly, (req, res) => {
  const rows = db.prepare("SELECT id,username,display_name,email,role,COALESCE(status,'active') status,created_at FROM users ORDER BY id").all();
  res.json({ items: rows });
});
app.post('/api/users', auth, adminOnly, (req, res) => {
  const username = String(req.body.username || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const role = ['admin', 'editor', 'agent'].includes(req.body.role) ? req.body.role : 'editor';
  if (!/^[a-z0-9_-]{3,20}$/.test(username)) return res.status(400).json({ error: '用户名需 3-20 位小写字母/数字/下划线/横线' });
  if (password.length < 6) return res.status(400).json({ error: '密码至少 6 位' });
  if (db.prepare('SELECT id FROM users WHERE username=?').get(username)) return res.status(400).json({ error: '用户名已存在' });
  const info = db.prepare('INSERT INTO users(username,password_hash,display_name,email,role,status) VALUES(?,?,?,?,?,?)')
    .run(username, bcrypt.hashSync(password, 10), String(req.body.display_name || username).trim(), String(req.body.email || '').trim(), role, 'active');
  res.json({ ok: true, id: Number(info.lastInsertRowid) });
});
app.put('/api/users/:id', auth, adminOnly, (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(req.params.id);
  if (!u) return res.status(404).json({ error: '用户不存在' });
  const name = req.body.display_name !== undefined ? String(req.body.display_name).trim() : (u.display_name || '');
  const email = req.body.email !== undefined ? String(req.body.email).trim() : (u.email || '');
  const role = ['admin', 'editor', 'agent'].includes(req.body.role) ? req.body.role : (u.role || 'editor');
  const status = ['active', 'disabled'].includes(req.body.status) ? req.body.status : (u.status || 'active');
  if (u.role === 'admin' && (role !== 'admin' || status !== 'active')) {
    const admins = db.prepare("SELECT COUNT(*) n FROM users WHERE role='admin' AND COALESCE(status,'active')='active'").get().n;
    if (admins <= 1) return res.status(400).json({ error: '不能停用或降级最后一个管理员' });
  }
  if (Number(u.id) === Number(req.user.id) && (role !== 'admin' || status !== 'active')) return res.status(400).json({ error: '不能停用或降级当前登录账号' });
  db.prepare('UPDATE users SET display_name=?,email=?,role=?,status=? WHERE id=?').run(name, email, role, status, u.id);
  if (req.body.password) {
    if (String(req.body.password).length < 6) return res.status(400).json({ error: '密码至少 6 位' });
    db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(bcrypt.hashSync(String(req.body.password), 10), u.id);
  }
  res.json({ ok: true });
});
app.delete('/api/users/:id', auth, adminOnly, (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(req.params.id);
  if (!u) return res.status(404).json({ error: '用户不存在' });
  if (Number(u.id) === Number(req.user.id)) return res.status(400).json({ error: '不能删除当前登录账号' });
  if (u.username === 'admin') return res.status(400).json({ error: '默认管理员账号不可删除' });
  db.prepare('DELETE FROM users WHERE id=?').run(u.id);
  res.json({ ok: true });
});

// ---- AI 客服线索同步到询盘（内部接口，供 AI 客服服务调用）----
app.post('/api/internal/cs-lead', (req, res) => {
  if (req.headers['x-cms-internal'] !== CMS_INTERNAL_SECRET) return res.status(403).json({ error: 'forbidden' });
  const b = req.body || {};
  const email = String(b.email || '').trim().toLowerCase();
  if (!email) return res.json({ ok: true, skipped: 'no email' });
  const sourceKey = 'ai-cs://' + String(b.lead_id || b.conv_id || email);
  try {
    const exist = db.prepare('SELECT id FROM inquiries WHERE source_page=?').get(sourceKey);
    if (exist) return res.json({ ok: true, exists: true, id: exist.id });
    const name = String(b.name || '').trim() || ('AI客服访客 ' + email.slice(0, email.indexOf('@') > 0 ? email.indexOf('@') : 6));
    const parts = [String(b.product || '').trim(), String(b.market || '').trim()].filter(Boolean);
    const topic = parts.length ? parts.join(' · ') : 'AI 客服咨询';
    const message = String(b.note || '').trim() || '来自官网 AI 客服会话，客户在对话中留下邮箱';
    const info = db.prepare(`INSERT INTO inquiries(name,email,company,topic,message,ip,source_page,phone,country,market,website,gos_source,gos_channel,gos_landing,gos_first_seen,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,datetime('now','localtime'),datetime('now','localtime'))`)
      .run(name, email, '', topic.slice(0, 100), message.slice(0, 5000), '', sourceKey.slice(0, 300), '',
        '', String(b.market || '').slice(0, 100), '', 'ai-cs', 'ai_chat',
        String(b.page || 'https://aeline.nbshunyikeji.com/').slice(0, 300), '');
    try { sendInquiryNotify({ name, email, phone: '', company: '', topic, message }); } catch (e) {}
    res.json({ ok: true, id: Number(info.lastInsertRowid) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 发布后把官网 FAQ / 文章自动同步到 AI 客服知识库
async function syncCsKnowledge() {
  try {
    const faqs = db.prepare('SELECT question,answer FROM faqs WHERE COALESCE(enabled,1)=1 ORDER BY sort,id').all();
    const headers = { 'Content-Type': 'application/json', 'x-cms-internal': CMS_INTERNAL_SECRET };
    await fetch(CS_INTERNAL_BASE + '/api/admin/kb/faq-sync', { method: 'POST', headers: headers, body: JSON.stringify({ items: faqs }), signal: AbortSignal.timeout(8000) });
    await fetch(CS_INTERNAL_BASE + '/api/admin/sync-articles', { method: 'POST', headers: headers, body: '{}', signal: AbortSignal.timeout(8000) });
    return true;
  } catch (e) { console.warn('syncCsKnowledge:', e.message); return false; }
}

function genSlug(title) {
  let s = String(title || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  if (!s) {
    const d = new Date(); const p = n => String(n).padStart(2, '0');
    s = 'article-' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
  }
  let base = s, i = 2;
  while (db.prepare('SELECT id FROM articles WHERE slug=?').get(s)) { s = base + '-' + i; i++; }
  return s;
}

// ---- Generic CRUD helper ----
const TABLES = {
  articles: 'articles', pages: 'page_sections', faqs: 'faqs', media: 'media', settings: 'settings'
};
function list(table, req, res) {
  const rows = db.prepare(`SELECT * FROM ${table} ORDER BY ${table === 'settings' ? 'key' : table === 'page_sections' ? 'sort' : table === 'faqs' ? 'sort' : 'id DESC'}`).all();
  res.json({ items: rows });
}
function get(table, req, res) {
  const row = db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(req.params.id);
  res.json(row || {});
}
function create(table, req, res) {
  const body = { ...req.body };
  if (table === 'articles') {
    if (!body.slug || !String(body.slug).trim()) body.slug = genSlug(body.title);
    else body.slug = String(body.slug).trim();
    const auto = optimize(body.title || '', body.body || '', body.excerpt || '');
    if (!body.keywords) body.keywords = auto.keywords;
    if (!body.seo_title) body.seo_title = auto.seo_title;
    if (!body.seo_description) body.seo_description = auto.seo_description;
    if (!body.geo_description) body.geo_description = auto.geo_description;
    body.auto_optimized = 1;
  }
  const cols = Object.keys(body).filter(k => k !== 'id');
  if (!cols.length) return res.status(400).json({ error: '无数据' });
  const sql = `INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`;
  let info;
  try {
    info = db.prepare(sql).run(...cols.map(k => body[k]));
  } catch (e) {
    if (String(e.message).includes('UNIQUE constraint failed')) {
      const field = String(e.message).split('articles.')[1] || String(e.message).split('.').pop();
      return res.status(409).json({ error: `${field || '该字段'} 已存在，请更换（如 slug 需唯一）` });
    }
    throw e;
  }
  res.json({ id: info.lastInsertRowid, auto: table === 'articles' ? (body.auto_optimized ? '已自动优化 SEO/GEO' : '') : '' });
}
function update(table, req, res) {
  const body = { ...req.body };
  if (table === 'articles') {
    if ('slug' in body && !String(body.slug || '').trim()) delete body.slug;
    // 显式要求重新优化，或 SEO 字段空时自动填
    const auto = optimize(body.title || '', body.body || '', body.excerpt || '');
    if (body.auto_optimize || !body.keywords) body.keywords = auto.keywords;
    if (body.auto_optimize || !body.seo_title) body.seo_title = auto.seo_title;
    if (body.auto_optimize || !body.seo_description) body.seo_description = auto.seo_description;
    if (body.auto_optimize || !body.geo_description) body.geo_description = auto.geo_description;
    body.auto_optimized = 1;
    delete body.auto_optimize;
  }
  const cols = Object.keys(body).filter(k => k !== 'id');
  if (!cols.length) return res.json({ ok: true });
  const sql = `UPDATE ${table} SET ${cols.map(k => k + '=?').join(',')} WHERE id=?`;
  try {
    db.prepare(sql).run(...cols.map(k => body[k]), req.params.id);
  } catch (e) {
    if (String(e.message).includes('UNIQUE constraint failed')) {
      return res.status(409).json({ error: '该值已被其他记录占用（如 slug 需唯一），请更换' });
    }
    throw e;
  }
  res.json({ ok: true });
}
function remove(table, req, res) {
  db.prepare(`DELETE FROM ${table} WHERE id=?`).run(req.params.id);
  res.json({ ok: true });
}

// ---- 邮件发送 ----
function getSettingsObj() {
  return Object.fromEntries(db.prepare('SELECT key,value FROM settings').all().map(r => [r.key, r.value]));
}
function createMailer() {
  const s = getSettingsObj();
  if (!s.smtp_host || !s.smtp_user) throw new Error('请先配置 SMTP 服务器和账号');
  const port = parseInt(s.smtp_port || '587', 10);
  return nodemailer.createTransport({
    host: s.smtp_host, port,
    secure: port === 465,
    auth: { user: s.smtp_user, pass: s.smtp_password || '' },
    tls: { rejectUnauthorized: false },
    connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 15000,
  });
}
async function sendMail(to, subject, html, text) {
  const s = getSettingsObj();
  const mailer = createMailer();
  const from = `"${s.site_name || '界外出海 CMS'}" <${s.smtp_user}>`;
  return mailer.sendMail({ from, to, subject, html, text: text || '' });
}

async function sendInquiryNotify(o) {
  const st = getSettingsObj();
  if (st.notify_email && st.smtp_host && st.smtp_user) {
    try {
      await sendMail(st.notify_email, `【界外出海】新询盘：${o.name}`,
        `<div style="font-family:sans-serif;padding:24px"><h2>收到一条新询盘</h2><p><b>姓名：</b>${escHtml(o.name)}</p><p><b>邮箱：</b>${escHtml(o.email)}</p><p><b>公司：</b>${escHtml(o.company || '-')}</p><p><b>意向：</b>${escHtml(o.topic || '-')}</p><p><b>需求：</b>${escHtml(o.message)}</p><p><b>时间：</b>${new Date().toLocaleString('zh-CN')}</p></div>`);
    } catch (e) { console.warn('inquiry mail:', e.message); }
  }
  if (st.auto_reply_enabled === '1' && st.smtp_host && st.smtp_user && o.email) {
    try {
      const siteName = st.site_name || '界外出海';
      const subj = String(st.auto_reply_subject || '感谢您的咨询').replace(/\{\{site_name\}\}/g, siteName);
      const bodyTxt = String(st.auto_reply_body || '').replace(/\{\{name\}\}/g, o.name || '').replace(/\{\{site_name\}\}/g, siteName).replace(/\{\{message\}\}/g, String(o.message || ''));
      await sendMail(o.email, subj, `<div style="font-family:sans-serif;padding:24px;line-height:1.8">${escHtml(bodyTxt).replace(/\n/g, '<br>')}</div>`, bodyTxt);
    } catch (e) { console.warn('auto reply:', e.message); }
  }
}

// 发送测试邮件
app.post('/api/email/test', auth, async (req, res) => {
  const s = getSettingsObj();
  const to = req.body.to || s.notify_email || s.smtp_user;
  if (!to) return res.status(400).json({ error: '请填写收件邮箱或先配置通知邮箱' });
  try {
    const info = await sendMail(to, '【界出海 CMS】邮件配置测试',
      `<div style="font-family:sans-serif;padding:24px"><h2>✅ 邮件配置成功</h2><p>这是从内容管理后台发出的测试邮件。</p><p>收到这封邮件，说明 SMTP 配置正确，文章发布通知可以正常发送。</p><hr><p style="color:#888;font-size:12px">界外出海 CMS · ${new Date().toISOString()}</p></div>`);
    res.json({ ok: true, message: '测试邮件已发送', to, messageId: info.messageId });
  } catch (e) {
    res.status(500).json({ error: '发送失败：' + (e.message || String(e)) });
  }
});

// 保存邮件配置（SMTP 相关字段）
app.put('/api/email/settings', auth, (req, res) => {
  const allowed = ['smtp_host','smtp_port','smtp_user','smtp_password','notify_email','mail_on_publish','auto_reply_enabled','auto_reply_subject','auto_reply_body'];
  const stmt = db.prepare(`INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=datetime('now')`);
  const tx = db.transaction(() => { for (const k of allowed) if (k in req.body) stmt.run(k, String(req.body[k])); });
  tx();
  res.json({ ok: true });
});

// Settings special (key/value)
app.get('/api/settings', auth, (req, res) => {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const obj = Object.fromEntries(rows.map(r => [r.key, r.value]));
  if (!isOps(req.user)) { for (const k of OPS_SENSITIVE_KEYS) delete obj[k]; }
  res.json(obj);
});
app.put('/api/settings', auth, (req, res) => {
  const body = req.body || {};
  if (!isOps(req.user)) {
    const blocked = Object.keys(body).filter(k => OPS_SENSITIVE_KEYS.has(k));
    if (blocked.length) return res.status(403).json({ error: '仅内部运营入口可修改：' + blocked.join('、') });
  }
  const stmt = db.prepare(`INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=datetime('now')`);
  const tx = db.transaction(() => { for (const [k, v] of Object.entries(body)) stmt.run(k, String(v)); });
  tx();
  res.json({ ok: true });
});

// ---- 媒体库：删除时同时清理磁盘文件 ----
app.delete('/api/media/:id', auth, (req, res) => {
  const row = db.prepare('SELECT * FROM media WHERE id=?').get(req.params.id);
  if (!row) return res.status(404).json({ error: '文件不存在' });
  try { if (row.path && fs.existsSync(row.path)) fs.unlinkSync(row.path); } catch (e) {}
  try {
    const fn = String(row.filename || '');
    if (fn) {
      const p2 = path.join('/var/www/aeline.nbshunyikeji.com/cms-uploads', fn);
      if (fs.existsSync(p2)) fs.unlinkSync(p2);
    }
  } catch (e) {}
  db.prepare('DELETE FROM media WHERE id=?').run(row.id);
  res.json({ ok: true });
});

// ---- 产品库 ----
function genProductSlug(name, excludeId) {
  let sl = String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50);
  if (sl.length < 2) sl = 'product-' + Date.now().toString(36);
  let base = sl, i = 2;
  while (true) {
    const hit = db.prepare('SELECT id FROM products WHERE slug=?').get(sl);
    if (!hit || (excludeId && Number(hit.id) === Number(excludeId))) break;
    sl = base + '-' + i; i++;
  }
  return sl;
}
function prodParagraphs(txt) {
  return String(txt || '').split(/\n+/).map(x => x.trim()).filter(Boolean).map(x => '<p>' + escHtml(x) + '</p>').join('');
}
function prodList(txt) {
  return String(txt || '').split(/\n+/).map(x => x.trim()).filter(Boolean);
}
function readSiteShell() {
  const tpl = path.join(SITE_ROOT, 'jw-pages/contact-us.html');
  const h = fs.readFileSync(tpl, 'utf8');
  const hi = h.indexOf('</header>');
  const fi = h.indexOf('<footer');
  return { head: h.slice(0, hi + 9), tail: fi > 0 ? h.slice(fi) : '</div></body></html>' };
}
function productShell(head, title, desc, canonical, image, jsonLd) {
  let h = head;
  h = h.replace(/<title>[\s\S]*?<\/title>/i, '<title>' + escHtml(title) + '</title>');
  h = h.replace(/<meta[^>]*name="description"[^>]*>\s*/gi, '');
  h = h.replace(/<meta[^>]*property="og:[^"]+"[^>]*>\s*/gi, '');
  h = h.replace(/<link[^>]*rel="canonical"[^>]*>\s*/gi, '');
  const st = getSettingsObj();
  const noindex = String(st.staging_mode === undefined ? '1' : st.staging_mode) === '1';
  const metas = '<meta name="description" content="' + escHtml(desc) + '"/>\n' +
    '<meta property="og:title" content="' + escHtml(title) + '"/>\n' +
    '<meta property="og:description" content="' + escHtml(desc) + '"/>\n' +
    '<meta property="og:url" content="' + canonical + '"/>\n' +
    (image ? '<meta property="og:image" content="' + escHtml(image) + '"/>\n' : '') +
    '<link rel="canonical" href="' + canonical + '"/>\n' +
    (noindex ? '<meta name="robots" content="noindex,nofollow"/>\n' : '') +
    '<script type="application/ld+json">' + JSON.stringify(jsonLd) + '</script>\n' +
    '<script src="/js/track.js?v=20261216c" defer></script>\n';
  h = h.replace('</head>', metas + '</head>');
  return h;
}
const PRODUCT_CSS = `<style>
.prod-wrap{max-width:1120px;margin:0 auto;padding:120px 24px 90px;color:#0d0c11;font-family:inherit}
.prod-crumb{font-size:14px;color:#6b7280;margin-bottom:26px}.prod-crumb a{color:#0a5cfc;text-decoration:none}
.prod-hero{display:grid;grid-template-columns:1.1fr .9fr;gap:40px;align-items:center;margin-bottom:48px}
.prod-cat{display:inline-block;background:#eef3ff;color:#0a5cfc;border-radius:99px;padding:4px 14px;font-size:13px;font-weight:600;margin-bottom:14px}
.prod-hero h1{font-size:40px;line-height:1.2;margin:0 0 16px;letter-spacing:-.02em}
.prod-sum{font-size:17px;line-height:1.8;color:#4b5563;margin:0 0 26px}
.prod-cta{display:flex;gap:12px;flex-wrap:wrap}
.prod-btn{display:inline-block;background:#0a5cfc;color:#fff!important;padding:13px 26px;border-radius:999px;font-weight:700;text-decoration:none;font-size:15px}
.prod-btn.ghost{background:#fff;color:#0d0c11!important;border:1px solid #d9dbe3}
.prod-img img{width:100%;border-radius:20px;display:block;object-fit:cover}
.prod-sec{margin:36px 0}.prod-sec h2{font-size:24px;margin:0 0 16px}
.prod-desc p{font-size:16px;line-height:1.9;color:#374151;margin:0 0 12px}
.prod-feats{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:14px;list-style:none;padding:0;margin:0}
.prod-feats li{background:#f7f8fc;border:1px solid #eef0f6;border-radius:14px;padding:16px 18px;font-size:15px;line-height:1.7}
.prod-spec{width:100%;border-collapse:collapse;font-size:15px}
.prod-spec td{padding:12px 14px;border-bottom:1px solid #eef0f6}
.prod-spec td:first-child{color:#6b7280;width:32%}
.prod-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:24px;margin-top:34px}
.prod-card{display:flex;flex-direction:column;border:1px solid #eef0f6;border-radius:18px;overflow:hidden;background:#fff;text-decoration:none;color:inherit;transition:.2s}
.prod-card:hover{box-shadow:0 14px 40px rgba(10,92,252,.12);transform:translateY(-3px)}
.prod-card img{width:100%;height:200px;object-fit:cover;display:block;background:#f3f4f8}
.prod-card .pc-body{padding:18px 20px 22px;display:flex;flex-direction:column;gap:8px;flex:1}
.prod-card h3{margin:0;font-size:19px}
.prod-card p{margin:0;font-size:14px;line-height:1.7;color:#6b7280}
.prod-empty{padding:60px 0;text-align:center;color:#6b7280}
@media(max-width:820px){.prod-hero{grid-template-columns:1fr}.prod-hero h1{font-size:30px}.prod-wrap{padding-top:96px}}
</style>`;
function generateProductPages() {
  try {
    const rows = db.prepare("SELECT * FROM products ORDER BY sort ASC, id DESC").all();
    const pub = rows.filter(r => r.status !== 'draft');
    const shell = readSiteShell();
    const SITE = 'https://aeline.nbshunyikeji.com';
    // 详情页
    for (const r of pub) {
      const canonical = SITE + '/jw-pages/product-' + r.slug + '.html';
      const img = r.image ? (/^https?:\/\//.test(r.image) ? r.image : SITE + (r.image.startsWith('/') ? '' : '/') + r.image) : '';
      const feats = prodList(r.features);
      const specLines = prodList(r.specs).map(l => { const i = l.indexOf('|'); return i > 0 ? [l.slice(0, i).trim(), l.slice(i + 1).trim()] : [l, '']; });
      const ld = { '@context': 'https://schema.org', '@type': 'Product', name: r.name, description: r.summary || '', image: img ? [img] : undefined, brand: { '@type': 'Brand', name: getSettingsObj().site_name || '界外出海' }, category: r.category || undefined };
      let content = PRODUCT_CSS + '<div class="prod-wrap"><div class="prod-crumb"><a href="../index.html">首页</a> / <a href="products.html">产品中心</a> / ' + escHtml(r.name) + '</div>';
      content += '<div class="prod-hero"><div><div class="prod-cat">' + escHtml(r.category || '产品') + '</div><h1>' + escHtml(r.name) + '</h1>';
      if (r.summary) content += '<p class="prod-sum">' + escHtml(r.summary) + '</p>';
      content += '<div class="prod-cta"><a class="prod-btn" href="contact-us.html?product=' + encodeURIComponent(r.name) + '">立即询价</a><a class="prod-btn ghost" href="products.html">查看全部产品</a></div></div>';
      if (img) content += '<div class="prod-img"><img src="' + escHtml(img) + '" alt="' + escHtml(r.name) + '"/></div>';
      content += '</div>';
      if (r.description) content += '<section class="prod-sec"><h2>产品详情</h2><div class="prod-desc">' + prodParagraphs(r.description) + '</div></section>';
      if (feats.length) content += '<section class="prod-sec"><h2>核心特点</h2><ul class="prod-feats">' + feats.map(f => '<li>' + escHtml(f) + '</li>').join('') + '</ul></section>';
      if (specLines.length) content += '<section class="prod-sec"><h2>规格参数</h2><table class="prod-spec">' + specLines.map(([k, v]) => '<tr><td>' + escHtml(k) + '</td><td>' + escHtml(v) + '</td></tr>').join('') + '</table></section>';
      if (r.pdf) content += '<section class="prod-sec"><a class="prod-btn ghost" href="' + escHtml(r.pdf) + '" target="_blank" rel="noopener">下载产品资料 PDF</a></section>';
      content += '<section class="prod-sec"><h2>需要报价或样品？</h2><p class="prod-sum">告诉我们您的需求与目标市场，我们会在 1-2 个工作日内回复。</p><div class="prod-cta"><a class="prod-btn" href="contact-us.html?product=' + encodeURIComponent(r.name) + '">提交询价</a></div></section></div>';
      const html = productShell(shell.head, (r.seo_title || r.name), (r.seo_description || r.summary || ''), canonical, img, ld) + content + shell.tail;
      fs.writeFileSync(path.join(SITE_ROOT, 'jw-pages', 'product-' + r.slug + '.html'), html, 'utf8');
    }
    // 列表页
    const canonical = SITE + '/jw-pages/products.html';
    let listHtml = PRODUCT_CSS + '<div class="prod-wrap"><div class="prod-crumb"><a href="../index.html">首页</a> / 产品中心</div><h1 style="font-size:40px;margin:0 0 12px">产品中心</h1><p class="prod-sum">我们提供的一体化出海服务与解决方案，点击查看详情并获取报价。</p>';
    listHtml += pub.length ? '<div class="prod-grid">' + pub.map(r => {
      const img = r.image ? (/^https?:\/\//.test(r.image) ? r.image : SITE + (r.image.startsWith('/') ? '' : '/') + r.image) : '';
      return '<a class="prod-card" href="product-' + encodeURIComponent(r.slug) + '.html">' + (img ? '<img src="' + escHtml(img) + '" alt="' + escHtml(r.name) + '" loading="lazy"/>' : '<div style="height:200px;background:linear-gradient(135deg,#eef3ff,#f7f8fc)"></div>') + '<div class="pc-body"><h3>' + escHtml(r.name) + '</h3><p>' + escHtml((r.summary || '').slice(0, 90)) + '</p><span class="prod-cat" style="align-self:flex-start">' + escHtml(r.category || '产品') + '</span></div></a>';
    }).join('') + '</div>' : '<div class="prod-empty">暂未发布产品，敬请期待。</div>';
    listHtml += '</div>';
    const ldList = { '@context': 'https://schema.org', '@type': 'CollectionPage', name: '产品中心', url: canonical };
    fs.writeFileSync(path.join(SITE_ROOT, 'jw-pages', 'products.html'), productShell(shell.head, '产品中心｜' + (getSettingsObj().site_name || '界外出海'), '查看全部产品与服务，支持在线询价。', canonical, '', ldList) + listHtml + shell.tail, 'utf8');
    return true;
  } catch (e) { console.error('generateProductPages:', e.message); return false; }
}
app.get('/api/products', auth, (req, res) => {
  res.json({ items: db.prepare('SELECT * FROM products ORDER BY sort ASC, id DESC').all() });
});
app.get('/api/products/:id', auth, (req, res) => {
  res.json(db.prepare('SELECT * FROM products WHERE id=?').get(req.params.id) || {});
});
app.post('/api/products', auth, (req, res) => {
  const b = req.body || {};
  if (!String(b.name || '').trim()) return res.status(400).json({ error: '请填写产品名称' });
  const slug = String(b.slug || '').trim() || genProductSlug(b.name);
  const info = db.prepare(`INSERT INTO products(name,slug,category,summary,description,image,pdf,features,specs,sort,status,seo_title,seo_description,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,datetime('now','localtime'))`)
    .run(String(b.name).trim(), slug, String(b.category || ''), String(b.summary || ''), String(b.description || ''), String(b.image || ''), String(b.pdf || ''), String(b.features || ''), String(b.specs || ''), parseInt(b.sort, 10) || 0, b.status === 'draft' ? 'draft' : 'published', String(b.seo_title || ''), String(b.seo_description || ''));
  generateProductPages();
  res.json({ ok: true, id: Number(info.lastInsertRowid), slug });
});
app.put('/api/products/:id', auth, (req, res) => {
  const cur = db.prepare('SELECT * FROM products WHERE id=?').get(req.params.id);
  if (!cur) return res.status(404).json({ error: '产品不存在' });
  const b = req.body || {};
  const name = b.name !== undefined ? String(b.name).trim() : cur.name;
  if (!name) return res.status(400).json({ error: '请填写产品名称' });
  let slug = b.slug !== undefined ? String(b.slug).trim() : cur.slug;
  if (!slug) slug = genProductSlug(name, cur.id);
  db.prepare(`UPDATE products SET name=?,slug=?,category=?,summary=?,description=?,image=?,pdf=?,features=?,specs=?,sort=?,status=?,seo_title=?,seo_description=?,updated_at=datetime('now','localtime') WHERE id=?`)
    .run(name, slug, String(b.category !== undefined ? b.category : cur.category || ''), String(b.summary !== undefined ? b.summary : cur.summary || ''), String(b.description !== undefined ? b.description : cur.description || ''), String(b.image !== undefined ? b.image : cur.image || ''), String(b.pdf !== undefined ? b.pdf : cur.pdf || ''), String(b.features !== undefined ? b.features : cur.features || ''), String(b.specs !== undefined ? b.specs : cur.specs || ''), b.sort !== undefined ? (parseInt(b.sort, 10) || 0) : (cur.sort || 0), b.status !== undefined ? (b.status === 'draft' ? 'draft' : 'published') : (cur.status || 'published'), String(b.seo_title !== undefined ? b.seo_title : cur.seo_title || ''), String(b.seo_description !== undefined ? b.seo_description : cur.seo_description || ''), cur.id);
  if (cur.slug && cur.slug !== slug) { try { const oldF = path.join(SITE_ROOT, 'jw-pages', 'product-' + cur.slug + '.html'); if (fs.existsSync(oldF)) fs.unlinkSync(oldF); } catch (e) {} }
  generateProductPages();
  res.json({ ok: true, slug });
});
app.delete('/api/products/:id', auth, (req, res) => {
  const cur = db.prepare('SELECT * FROM products WHERE id=?').get(req.params.id);
  if (cur) {
    db.prepare('DELETE FROM products WHERE id=?').run(cur.id);
    try { const f = path.join(SITE_ROOT, 'jw-pages', 'product-' + cur.slug + '.html'); if (fs.existsSync(f)) fs.unlinkSync(f); } catch (e) {}
    generateProductPages();
  }
  res.json({ ok: true });
});

// CRUD endpoints
for (const [name, table] of Object.entries(TABLES)) {
  if (name === 'settings') continue;
  app.get('/api/' + name, auth, (req, res) => list(table, req, res));
  app.get('/api/' + name + '/:id', auth, (req, res) => get(table, req, res));
  app.post('/api/' + name, auth, (req, res) => create(table, req, res));
  app.put('/api/' + name + '/:id', auth, (req, res) => update(table, req, res));
  app.delete('/api/' + name + '/:id', auth, (req, res) => remove(table, req, res));
}

// Media upload
const upload = multer({ dest: '/opt/generic-cms/data/uploads/', limits: { fileSize: 20 * 1024 * 1024 } });
const SITE_UPLOADS = '/var/www/aeline.nbshunyikeji.com/cms-uploads';
fs.mkdirSync(SITE_UPLOADS, { recursive: true });
app.post('/api/upload', auth, upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: '没有文件' });
  const ext = path.extname(req.file.originalname).toLowerCase();
  const filename = Date.now() + ext;
  const dest = path.join('/opt/generic-cms/data/uploads', filename);
  fs.renameSync(req.file.path, dest);
  // 同步到官网目录，让文章/页面引用能显示
  const siteDest = path.join(SITE_UPLOADS, filename);
  try {
    fs.copyFileSync(dest, siteDest);
    fs.chmodSync(siteDest, 0o644);  // 确保 nginx(www-data) 可读
  } catch (e) { console.error('copy to site failed:', e.message); }
  const url = 'https://aeline.nbshunyikeji.com/cms-uploads/' + filename;
  db.prepare("INSERT INTO media(filename,original_name,path,url,mime_type,size,group_name,created_at) VALUES(?,?,?,?,?,?,?,datetime('now','localtime'))")
    .run(filename, req.file.originalname, dest, url, req.file.mimetype, req.file.size, req.body.group || 'general');
  res.json({ url, id: db.prepare('SELECT last_insert_rowid() as id').get().id });
});
app.use('/uploads', express.static('/opt/generic-cms/data/uploads'));

// 一键发布：立即触发静态站生成
let _publishBusy = false;
app.post('/api/publish', auth, async (req, res) => {
  if (_publishBusy) return res.status(409).json({ error: '正在发布中，请稍候几秒再试（不会重复写入）' });
  _publishBusy = true;
  const { exec } = require('child_process');
  // 用 shell 执行，避免 execFileSync 在 systemd 环境下的 ENOENT
  const runBuild = () => new Promise((resolve, reject) => {
    exec('/usr/bin/python3 /opt/generic-cms/build.py',
      { cwd: '/opt/generic-cms', timeout: 180000, maxBuffer: 10 * 1024 * 1024 },
      (err, stdout, stderr) => err ? reject(err) : resolve(stdout));
  });
  try {
    const out = await runBuild();
    await syncCsKnowledge();
    // 发布成功且开启通知时，发邮件通知
    let mailNote = '';
    const s = getSettingsObj();
    if (s.mail_on_publish === '1' && s.notify_email && req.body && req.body.title) {
      const title = req.body.title;
      try {
        await sendMail(s.notify_email, `【界外出海】文章已发布：${title}`,
          `<div style="font-family:sans-serif;padding:24px"><h2>文章已发布上线</h2><p><b>${title}</b></p><p>已自动生成静态页、更新 sitemap/llms.txt 并推送到官网。</p><p><a href="https://aeline.nbshunyikeji.com/blog.html">查看官网</a></p></div>`);
        mailNote = ' · 通知邮件已发送';
      } catch (e) { mailNote = ' · 通知邮件发送失败：' + e.message; }
    }
    res.json({ ok: true, message: (out || '').trim().slice(0, 120) + mailNote || '已生成静态页并推送到官网' });
  } catch (e) {
    console.error('publish failed:', e.message, e.stderr || '');
    res.status(500).json({ error: '发布失败：' + String(e.message || e).slice(0, 120) });
  } finally {
    _publishBusy = false;
  }
});

// 一键重新优化文章 SEO/GEO
app.post('/api/articles/:id/optimize', auth, (req, res) => {
  const a = db.prepare('SELECT * FROM articles WHERE id=?').get(req.params.id);
  if (!a) return res.status(404).json({ error: '文章不存在' });
  const auto = optimize(a.title, a.body, a.excerpt);
  db.prepare('UPDATE articles SET keywords=?, seo_title=?, seo_description=?, geo_description=?, auto_optimized=1 WHERE id=?')
    .run(auto.keywords, auto.seo_title, auto.seo_description, auto.geo_description, a.id);
  res.json(auto);
});


// ---- 询盘：公开提交接口（无需登录）----
const inquiryFails = new Map();  // 简单频率限制：同 IP 1 分钟最多 5 次
app.post('/api/inquiry', async (req, res) => {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const rec = inquiryFails.get(ip);
  if (rec && rec.until > now) return res.status(429).json({ error: '提交太频繁，请稍后再试' });
  let b = req.body || {};
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = {}; } }
  // honeypot：前端隐藏字段 hp，机器人会填；真人看不见
  // 注意：website 是表单可见的「官网（可选）」字段，必须正常入库，不能当蜜罐丢弃
  if (b.hp) return res.json({ ok: true });  // 静默丢弃，不告诉机器人
  // 时间戳防重放：只拦截超过 10 分钟的旧请求（不用「太新」判断，避免客户端/服务端时钟差误杀）
  if (b._t && (now - Number(b._t) > 10 * 60 * 1000)) return res.json({ ok: true });
  const name = String(b.name || '').trim();
  const email = String(b.email || '').trim();
  const phone = String(b.phone || '').trim();
  const message = String(b.message || '').trim();
  if (!name || !message || (!email && !phone)) return res.status(400).json({ error: '请填写称呼、需求，以及邮箱或手机/微信' });
  const emailOk = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email);
  if (email && !emailOk && !phone) return res.status(400).json({ error: '邮箱格式不对' });
  const finalEmail = emailOk ? email : '';
  if (name.length > 100 || message.length > 5000) return res.status(400).json({ error: '内容过长' });

  db.prepare(`INSERT INTO inquiries(name,email,company,topic,message,ip,source_page,phone,country,market,website,gos_source,gos_channel,gos_landing,gos_first_seen,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,datetime('now','localtime'),datetime('now','localtime'))`)
    .run(name, finalEmail, String(b.company || '').slice(0,200), String(b.topic || '').slice(0,100),
         message, ip, String(b.source_page || '').slice(0,300),
         String(b.phone || '').slice(0,60), String(b.country || '').slice(0,100),
         String(b.market || '').slice(0,100), String(b.website || '').slice(0,300),
         String(b.gos_source || '').slice(0,200), String(b.gos_channel || '').slice(0,50),
         String(b.gos_landing || '').slice(0,300), String(b.gos_first_seen || '').slice(0,50));

  const cur = inquiryFails.get(ip) || { count: 0, until: 0 };
  cur.count += 1;
  if (cur.count >= 30) { cur.until = now + 60 * 1000; cur.count = 0; }
  inquiryFails.set(ip, cur);

  // 通知：邮件 + 客户自动回复（失败不影响提交）
  let mailNote = '';
  sendInquiryNotify({ name, email: finalEmail, phone: phone, company: String(b.company || ''), topic: String(b.topic || ''), message }).catch(function () {});
  res.json({ ok: true, message: '已收到您的询盘' });
});
function escHtml(s){ return String(s||'').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }

// 后台：询盘列表（需登录）
app.get('/api/inquiries', auth, (req, res) => {
  const rows = db.prepare('SELECT * FROM inquiries ORDER BY id DESC').all();
  const noteCounts = {};
  try { db.prepare('SELECT inquiry_id, COUNT(*) n FROM inquiry_notes GROUP BY inquiry_id').all().forEach(r => { noteCounts[r.inquiry_id] = r.n; }); } catch (e) {}
  res.json({ items: rows.map(r => Object.assign({}, r, { notes_count: noteCounts[r.id] || 0 })) });
});
// 导出 CSV
app.get('/api/inquiries/export', auth, (req, res) => {
  const rows = db.prepare('SELECT * FROM inquiries ORDER BY id DESC').all();
  const esc = v => '"' + String(v == null ? '' : v).replace(/"/g, '""').replace(/\r?\n/g, ' ') + '"';
  const head = ['ID', '姓名', '邮箱', '电话', '公司', '国家', '市场', '意向', '需求', '来源渠道', '来源页面', '状态', '负责人', '下次跟进', '提交时间'];
  const lines = [head.map(esc).join(',')];
  for (const r of rows) {
    lines.push([r.id, r.name, r.email, r.phone, r.company, r.country, r.market, r.topic, r.message,
      r.gos_channel === 'ai_chat' ? '智能客服' : (r.gos_channel || ''), r.source_page, r.status, r.assigned_to || '', r.next_follow_at || '', r.created_at].map(esc).join(','));
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="inquiries-' + new Date().toISOString().slice(0, 10) + '.csv"');
  res.send('\ufeff' + lines.join('\r\n'));
});
// 询盘详情（含跟进记录 + 关联智能客服对话）
app.get('/api/inquiries/:id', auth, (req, res) => {
  const row = db.prepare('SELECT * FROM inquiries WHERE id=?').get(req.params.id);
  if (!row) return res.status(404).json({ error: '询盘不存在' });
  const notes = db.prepare('SELECT * FROM inquiry_notes WHERE inquiry_id=? ORDER BY id DESC').all(row.id);
  let conv = null;
  try {
    if (String(row.source_page || '').startsWith('ai-cs://')) {
      const leadId = String(row.source_page).slice(7);
      const csdb = new Database('/opt/generic-cs/data/cs.db', { readonly: true });
      const lead = csdb.prepare('SELECT * FROM leads WHERE id=?').get(leadId);
      let convId = '';
      if (lead && String(lead.source || '').startsWith('conv:')) convId = String(lead.source).slice(5);
      if (convId) {
        const msgs = csdb.prepare("SELECT role,content,created_at FROM messages WHERE conv_id=? ORDER BY id ASC LIMIT 120").all(convId);
        conv = { id: convId, messages: msgs };
      }
      csdb.close();
    }
  } catch (e) {}
  res.json({ inquiry: row, notes, conv });
});
app.put('/api/inquiries/:id', auth, (req, res) => {
  const cur = db.prepare('SELECT * FROM inquiries WHERE id=?').get(req.params.id);
  if (!cur) return res.status(404).json({ error: '询盘不存在' });
  const b = req.body || {};
  const status = b.status !== undefined ? String(b.status) : (cur.status || 'new');
  if (!['new','read','replied','spam'].includes(status)) return res.status(400).json({ error: '状态无效' });
  const assigned = b.assigned_to !== undefined ? String(b.assigned_to || '').slice(0, 60) : (cur.assigned_to || '');
  const nextFollow = b.next_follow_at !== undefined ? String(b.next_follow_at || '').slice(0, 40) : (cur.next_follow_at || '');
  db.prepare("UPDATE inquiries SET status=?, assigned_to=?, next_follow_at=?, updated_at=datetime('now','localtime') WHERE id=?")
    .run(status, assigned, nextFollow, req.params.id);
  res.json({ ok: true });
});
app.get('/api/inquiries/:id/notes', auth, (req, res) => {
  res.json({ items: db.prepare('SELECT * FROM inquiry_notes WHERE inquiry_id=? ORDER BY id DESC').all(req.params.id) });
});
app.post('/api/inquiries/:id/notes', auth, (req, res) => {
  const row = db.prepare('SELECT id FROM inquiries WHERE id=?').get(req.params.id);
  if (!row) return res.status(404).json({ error: '询盘不存在' });
  const content = String((req.body && req.body.content) || '').trim().slice(0, 2000);
  if (!content) return res.status(400).json({ error: '请填写跟进内容' });
  const author = (req.user && (req.user.display_name || req.user.username)) || '管理员';
  db.prepare("INSERT INTO inquiry_notes(inquiry_id,content,author,created_at) VALUES(?,?,?,datetime('now','localtime'))").run(row.id, content, author);
  db.prepare("UPDATE inquiries SET updated_at=datetime('now','localtime') WHERE id=?").run(row.id);
  res.json({ ok: true });
});
app.delete('/api/inquiries/:id', auth, (req, res) => {
  db.prepare('DELETE FROM inquiry_notes WHERE inquiry_id=?').run(req.params.id);
  db.prepare('DELETE FROM inquiries WHERE id=?').run(req.params.id);
  res.json({ ok: true });
});

// Dashboard stats
app.get('/api/stats', auth, (req, res) => {
  let inquiries7d = 0;
  try { inquiries7d = db.prepare("SELECT COUNT(*) n FROM inquiries WHERE created_at >= datetime('now','localtime','-7 days')").get().n; } catch (e) { inquiries7d = 0; }
  let todayPv = 0, todayUv = 0, followDue = 0, products = 0, scheduled = 0;
  try { todayPv = db.prepare("SELECT COUNT(*) n FROM page_views WHERE date(created_at)=date('now','localtime')").get().n; todayUv = db.prepare("SELECT COUNT(DISTINCT visitor) n FROM page_views WHERE date(created_at)=date('now','localtime')").get().n; } catch (e) {}
  try { followDue = db.prepare("SELECT COUNT(*) n FROM inquiries WHERE next_follow_at<>'' AND next_follow_at <= datetime('now','localtime') AND status<>'spam'").get().n; } catch (e) {}
  try { products = db.prepare('SELECT COUNT(*) n FROM products').get().n; } catch (e) {}
  try { scheduled = db.prepare("SELECT COUNT(*) n FROM articles WHERE status='scheduled'").get().n; } catch (e) {}
  res.json({
    articles: db.prepare('SELECT COUNT(*) n FROM articles').get().n,
    published: db.prepare("SELECT COUNT(*) n FROM articles WHERE status='published'").get().n,
    pages: (() => { try { return db.prepare('SELECT COUNT(DISTINCT page_file) n FROM page_copy').get().n; } catch (e) { return db.prepare('SELECT COUNT(*) n FROM page_sections').get().n; } })(),
    faqs: db.prepare('SELECT COUNT(*) n FROM faqs').get().n,
    media: db.prepare('SELECT COUNT(*) n FROM media').get().n,
    products: products,
    scheduled: scheduled,
    inquiries: db.prepare('SELECT COUNT(*) n FROM inquiries').get().n,
    newInquiries: db.prepare("SELECT COUNT(*) n FROM inquiries WHERE status='new'").get().n,
    drafts: db.prepare("SELECT COUNT(*) n FROM articles WHERE status='draft'").get().n,
    inquiries7d: inquiries7d,
    todayPv: todayPv, todayUv: todayUv, followDue: followDue,
  });
});

// 批量导入 FAQ（每行：问题 | 答案 | 分类）
app.post('/api/faqs/reorder', auth, (req, res) => {
  const ids = Array.isArray(req.body && req.body.ids) ? req.body.ids.map(Number).filter(n => n > 0) : [];
  if (!ids.length) return res.status(400).json({ error: '缺少排序列表' });
  const stmt = db.prepare('UPDATE faqs SET sort=? WHERE id=?');
  const tx = db.transaction(() => { ids.forEach((id, i) => stmt.run(i + 1, id)); });
  tx();
  res.json({ ok: true });
});
app.post('/api/faqs/bulk', auth, (req, res) => {
  const lines = String(req.body.text || '').split('\n').map(s => s.trim()).filter(Boolean);
  const stmt = db.prepare('INSERT INTO faqs (question,answer,category,sort) VALUES (?,?,?,?)');
  let added = 0;
  const tx = db.transaction(() => {
    for (const line of lines) {
      const parts = line.split('|').map(s => s.trim());
      if (!parts[0]) continue;
      stmt.run(parts[0], parts[1] || '', parts[2] || '通用', added);
      added++;
    }
  });
  try { tx(); res.json({ ok: true, added }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// 下载数据库备份
app.get('/api/backup', auth, (req, res) => {
  const file = '/opt/generic-cms/data/cms.db';
  if (!fs.existsSync(file)) return res.status(404).json({ error: '数据库文件不存在' });
  res.setHeader('Content-Disposition', 'attachment; filename="cms-backup-' + new Date().toISOString().slice(0,10) + '.db"');
  res.setHeader('Content-Type', 'application/octet-stream');
  fs.createReadStream(file).pipe(res);
});

// 仪表盘数据：最近文章/询盘/草稿 + 智能客服 + 访问统计 + 跟进提醒
app.get('/api/overview', auth, (req, res) => {
  const recentArticles = db.prepare('SELECT id,title,status,category,published_at,updated_at FROM articles ORDER BY updated_at DESC LIMIT 5').all();
  const recentInquiries = db.prepare('SELECT id,name,company,country,email,phone,topic,message,status,created_at,assigned_to,next_follow_at FROM inquiries ORDER BY id DESC LIMIT 5').all();
  const drafts = db.prepare("SELECT id,title,updated_at FROM articles WHERE status='draft' ORDER BY updated_at DESC LIMIT 5").all();
  let lastPublish = '';
  try { lastPublish = db.prepare("SELECT MAX(COALESCE(published_at,updated_at)) d FROM articles WHERE status='published'").get().d || ''; } catch (e) { lastPublish = ''; }
  let cs = null;
  try {
    const csdb = new Database('/opt/generic-cs/data/cs.db', { readonly: true });
    const convs = csdb.prepare("SELECT status, created_at, updated_at FROM conversations").all();
    const cnt = st => convs.filter(c => c.status === st).length;
    const today = csdb.prepare("SELECT COUNT(*) n FROM conversations WHERE date(created_at, '+8 hours') = date('now', '+8 hours')").get().n;
    const leadsNew = csdb.prepare("SELECT COUNT(*) n FROM leads WHERE status='new'").get().n;
    const leadsTotal = csdb.prepare('SELECT COUNT(*) n FROM leads').get().n;
    const kb = csdb.prepare('SELECT COUNT(*) n FROM kb WHERE enabled=1').get().n;
    csdb.close();
    cs = { needsHuman: cnt('needs_human'), bot: cnt('bot'), human: cnt('human_active'), closed: cnt('closed'), totalConversations: convs.length, todayConversations: today, leadsNew: leadsNew, leadsTotal: leadsTotal, kb: kb };
  } catch (e) { cs = null; }
  let analytics = null;
  try {
    const tp = db.prepare("SELECT COUNT(*) n FROM page_views WHERE date(created_at)=date('now','localtime')").get().n;
    const tu = db.prepare("SELECT COUNT(DISTINCT visitor) n FROM page_views WHERE date(created_at)=date('now','localtime')").get().n;
    const wp = db.prepare("SELECT COUNT(*) n FROM page_views WHERE created_at >= datetime('now','localtime','-6 days')").get().n;
    const wu = db.prepare("SELECT COUNT(DISTINCT visitor) n FROM page_views WHERE created_at >= datetime('now','localtime','-6 days')").get().n;
    const top = db.prepare("SELECT path, COUNT(*) pv FROM page_views WHERE created_at >= datetime('now','localtime','-6 days') GROUP BY path ORDER BY pv DESC LIMIT 3").all();
    analytics = { todayPv: tp, todayUv: tu, weekPv: wp, weekUv: wu, topPages: top };
  } catch (e) { analytics = null; }
  let followDueList = [];
  try { followDueList = db.prepare("SELECT id,name,company,topic,next_follow_at FROM inquiries WHERE next_follow_at<>'' AND next_follow_at <= datetime('now','localtime','+1 day') AND status<>'spam' ORDER BY next_follow_at ASC LIMIT 5").all(); } catch (e) {}
  res.json({ recentArticles, recentInquiries, drafts, lastPublish, cs, analytics, followDueList });
});

const PAGE_LABELS = {
  'index.html': '首页',
  'about-us_about-us.html': '关于我们',
  'services.html': '服务总览',
  'services_ai-strategy.html': '服务 · AI 战略',
  'services_business-consulting.html': '服务 · 商业咨询',
  'services_data-insights.html': '服务 · 数据洞察',
  'blog.html': '行业洞察（文章列表）',
  'contact-us_contact-us.html': '联系我们',
  'pricing.html': '价格方案',
};
function withLabel(r) { return Object.assign({}, r, { page_label: PAGE_LABELS[r.page_file] || r.page_file }); }

// ---- 页面文案（page_copy：h1 / lead 精确槽位）----
app.get('/api/page-copy', auth, (req, res) => {
  const items = db.prepare("SELECT page_file,slot,label,content,updated_at FROM page_copy ORDER BY page_file, CASE slot WHEN 'h1' THEN 0 ELSE 1 END").all().map(withLabel);
  res.json({ items });
});
app.put('/api/page-copy', auth, (req, res) => {
  const items = Array.isArray(req.body.items) ? req.body.items : [];
  const sel = db.prepare('SELECT label FROM page_copy WHERE page_file=? AND slot=?');
  const stmt = db.prepare(`INSERT INTO page_copy(page_file,slot,label,content,updated_at) VALUES(?,?,?,?,datetime('now'))
    ON CONFLICT(page_file,slot) DO UPDATE SET content=excluded.content, updated_at=datetime('now')`);
  const tx = db.transaction(() => {
    for (const it of items) {
      if (!it.page_file || !it.slot) continue;
      const old = sel.get(it.page_file, it.slot);
      stmt.run(it.page_file, it.slot, it.label || (old && old.label) || '', String(it.content == null ? '' : it.content));
    }
  });
  tx();
  res.json({ ok: true, count: items.length });
});

// ---- 页面 SEO（page_seo）----
app.get('/api/page-seo', auth, (req, res) => {
  const items = db.prepare("SELECT * FROM page_seo ORDER BY CASE WHEN page_file='index.html' THEN 0 ELSE 1 END, page_file").all().map(withLabel);
  res.json({ items });
});
app.put('/api/page-seo', auth, (req, res) => {
  const items = Array.isArray(req.body.items) ? req.body.items : [];
  const stmt = db.prepare(`INSERT INTO page_seo(page_file,title,description,og_image,noindex,updated_at) VALUES(?,?,?,?,?,datetime('now'))
    ON CONFLICT(page_file) DO UPDATE SET title=excluded.title, description=excluded.description, og_image=excluded.og_image, noindex=excluded.noindex, updated_at=datetime('now')`);
  const tx = db.transaction(() => {
    for (const it of items) {
      if (!it.page_file) continue;
      stmt.run(it.page_file, String(it.title || ''), String(it.description || ''), String(it.og_image || ''), it.noindex ? 1 : 0);
    }
  });
  tx();
  res.json({ ok: true, count: items.length });
});

// ---- SEO / GEO 文件预览 ----
const SITE_ROOT = '/var/www/aeline.nbshunyikeji.com';
app.get('/api/seo/file', opsAuth, (req, res) => {
  const allow = ['robots.txt', 'sitemap.xml', 'llms.txt', 'llms-full.txt'];
  const f = String(req.query.name || '');
  if (!allow.includes(f)) return res.status(400).json({ error: '不支持的文件' });
  const fp = path.join(SITE_ROOT, f);
  try {
    const content = fs.readFileSync(fp, 'utf8');
    res.json({ name: f, content: content.slice(0, 400000), size: fs.statSync(fp).size });
  } catch (e) { res.status(404).json({ error: '文件不存在' }); }
});

// ---- SEO 体检（真实扫描静态页）----
function statikPages() {
  const out = [path.join(SITE_ROOT, 'index.html')];
  for (const n of fs.readdirSync(path.join(SITE_ROOT, 'jw-pages'))) {
    if (!n.endsWith('.html') || n.startsWith('post_') || n.includes('.before') || n.includes('.bak')) continue;
    out.push(path.join(SITE_ROOT, 'jw-pages', n));
  }
  return out;
}
// ---- 多方式测速：Globalping 国内外真实节点 HTTP 探测 + 源站直连实测 + 三端首屏资源模型 ----
let _perfCache = { ts: 0, data: null };
const PERF_SITE = 'https://aeline.nbshunyikeji.com';
const PERF_HOST = 'aeline.nbshunyikeji.com';
const UA_DESKTOP = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36';
const UA_MOBILE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const _sleep = ms => new Promise(r => setTimeout(r, ms));
const _median = arr => { if (!arr || !arr.length) return 0; const a = [...arr].sort((x, y) => x - y); const m = a.length >> 1; return a.length % 2 ? a[m] : Math.round((a[m - 1] + a[m]) / 2); };
function _perfScore(estMs, jsKB, blockingJs) {
  let score;
  if (estMs <= 1000) score = 100;
  else if (estMs <= 2000) score = 100 - (estMs - 1000) / 1000 * 15;
  else if (estMs <= 3500) score = 85 - (estMs - 2000) / 1500 * 25;
  else if (estMs <= 5000) score = 60 - (estMs - 3500) / 1500 * 25;
  else score = Math.max(10, 35 - (estMs - 5000) / 1000 * 6);
  if (jsKB > 800) score -= 8;
  if (blockingJs > 6) score -= 5;
  return Math.max(5, Math.min(100, Math.round(score)));
}
// 用 Globalping 公共探测节点，从国内/海外真实网络发起首页 HTTPS 请求，返回逐节点 TTFB / 总耗时
async function gpProbe(ua, deviceLabel) {
  const locations = [{ country: 'CN', limit: 5 }, { country: 'HK', limit: 1 }, { country: 'SG', limit: 1 }, { country: 'JP', limit: 1 }, { country: 'DE', limit: 1 }, { country: 'US', limit: 1 }];
  try {
    const created = await fetch('https://api.globalping.io/v1/measurements', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'http', target: PERF_HOST, locations: locations, measurementOptions: { protocol: 'HTTPS', port: 443, request: { method: 'GET', path: '/', headers: { 'User-Agent': ua } } } }),
      signal: AbortSignal.timeout(20000)
    });
    const cj = await created.json();
    if (!cj.id) return { ok: false, error: (cj.error && cj.error.message) || '创建探测失败', probes: [] };
    let d = null;
    for (let i = 0; i < 24; i++) {
      await _sleep(1500);
      const r = await fetch('https://api.globalping.io/v1/measurements/' + cj.id, { signal: AbortSignal.timeout(15000) });
      d = await r.json();
      if (d && d.status === 'finished') break;
    }
    if (!d || d.status !== 'finished') return { ok: false, error: '探测超时', probes: [] };
    const probes = (d.results || []).map(x => {
      const p = x.probe || {}, res = x.result || {}, t = res.timings || {};
      const ok = res.status === 'finished' && res.statusCode >= 200 && res.statusCode < 400;
      return {
        device: deviceLabel, country: p.country || '', city: p.city || '', network: p.network || '', asn: p.asn || 0,
        ok: ok, statusCode: res.statusCode || 0,
        ttfbMs: Math.round(t.firstByte || 0), totalMs: Math.round(t.total || 0), dnsMs: Math.round(t.dns || 0), tlsMs: Math.round(t.tls || 0)
      };
    });
    return { ok: probes.some(x => x.ok), error: '', probes: probes };
  } catch (e) {
    return { ok: false, error: '探测失败：' + (e.message || e), probes: [] };
  }
}
// 源站服务器直连首页 3 次取中位数（TTFB = 收到响应头耗时）
async function originProbe() {
  const tt = [], tot = []; let status = 0, err = '';
  for (let i = 0; i < 3; i++) {
    try {
      const t0 = Date.now();
      const r = await fetch(PERF_SITE + '/?probe=' + Date.now() + '_' + i, { headers: { 'User-Agent': UA_DESKTOP, 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(15000) });
      const t1 = Date.now(); status = r.status;
      await r.text(); const t2 = Date.now();
      tt.push(t1 - t0); tot.push(t2 - t0);
    } catch (e) { err = e.message || String(e); }
  }
  return { ok: tt.length > 0, status: status, ttfbMs: _median(tt), totalMs: _median(tot), runs: tt.length, error: err };
}
// 源站并发拉取首屏全部资源（HTML + CSS/JS/图片），实测墙钟耗时
async function originFullLoad(urls) {
  const t0 = Date.now();
  await Promise.all(urls.map(u => fetch(u, { headers: { 'User-Agent': UA_DESKTOP }, signal: AbortSignal.timeout(12000) }).then(r => r.arrayBuffer()).catch(() => null)));
  return Date.now() - t0;
}
function _sumProbes(arr) {
  const ok = arr.filter(p => p.ok);
  const tt = ok.map(p => p.ttfbMs).filter(n => n > 0);
  const tot = ok.map(p => p.totalMs).filter(n => n > 0);
  return {
    total: arr.length, ok: ok.length,
    ttfbMed: _median(tt), ttfbMin: tt.length ? Math.min(...tt) : 0, ttfbMax: tt.length ? Math.max(...tt) : 0,
    totalMed: _median(tot),
    probes: arr
  };
}
async function getPerfData(force) {
  if (!force && _perfCache.data && Date.now() - _perfCache.ts < 10 * 60 * 1000) return _perfCache.data;
  let html = '', status = 0, ttfbFirstFetch = 0;
  try {
    const t0 = Date.now();
    const r = await fetch(PERF_SITE + '/?perf=' + Date.now(), { headers: { 'User-Agent': UA_DESKTOP, 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(15000) });
    status = r.status; ttfbFirstFetch = Date.now() - t0; html = await r.text();
  } catch (e) { return { error: '抓取首页失败：' + (e.message || e), items: [], avgScore: 0, measuredAt: new Date().toISOString() }; }
  const norm = raw => { try { if (!raw || /^data:/i.test(raw)) return null; const u = new URL(String(raw).trim().split(/\s+/)[0], PERF_SITE + '/'); if (u.origin !== new URL(PERF_SITE).origin) return null; u.hash = ''; return u.href; } catch (e) { return null; } };
  const adds = { desktop: new Map(), mobile: new Map() };
  const addBoth = (raw, type) => { const u = norm(raw); if (!u) return; if (!adds.desktop.has(u)) adds.desktop.set(u, { url: u, type: type }); if (!adds.mobile.has(u)) adds.mobile.set(u, { url: u, type: type }); };
  for (const m of html.matchAll(/<link\b[^>]*>/gi)) { const tag = m[0]; if (!/rel=["']?stylesheet/i.test(tag)) continue; const hm = tag.match(/href="([^"]+)"/i); if (hm) addBoth(hm[1], 'css'); }
  let blockingJs = 0;
  for (const m of html.matchAll(/<script\b[^>]*>/gi)) { const tag = m[0]; const sm = tag.match(/\bsrc="([^"]+)"/i); if (!sm) continue; if (!/\b(defer|async)\b/i.test(tag)) blockingJs++; addBoth(sm[1], 'js'); }
  // <picture>：桌面/平板取无 media 的 WebP，手机取 max-width:700 的 WebP；无 WebP 才回退 img src
  for (const pm of html.matchAll(/<picture\b[^>]*>([\s\S]*?)<\/picture>/gi)) {
    const inner = pm[1];
    const imgM = inner.match(/<img\b[^>]*>/i);
    if (imgM && /loading=["']?lazy/i.test(imgM[0])) continue;
    let fb = null, dUrl = null, mUrl = null;
    if (imgM) { const sm = imgM[0].match(/\bsrc="([^"]+)"/i); if (sm) fb = sm[1]; }
    for (const sm of inner.matchAll(/<source\b[^>]*>/gi)) {
      const tag = sm[0];
      if (!/type=["']?image\/webp/i.test(tag)) continue;
      const ss = tag.match(/srcset="([^"]+)"/i); if (!ss) continue;
      const first = ss[1].split(',')[0].trim().split(/\s+/)[0];
      const mm = tag.match(/media="([^"]+)"/i);
      if (mm && /max-width/i.test(mm[1])) { if (!mUrl) mUrl = first; } else if (!mm) { if (!dUrl) dUrl = first; }
    }
    const du = norm(dUrl || fb), mu = norm(mUrl || dUrl || fb);
    if (du && !adds.desktop.has(du)) adds.desktop.set(du, { url: du, type: 'img' });
    if (mu && !adds.mobile.has(mu)) adds.mobile.set(mu, { url: mu, type: 'img' });
  }
  const htmlNoPic = html.replace(/<picture\b[^>]*>[\s\S]*?<\/picture>/gi, ' ');
  for (const im of htmlNoPic.matchAll(/<img\b[^>]*>/gi)) {
    const tag = im[0]; if (/loading=["']?lazy/i.test(tag)) continue;
    const sm = tag.match(/\bsrc="([^"]+)"/i); if (sm) addBoth(sm[1], 'img');
  }
  const allUrls = [...new Set([...adds.desktop.keys(), ...adds.mobile.keys()])].slice(0, 200);
  const sizeMap = new Map();
  for (let i = 0; i < allUrls.length; i += 8) {
    await Promise.all(allUrls.slice(i, i + 8).map(async u => {
      try {
        let localPath = '';
        try { localPath = path.join(SITE_ROOT, decodeURIComponent(new URL(u).pathname)); } catch (e) {}
        if (localPath && localPath.startsWith(SITE_ROOT) && fs.existsSync(localPath) && fs.statSync(localPath).isFile()) {
          sizeMap.set(u, Math.round(fs.statSync(localPath).size / 1024));
        } else {
          const r = await fetch(u, { headers: { 'User-Agent': UA_DESKTOP, 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(8000) });
          const buf = Buffer.from(await r.arrayBuffer()); sizeMap.set(u, Math.round(buf.length / 1024));
        }
      } catch (e) {}
    }));
  }
  const htmlKB = Math.round(Buffer.byteLength(html, 'utf8') / 1024);
  const summarize = set => {
    let cssKB = 0, jsKB = 0, imgKB = 0, otherKB = 0; const list = [];
    for (const a of set.values()) {
      const kb = sizeMap.get(a.url); if (kb === undefined) continue;
      if (a.type === 'css') cssKB += kb; else if (a.type === 'js') jsKB += kb; else if (a.type === 'img') imgKB += kb; else otherKB += kb;
      list.push({ url: a.url.replace(PERF_SITE, ''), kb: kb, type: a.type });
    }
    return { cssKB: cssKB, jsKB: jsKB, imgKB: imgKB, otherKB: otherKB, totalKB: htmlKB + cssKB + jsKB + imgKB + otherKB, requests: 1 + list.length, list: list };
  };
  const dSum = summarize(adds.desktop), mSum = summarize(adds.mobile);
  const dUrls = [PERF_SITE + '/', ...[...adds.desktop.values()].map(a => a.url)];
  const mUrls = [PERF_SITE + '/', ...[...adds.mobile.values()].map(a => a.url)];
  // 并行执行：国内外真实探测（桌面 UA + 手机 UA）、源站直连 3 次、源站首屏全资源并发加载
  const [gpD, gpM, origin, fullD, fullM] = await Promise.all([
    gpProbe(UA_DESKTOP, 'desktop'), gpProbe(UA_MOBILE, 'mobile'), originProbe(),
    originFullLoad(dUrls), originFullLoad(mUrls)
  ]);
  const allProbes = [...(gpD.probes || []), ...(gpM.probes || [])];
  const cnProbes = allProbes.filter(p => p.country === 'CN');
  const osProbes = allProbes.filter(p => p.country !== 'CN');
  const cnSum = _sumProbes(cnProbes), osSum = _sumProbes(osProbes);
  const dOk = (gpD.probes || []).filter(p => p.ok && p.ttfbMs > 0);
  const mOk = (gpM.probes || []).filter(p => p.ok && p.ttfbMs > 0);
  const fallbackTtfb = origin.ok ? origin.ttfbMs : (ttfbFirstFetch || 150);
  const dTtfb = dOk.length ? _median(dOk.map(p => p.ttfbMs)) : fallbackTtfb;
  const mTtfb = mOk.length ? _median(mOk.map(p => p.ttfbMs)) : fallbackTtfb;
  const buildItem = (label, ttfbMs, mbps, rtt, sum) => {
    const transferMs = sum.totalKB * 1024 * 8 / (mbps * 1e6) * 1000;
    const overhead = sum.requests * (rtt * 0.12) + blockingJs * 40;
    const estMs = Math.round(ttfbMs + rtt + transferMs + overhead);
    return {
      label: label, score: _perfScore(estMs, sum.jsKB, blockingJs), estMs: estMs, ttfbMs: Math.round(ttfbMs),
      mbps: mbps, rttMs: rtt, totalKB: sum.totalKB, requests: sum.requests, imgKB: sum.imgKB, cssKB: sum.cssKB, jsKB: sum.jsKB
    };
  };
  const items = [buildItem('桌面端', dTtfb, 30, 20, dSum), buildItem('平板', dTtfb, 15, 40, dSum), buildItem('手机', mTtfb, 8, 80, mSum)];
  const avgScore = Math.round(items.reduce((a, b) => a + b.score, 0) / items.length);
  const regionItems = [];
  if (cnSum.ok) {
    const ctt = cnSum.ttfbMed;
    regionItems.push({ key: 'cn', label: '国内节点', ttfbMs: ctt, desktop: buildItem('桌面端', ctt, 30, 20, dSum), tablet: buildItem('平板', ctt, 15, 40, dSum), mobile: buildItem('手机', ctt, 8, 80, mSum) });
  }
  if (osSum.ok) {
    const ott = osSum.ttfbMed;
    regionItems.push({ key: 'overseas', label: '海外节点', ttfbMs: ott, desktop: buildItem('桌面端', ott, 30, 20, dSum), tablet: buildItem('平板', ott, 15, 40, dSum), mobile: buildItem('手机', ott, 8, 80, mSum) });
  }
  const data = {
    measuredAt: new Date().toISOString(), status: status, htmlKB: htmlKB,
    totalKB: dSum.totalKB, requests: dSum.requests, blockingJs: blockingJs,
    breakdown: { cssKB: dSum.cssKB, jsKB: dSum.jsKB, imgKB: dSum.imgKB, otherKB: dSum.otherKB },
    mobileTotalKB: mSum.totalKB, mobileImgKB: mSum.imgKB,
    items: items, avgScore: avgScore,
    topAssets: dSum.list.sort((a, b) => b.kb - a.kb).slice(0, 6),
    probes: allProbes,
    regions: { cn: cnSum, overseas: osSum },
    regionItems: regionItems,
    methods: {
      globalping: {
        ok: (gpD.ok || gpM.ok),
        desktop: { ok: gpD.ok, error: gpD.error || '', count: (gpD.probes || []).length },
        mobile: { ok: gpM.ok, error: gpM.error || '', count: (gpM.probes || []).length }
      },
      origin: { ok: origin.ok, status: origin.status, ttfbMs: origin.ttfbMs, totalMs: origin.totalMs, runs: origin.runs, error: origin.error || '' },
      originFull: { desktopMs: fullD, mobileMs: fullM },
      model: { desktopKB: dSum.totalKB, desktopRequests: dSum.requests, mobileKB: mSum.totalKB, mobileRequests: mSum.requests }
    },
    note: '多方式交叉测试：① Globalping 真实节点 HTTP 探测（国内 CN 5 个 + 香港/新加坡/日本/德国/美国各 1 个，分别用桌面 Chrome 与手机 Safari UA 请求首页，测 DNS/TCP/TLS/首字节/总耗时）；② 源站直连 3 次实测 TTFB；③ 源站并发拉取首屏全部资源实测；④ 按 <picture> 实际命中的 WebP 统计三端首屏体积（手机取 ≤700px 小图，懒加载不计入），结合实测 TTFB 按网络模型估算打开时间：桌面 30Mbps/20ms、平板 15Mbps/40ms、手机 8Mbps/80ms。'
  };
  _perfCache = { ts: Date.now(), data: data };
  return data;
}

app.get('/api/seo/perf', opsAuth, async (req, res) => {
  try { const d = await getPerfData(String(req.query.force || '') === '1'); res.json(d); }
  catch (e) { res.status(500).json({ error: '测速失败：' + (e.message || e) }); }
});

app.get('/api/seo/audit', opsAuth, async (req, res) => {
  const issues = [];
  let imgNoAlt = 0, imgTotal = 0, ok = 0, canonicalMissing = 0, ldBad = 0, h1Missing = 0, h1Issues = 0, ogMissing = 0, viewportMissing = 0, langMissing = 0, ssrShort = 0, ssrMinLen = 999999;
  const schemaTypes = { Organization: 0, WebSite: 0, FAQPage: 0, Article: 0, Service: 0, Brand: 0, ContactPoint: 0 };
  const files = statikPages();
  const jp = path.join(SITE_ROOT, 'jw-pages');
  const postNames = fs.readdirSync(jp).filter(n => n.startsWith('post_') && n.endsWith('.html'));
  const titleMap = new Map(), descMap = new Map();
  const countSchema = h => { for (const t of Object.keys(schemaTypes)) if (h.includes('"@type": "' + t + '"') || h.includes('"@type":"' + t + '"')) schemaTypes[t]++; };
  const checkLd = (h, rel) => {
    const lds = h.match(/<script[^>]*application\/ld\+json[^>]*>[\s\S]*?<\/script>/gi) || [];
    let bad = 0;
    for (const ld of lds) { try { JSON.parse(ld.replace(/^<script[^>]*>/i, '').replace(/<\/script>$/i, '')); } catch (e) { bad++; ldBad++; issues.push({ file: rel, type: 'jsonld', detail: 'JSON-LD 解析失败' }); } }
    return bad;
  };
  for (const fp of files) {
    const rel = path.relative(SITE_ROOT, fp).replace(/\\/g, '/');
    let h = ''; try { h = fs.readFileSync(fp, 'utf8'); } catch (e) { continue; }
    const tm = h.match(/<title>([\s\S]*?)<\/title>/i);
    const title = tm ? tm[1].replace(/&amp;/g, '&').trim() : '';
    const dm = h.match(/<meta[^>]*name="description"[^>]*>/i);
    const dcm = dm && dm[0].match(/content="([^"]*)"/i);
    const desc = dcm ? dcm[1] : '';
    if (title) { if (!titleMap.has(title)) titleMap.set(title, []); titleMap.get(title).push(rel); }
    if (desc) { if (!descMap.has(desc)) descMap.set(desc, []); descMap.get(desc).push(rel); }
    if (!title || title.length < 10 || title.length > 60) issues.push({ file: rel, type: 'title', detail: title ? title.length + ' 字符' : '缺失' });
    if (!desc || desc.length < 30 || desc.length > 160) issues.push({ file: rel, type: 'description', detail: desc ? desc.length + ' 字符' : '缺失' });
    if (!/<link[^>]*rel="canonical"/i.test(h)) { canonicalMissing++; issues.push({ file: rel, type: 'canonical', detail: '缺少 canonical' }); }
    checkLd(h, rel);
    const h1s = h.match(/<h1\b/gi) || [];
    if (!h1s.length) { h1Missing++; issues.push({ file: rel, type: 'h1', detail: '缺少 H1' }); }
    else if (h1s.length > 1) { h1Issues++; issues.push({ file: rel, type: 'h1', detail: '存在 ' + h1s.length + ' 个 H1（建议仅 1 个）' }); }
    const ogOk = /property="og:title"/i.test(h) && /property="og:description"/i.test(h) && /property="og:image"/i.test(h) && /property="og:url"/i.test(h);
    if (!ogOk) { ogMissing++; issues.push({ file: rel, type: 'og', detail: 'Open Graph / 分享卡标签不完整' }); }
    if (!/<meta[^>]*name="viewport"/i.test(h)) { viewportMissing++; issues.push({ file: rel, type: 'viewport', detail: '缺少移动端 viewport' }); }
    const langM = h.match(/<html\b[^>]*\blang=["']([^"']+)["']/i);
    if (!langM || !langM[1].trim()) { langMissing++; issues.push({ file: rel, type: 'lang', detail: '缺少页面语言声明 <html lang>' }); }
    const plainText = h.replace(/<script\b[\s\S]*?<\/script>/gi, ' ').replace(/<style\b[\s\S]*?<\/style>/gi, ' ').replace(/<svg\b[\s\S]*?<\/svg>/gi, ' ').replace(/<noscript\b[\s\S]*?<\/noscript>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ').trim();
    const ssrLen = plainText.length;
    if (ssrLen < ssrMinLen) ssrMinLen = ssrLen;
    if (ssrLen < 300) { ssrShort++; issues.push({ file: rel, type: 'ssr', detail: '不运行 JS 时 HTML 可读正文仅 ' + ssrLen + ' 字（建议 ≥300）' }); }
    countSchema(h);
    const imgs = h.match(/<img\b[^>]*>/gi) || [];
    imgTotal += imgs.length;
    for (const im of imgs) { if (!/\balt="/i.test(im)) imgNoAlt++; }
    if (title && desc && title.length >= 10 && title.length <= 60 && desc.length >= 30 && desc.length <= 160) ok++;
  }
  // 文章页：结构化数据 / Article schema / 内链 一并校验
  let articleSchemaMissing = 0;
  for (const n of postNames) {
    const fp = path.join(jp, n);
    let h = ''; try { h = fs.readFileSync(fp, 'utf8'); } catch (e) { continue; }
    const before = ldBad; checkLd(h, 'jw-pages/' + n);
    if (ldBad === before && !(/"@type": ?"Article"/.test(h))) { articleSchemaMissing++; issues.push({ file: 'jw-pages/' + n, type: 'schema', detail: '缺少 Article 结构化数据' }); }
    countSchema(h);
  }
  const dupTitles = [...titleMap.entries()].filter(([, v]) => v.length > 1).map(([k, v]) => ({ title: k, files: v }));
  const dupDescs = [...descMap.entries()].filter(([, v]) => v.length > 1).map(([k, v]) => ({ description: k, files: v }));
  for (const d of dupTitles) issues.push({ file: d.files[0], type: 'dup-title', detail: '重复标题：' + d.files.join('、') });
  for (const d of dupDescs) issues.push({ file: d.files[0], type: 'dup-desc', detail: '重复描述：' + d.files.join('、') });
  // 站内死链扫描（全部页面 + 文章页的 href）
  const allHtml = files.concat(postNames.map(n => path.join(jp, n)));
  const seenBroken = new Set(); const brokenList = []; let brokenLinkCount = 0;
  for (const fp of allHtml) {
    let h = ''; try { h = fs.readFileSync(fp, 'utf8'); } catch (e) { continue; }
    h = h.replace(/<base\b[^>]*>/gi, '');
    const dir = path.dirname(fp);
    for (const m of h.matchAll(/\bhref="([^"]+)"/gi)) {
      let u = m[1].trim();
      if (!u || u.startsWith('#') || /^(https?:|mailto:|tel:|javascript:|data:|\/\/)/i.test(u)) continue;
      u = u.split('#')[0].split('?')[0];
      if (!u) continue;
      let target = u.startsWith('/') ? path.join(SITE_ROOT, u) : path.resolve(dir, u);
      if (!target.startsWith(SITE_ROOT)) continue;
      if (u.endsWith('/')) target = path.join(target, 'index.html');
      if (!fs.existsSync(target)) {
        const key = u + '|' + path.relative(SITE_ROOT, fp);
        if (!seenBroken.has(key)) { seenBroken.add(key); brokenLinkCount++; if (brokenList.length < 20) brokenList.push({ file: path.relative(SITE_ROOT, fp).replace(/\\/g, '/'), href: u }); }
      }
    }
  }
  if (brokenLinkCount) issues.push({ file: (brokenList[0] || {}).file || '', type: 'broken-link', detail: brokenLinkCount + ' 个站内死链，例如：' + brokenList.slice(0, 3).map(b => b.href).join('、') });

  const posts = postNames.length;
  let sitemapUrls = 0;
  try { sitemapUrls = (fs.readFileSync(path.join(SITE_ROOT, 'sitemap.xml'), 'utf8').match(/<loc>/g) || []).length; } catch (e) {}
  let llmsMissing = [], faqCount = 0;
  try {
    const lls = fs.readFileSync(path.join(SITE_ROOT, 'llms.txt'), 'utf8');
    const arts = db.prepare("SELECT title,slug FROM articles WHERE status='published'").all();
    llmsMissing = arts.filter(a => !lls.includes('post_' + a.slug + '.html')).map(a => a.title);
  } catch (e) {}
  try { faqCount = (fs.readFileSync(path.join(SITE_ROOT, 'index.html'), 'utf8').match(/<details class="faq__item"/g) || []).length; } catch (e) {}

  const pageCount = files.length || 1;
  const titleIssues = issues.filter(i => i.type === 'title').length;
  const descIssues = issues.filter(i => i.type === 'description').length;
  const clamp = v => Math.max(0, Math.min(100, Math.round(v)));
  // GEO：Markdown 镜像
  let mdTotal = 0, mdMissing = 0;
  for (const fp of files) { mdTotal++; if (!fs.existsSync(fp.replace(/\.html$/i, '.md'))) mdMissing++; }
  for (const n of postNames) { mdTotal++; if (!fs.existsSync(path.join(jp, n.replace(/\.html$/i, '.md')))) mdMissing++; }
  let artTotal = 0, artGeo = 0, pubTotal = 0, keywordMissing = 0;
  try {
    const row = db.prepare("SELECT COUNT(*) total, SUM(CASE WHEN COALESCE(geo_description,'')<>'' THEN 1 ELSE 0 END) filled FROM articles WHERE status IN ('published','ai_only')").get();
    artTotal = row.total || 0; artGeo = row.filled || 0;
    pubTotal = db.prepare("SELECT COUNT(*) n FROM articles WHERE status='published'").get().n || 0;
    keywordMissing = db.prepare("SELECT COUNT(*) n FROM articles WHERE status IN ('published','ai_only') AND COALESCE(keywords,'')=''").get().n || 0;
  } catch (e) {}
  let verifyCount = 0, verifyNames = [];
  try { const st = getSettingsObj(); for (const [k, label] of [['baidu_verify', '百度'], ['sogou_verify', '搜狗'], ['bytedance_verify', '头条'], ['google_verify', 'Google'], ['bing_verify', 'Bing']]) if ((st[k] || '').trim()) { verifyCount++; verifyNames.push(label); } } catch (e) {}
  const _stgRaw = getSettingsObj().staging_mode;
  const staging = String(_stgRaw === undefined || _stgRaw === null ? '1' : _stgRaw).trim() === '1';
  // robots.txt 逐 UA 检测（7 个搜索 / AI 爬虫）
  let robotsTxt = '';
  try { robotsTxt = fs.readFileSync(path.join(SITE_ROOT, 'robots.txt'), 'utf8'); } catch (e) {}
  const robotGroups = [];
  { let cur = null; for (const rawLine of robotsTxt.split(/\r?\n/)) { const line = rawLine.replace(/#.*$/, '').trim(); if (!line) continue; const ci = line.indexOf(':'); if (ci < 0) continue; const k = line.slice(0, ci).trim().toLowerCase(), v = line.slice(ci + 1).trim(); if (k === 'user-agent') { if (!cur || cur.rules.length) { cur = { agents: [], rules: [] }; robotGroups.push(cur); } cur.agents.push(v.toLowerCase()); } else if (cur && (k === 'allow' || k === 'disallow')) cur.rules.push({ type: k, path: v }); } }
  const robotBlocked = bot => {
    const specific = robotGroups.filter(g => g.agents.includes(bot.toLowerCase()));
    const use = specific.length ? specific : robotGroups.filter(g => g.agents.includes('*'));
    let blocked = false;
    for (const g of use) for (const r of g.rules) { if (r.path === '/' || r.path === '/*') { if (r.type === 'disallow') blocked = true; else blocked = false; } }
    return blocked;
  };
  const BOT_LIST = [['Googlebot', true], ['Bingbot', true], ['OAI-SearchBot', true], ['GPTBot', false], ['PerplexityBot', true], ['ClaudeBot', true], ['Google-Extended', false]];
  const botsInfo = BOT_LIST.map(([bot, critical]) => ({ bot: bot, critical: critical, blocked: robotBlocked(bot) }));
  const blockedCritical = botsInfo.filter(b => b.critical && b.blocked).map(b => b.bot);
  const blockedTraining = botsInfo.filter(b => !b.critical && b.blocked).map(b => b.bot);
  const botsAllOk = blockedCritical.length === 0;
  const aiBotsOk = botsAllOk;
  if (!botsAllOk && !staging) issues.push({ file: 'robots.txt', type: 'bots', detail: 'robots.txt 屏蔽了搜索/AI 爬虫：' + blockedCritical.join('、') });

  // 首页可达 / 响应耗时 + 全站 HTTPS（http 必须 301 到 https）
  let perf = null;
  try { perf = await getPerfData(false); } catch (e) { perf = { error: '测速失败：' + (e.message || e), items: [], avgScore: 0 }; }
  const reach = { ok: false, status: 0, ms: 0 };
  if (perf && !perf.error && perf.status) { reach.ok = perf.status >= 200 && perf.status < 400; reach.status = perf.status; reach.ms = (perf.items && perf.items[0]) ? perf.items[0].ttfbMs : 0; }
  while (!reach.status) { try { const t0 = Date.now(); const r = await fetch('https://aeline.nbshunyikeji.com/', { signal: AbortSignal.timeout(10000) }); reach.status = r.status; reach.ms = Date.now() - t0; reach.ok = r.status === 200; } catch (e) { reach.ok = false; } break; }
  let httpStatus = -1, httpLoc = '';
  try { const r = await fetch('http://aeline.nbshunyikeji.com/', { redirect: 'manual', signal: AbortSignal.timeout(8000) }); httpStatus = r.status; httpLoc = r.headers.get('location') || ''; } catch (e) {}
  const httpsOk = reach.ok && (httpStatus === -1 || ((httpStatus >= 300 && httpStatus < 400) && /^https:\/\//i.test(httpLoc)));
  if (!reach.ok) issues.push({ file: 'index.html', type: 'reach', detail: '首页访问异常' + (reach.status ? '（HTTP ' + reach.status + '）' : '') });
  if (!httpsOk) issues.push({ file: 'index.html', type: 'https', detail: httpStatus >= 300 && httpStatus < 400 ? ('HTTP 跳转目标不是 HTTPS：' + httpLoc) : ('未强制 HTTPS（http 返回 ' + httpStatus + '）') });

  const schemaCoreOk = (schemaTypes.Organization > 0 && schemaTypes.WebSite > 0) ? 1 : 0;
  const schemaAllOk = schemaCoreOk && schemaTypes.FAQPage > 0 && articleSchemaMissing === 0 ? 1 : (schemaCoreOk ? 0.6 : 0);
  const speedScore = (perf && !perf.error && perf.items && perf.items.length) ? Math.round(perf.avgScore / 100 * 13) : 0;
  const speedDetail = (perf && !perf.error && perf.items && perf.items.length)
    ? ('桌面 ' + perf.items[0].score + ' / 平板 ' + perf.items[1].score + ' / 手机 ' + perf.items[2].score + ' · 资源 ' + perf.totalKB + 'KB'
      + (perf.regions && perf.regions.cn && perf.regions.cn.ok ? ' · 国内 TTFB 中位 ' + perf.regions.cn.ttfbMed + 'ms' : '')
      + (perf.regions && perf.regions.overseas && perf.regions.overseas.ok ? ' · 海外 TTFB 中位 ' + perf.regions.overseas.ttfbMed + 'ms' : ''))
    : (perf && perf.error ? perf.error : '尚未测速');
  const reachScore = !reach.ok ? 0 : (reach.ms <= 800 ? 5 : reach.ms <= 1500 ? 4 : reach.ms <= 3000 ? 3 : 1);
  const seoParts = [
    { label: '标题规范（10-60 字符）', score: clamp(12 * (pageCount - titleIssues) / pageCount), max: 12, detail: (pageCount - titleIssues) + '/' + pageCount + ' 页合规' },
    { label: '描述规范（30-160 字符）', score: clamp(10 * (pageCount - descIssues) / pageCount), max: 10, detail: (pageCount - descIssues) + '/' + pageCount + ' 页合规' },
    { label: 'canonical 规范链接', score: clamp(7 * (pageCount - canonicalMissing) / pageCount), max: 7, detail: canonicalMissing ? canonicalMissing + ' 页缺失' : '全部齐全' },
    { label: '唯一且完整的 H1', score: clamp(7 * (pageCount - h1Missing - h1Issues) / pageCount), max: 7, detail: (h1Missing + h1Issues) ? (h1Missing + h1Issues) + ' 页异常' : '全部齐全' },
    { label: '图片 alt 属性', score: clamp(7 * (imgTotal ? (imgTotal - imgNoAlt) / imgTotal : 1)), max: 7, detail: imgTotal ? (imgTotal - imgNoAlt) + '/' + imgTotal + ' 张有 alt' : '无图片' },
    { label: 'JSON-LD 结构化数据', score: ldBad ? 0 : 7, max: 7, detail: ldBad ? ldBad + ' 处异常' : '解析正常' },
    { label: 'Open Graph / 分享卡', score: clamp(6 * (pageCount - ogMissing) / pageCount), max: 6, detail: ogMissing ? ogMissing + ' 页不完整' : '全部齐全' },
    { label: '站内链接无死链', score: brokenLinkCount ? clamp(4 * Math.max(0, 1 - brokenLinkCount / 10)) : 4, max: 4, detail: brokenLinkCount ? brokenLinkCount + ' 个死链' : '全部可访问' },
    { label: '移动端 viewport 适配', score: clamp(4 * (pageCount - viewportMissing) / pageCount), max: 4, detail: viewportMissing ? viewportMissing + ' 页缺失' : '全部齐全' },
    { label: 'sitemap 收录完整', score: sitemapUrls >= pageCount ? 4 : clamp(4 * sitemapUrls / pageCount), max: 4, detail: sitemapUrls + ' 个 URL' },
    { label: '页面语言声明（html lang）', score: clamp(4 * (pageCount - langMissing) / pageCount), max: 4, detail: langMissing ? langMissing + ' 页缺失' : '全部已声明' },
    { label: '不靠 JS 也能读到正文（SSR）', score: clamp(6 * (pageCount - ssrShort) / pageCount), max: 6, detail: ssrShort ? ssrShort + ' 页正文过少' : ('原始 HTML 正文最少 ' + ssrMinLen + ' 字') },
    { label: '全站 HTTPS（http→https 跳转）', score: httpsOk ? 4 : 0, max: 4, detail: httpsOk ? ('HTTPS 正常' + (httpStatus >= 300 && httpStatus < 400 ? ' · HTTP 301 跳转' : '')) : ('未强制 HTTPS（http ' + httpStatus + '）') },
    { label: '首页可访问与响应耗时', score: reachScore, max: 5, detail: reach.ok ? ('HTTP ' + reach.status + ' · ' + reach.ms + 'ms') : '首页不可达' },
    { label: '三端打开速度（桌面/平板/手机）', score: speedScore, max: 13, detail: speedDetail }
  ];
  const geoParts = [
    { label: 'llms.txt 覆盖全部文章', score: clamp(20 * (pubTotal ? (pubTotal - llmsMissing.length) / pubTotal : 1)), max: 20, detail: llmsMissing.length ? '缺 ' + llmsMissing.length + ' 篇' : '全部收录' },
    { label: '首页 FAQ 结构化数据', score: faqCount >= 5 ? 15 : faqCount >= 3 ? 12 : faqCount > 0 ? 6 : 0, max: 15, detail: faqCount + ' 条问答' },
    { label: '实体结构化数据', score: clamp(10 * schemaAllOk), max: 10, detail: 'Organization/WebSite/FAQPage/Article ' + (schemaAllOk === 1 ? '齐全' : (schemaCoreOk ? '部分缺失' : '缺失')) },
    { label: 'JSON-LD 可解析', score: ldBad ? 0 : 5, max: 5, detail: ldBad ? ldBad + ' 处异常' : '正常' },
    { label: '每页 H1 语义标题', score: clamp(5 * (pageCount - h1Missing - h1Issues) / pageCount), max: 5, detail: (h1Missing + h1Issues) ? (h1Missing + h1Issues) + ' 页异常' : '全部齐全' },
    { label: '标题与描述（AI 摘要质量）', score: clamp(10 * (pageCount - Math.max(titleIssues, descIssues)) / pageCount), max: 10, detail: (pageCount - Math.max(titleIssues, descIssues)) + '/' + pageCount + ' 页合规' },
    { label: 'Markdown 镜像（.md）', score: mdTotal ? clamp(10 * (mdTotal - mdMissing) / mdTotal) : 10, max: 10, detail: mdTotal ? (mdTotal - mdMissing) + '/' + mdTotal + ' 页齐全' : '待生成' },
    { label: 'AI 爬虫可访问（robots 7 个 UA）', score: (staging || botsAllOk) ? 10 : clamp(10 * (1 - blockedCritical.length / 5)), max: 10, detail: staging ? '测试阶段：robots.txt 全站 Disallow（正式上线关闭测试后自动恢复放行）' : botsAllOk ? ('7 个 UA 全部放行' + (blockedTraining.length ? '（训练类 ' + blockedTraining.join('/') + ' 已屏蔽，不扣分）' : '')) : ('被屏蔽：' + blockedCritical.join('、')) },
    { label: '文章 GEO 属性完整', score: artTotal ? clamp((10 - (keywordMissing ? 3 : 0)) * artGeo / artTotal) : 10, max: 10, detail: artGeo + '/' + artTotal + ' 篇有 GEO 描述' + (keywordMissing ? '，' + keywordMissing + ' 篇缺关键词' : '') },
    { label: '站长平台验证', score: Math.min(5, verifyCount * 2), max: 5, detail: staging ? '测试阶段暂不验证，正式域名上线后再配置' : (verifyCount ? '已配置：' + verifyNames.join('/') : '未配置（Google/Bing 建议验证）') }
  ];
  const sumScore = parts => clamp(parts.reduce((a, b) => a + b.score, 0));
  const scores = { seo: { score: sumScore(seoParts), parts: seoParts }, geo: { score: sumScore(geoParts), parts: geoParts } };
  res.json({ pages: files.length, ok, issues, imgNoAlt, imgTotal, canonicalMissing, ldBad, h1Missing, h1Issues, ogMissing, viewportMissing, langMissing, ssrShort, ssrMinLen, httpsOk, reach, botsInfo, botsAllOk, blockedCritical, blockedTraining, sitemapUrls, posts, faqCount, llmsMissing, mdMissing, verifyCount, verifyNames, aiBotsOk, keywordMissing, brokenLinkCount, brokenLinks: brokenList, dupTitles, dupDescs, schemaTypes, perf, scores, staging });
});

// ---- 抓取日志统计（nginx 官网专属日志，真实反映 Google/Bing/AI 爬虫到访）----
app.get('/api/seo/crawlers', opsAuth, (req, res) => {
  try {
    const zlib = require('zlib');
    const dir = '/var/log/nginx';
    const names = fs.readdirSync(dir).filter(n => /^aeline\.access\.log(\.\d+(\.gz)?)?$/.test(n));
    const classify = ua => {
      const u = ua.toLowerCase();
      if (u.includes('googlebot')) return 'Googlebot';
      if (u.includes('bingbot')) return 'Bingbot';
      if (u.includes('oai-searchbot')) return 'OAI-SearchBot';
      if (u.includes('chatgpt-user')) return 'ChatGPT-User';
      if (u.includes('gptbot')) return 'GPTBot';
      if (u.includes('claudebot') || u.includes('claude-web')) return 'ClaudeBot';
      if (u.includes('perplexitybot')) return 'PerplexityBot';
      if (u.includes('bytespider')) return 'Bytespider';
      if (u.includes('baiduspider')) return 'Baiduspider';
      if (u.includes('yandexbot')) return 'YandexBot';
      if (u.includes('sogou')) return 'Sogou';
      if (u.includes('applebot')) return 'Applebot';
      if (u.includes('duckduckbot')) return 'DuckDuckBot';
      return null;
    };
    const months = { Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Jun: '06', Jul: '07', Aug: '08', Sep: '09', Oct: '10', Nov: '11', Dec: '12' };
    const bots = new Map(); let total = 0, firstTs = '', lastTs = '';
    const lineRe = /\[([^\]]+)\] "[A-Z]+ ([^"]*?)(?: HTTP\/[^"]*)?" (\d{3}) (\d+) "([^"]*)" "([^"]*)"$/;
    let excludedSelf = 0, excludedSuspicious = 0;
    const SELF_PATHS = ['/', '/robots.txt', '/sitemap.xml', '/llms.txt', '/jw-pages/about-us.md'];
    for (const n of names) {
      let buf;
      try { buf = fs.readFileSync(path.join(dir, n)); } catch (e) { continue; }
      let txt = buf.toString('utf8');
      if (n.endsWith('.gz')) { try { txt = zlib.gunzipSync(buf).toString('utf8'); } catch (e) { continue; } }
      for (const line of txt.split('\n')) {
        if (!line) continue;
        const m = line.match(lineRe); if (!m) continue;
        total++;
        const bot = classify(m[6]); if (!bot) continue;
        const tm = m[1]; // 16/Dec/2026:10:37:48 +0800
        const dm = /^(\d{2})\/([A-Za-z]{3})\/(\d{4}):(\d{2}:\d{2}:\d{2})/.exec(tm);
        const ts = dm ? (dm[3] + '-' + (months[dm[2]] || '01') + '-' + dm[1] + ' ' + dm[4]) : tm;
        const pathNow = m[2].split('?')[0];
        // 过滤：本页「AI 可达性自检」发出的模拟请求（新请求带 JW-SelfCheck 标记；历史 10:47 自检按 时间+路径+爬虫 识别）
        const legacySelf = ts.indexOf('2026-12-16 10:47:0') === 0 && SELF_PATHS.includes(pathNow) && ['GPTBot', 'ClaudeBot', 'PerplexityBot', 'Googlebot'].includes(bot);
        if (/jw-selfcheck/i.test(m[6]) || legacySelf) { excludedSelf++; continue; }
        // 过滤：伪造爬虫 UA 的漏洞扫描（.env / .sql / xmlrpc 等）
        if (/\.env|\.git|\.sql|xmlrpc\.php|wp-login|phpmyadmin|\.old$/i.test(pathNow)) { excludedSuspicious++; continue; }
        let rec = bots.get(bot);
        if (!rec) { rec = { name: bot, hits: 0, lastSeen: '', lastPath: '', lastStatus: 0, paths: new Map() }; bots.set(bot, rec); }
        rec.hits++;
        if (ts >= rec.lastSeen) { rec.lastSeen = ts; rec.lastPath = m[2].split('?')[0]; rec.lastStatus = parseInt(m[3], 10); }
        rec.paths.set(m[2].split('?')[0], (rec.paths.get(m[2].split('?')[0]) || 0) + 1);
        if (!firstTs || ts < firstTs) firstTs = ts;
        if (ts > lastTs) lastTs = ts;
      }
    }
    const out = [...bots.values()].map(b => ({
      name: b.name, hits: b.hits, lastSeen: b.lastSeen, lastPath: b.lastPath, lastStatus: b.lastStatus,
      category: ['Googlebot', 'Bingbot', 'Baiduspider', 'YandexBot', 'Sogou', 'DuckDuckBot'].includes(b.name) ? 'search' : (['GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'ClaudeBot', 'PerplexityBot', 'Bytespider', 'Applebot'].includes(b.name) ? 'ai' : 'other'),
      topPaths: [...b.paths.entries()].sort((a, c) => c[1] - a[1]).slice(0, 3).map(([p, c]) => ({ path: p, count: c }))
    })).sort((a, b) => b.hits - a.hits);
    res.json({ totalRequests: total, firstTs, lastTs, logFiles: names.length, excludedSelf, excludedSuspicious, bots: out });
  } catch (e) { res.status(500).json({ error: '读取日志失败：' + e.message }); }
});

// ---- IndexNow 提交（Bing / Yandex / Seznam / Naver 等）----
app.post('/api/seo/indexnow', opsAuth, async (req, res) => {
  try {
    const _stg = getSettingsObj().staging_mode;
    if (String(_stg === undefined || _stg === null ? '1' : _stg).trim() === '1') return res.status(403).json({ error: '测试阶段已暂停搜索引擎提交；正式上线关闭测试模式后再推送' });
    let key = (getSettingsObj().indexnow_key || '').trim();
    if (!/^[A-Za-z0-9-]{8,64}$/.test(key)) {
      key = require('crypto').randomBytes(16).toString('hex');
      db.prepare("INSERT INTO settings(key,value) VALUES('indexnow_key',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(key);
    }
    const keyFile = path.join(SITE_ROOT, key + '.txt');
    fs.writeFileSync(keyFile, key, { encoding: 'utf8' });
    try { fs.chmodSync(keyFile, 0o644); } catch (e) {}
    const sm = fs.readFileSync(path.join(SITE_ROOT, 'sitemap.xml'), 'utf8');
    const urls = [...sm.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1]);
    if (!urls.length) return res.status(400).json({ error: 'sitemap 为空，请先发布一次' });
    const r = await fetch('https://api.indexnow.org/indexnow', {
      method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ host: 'aeline.nbshunyikeji.com', key, keyLocation: 'https://aeline.nbshunyikeji.com/' + key + '.txt', urlList: urls }),
      signal: AbortSignal.timeout(20000)
    });
    const msg = r.status === 200 ? '提交成功：Bing / Yandex / Seznam / Naver 等已收到，会尽快抓取' : r.status === 202 ? '已受理，正在处理中' : ('提交返回状态 ' + r.status);
    res.json({ ok: r.status === 200 || r.status === 202, status: r.status, count: urls.length, message: msg });
  } catch (e) { res.status(500).json({ error: 'IndexNow 提交失败：' + (e.message || e) }); }
});

// ---- 百度普通收录推送（需搜索资源平台 token）----
app.post('/api/seo/baidu-push', opsAuth, async (req, res) => {
  try {
    const st = getSettingsObj();
    if (String(st.staging_mode === undefined || st.staging_mode === null ? '1' : st.staging_mode).trim() === '1') return res.status(403).json({ error: '测试阶段已暂停搜索引擎提交；正式上线关闭测试模式后再推送' });
    const token = String(req.body.token || st.baidu_push_token || '').trim();
    if (!token) return res.status(400).json({ error: '请先填写百度搜索资源平台的普通收录推送 token' });
    if (req.body.token && req.body.token !== st.baidu_push_token) {
      db.prepare("INSERT INTO settings(key,value) VALUES('baidu_push_token',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(token);
    }
    const sm = fs.readFileSync(path.join(SITE_ROOT, 'sitemap.xml'), 'utf8');
    const urls = [...sm.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1]);
    const r = await fetch('http://data.zz.baidu.com/urls?site=https://aeline.nbshunyikeji.com&token=' + encodeURIComponent(token), {
      method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: urls.join('\n'), signal: AbortSignal.timeout(20000)
    });
    const data = await r.json().catch(() => ({}));
    res.json({ ok: r.ok && !data.error, status: r.status, count: urls.length, result: data, message: data.error ? ('失败：' + (data.message || data.error)) : ('推送成功 ' + (data.success || 0) + ' 条，今日剩余配额 ' + (data.remain || 0)) });
  } catch (e) { res.status(500).json({ error: '百度推送失败：' + (e.message || e) }); }
});

// ---- AI 爬虫可达性自检（模拟各爬虫 UA 抓取关键文件）----
app.post('/api/seo/crawl-check', opsAuth, async (req, res) => {
  const BASE = 'https://aeline.nbshunyikeji.com';
  const targets = ['/', '/robots.txt', '/sitemap.xml', '/llms.txt', '/jw-pages/about-us.md'];
  const agents = [
    ['GPTBot', 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; GPTBot/1.2; +https://openai.com/gptbot JW-SelfCheck/1.0'],
    ['ClaudeBot', 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com) JW-SelfCheck/1.0'],
    ['PerplexityBot', 'Mozilla/5.0 (compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot) JW-SelfCheck/1.0'],
    ['Googlebot', 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html) JW-SelfCheck/1.0']
  ];
  const results = [];
  for (const [agent, ua] of agents) {
    for (const p of targets) {
      const t0 = Date.now(); let status = 0, size = 0, ok = false, err = '';
      try {
        const r = await fetch(BASE + p, { headers: { 'User-Agent': ua }, signal: AbortSignal.timeout(12000) });
        status = r.status; const txt = await r.text(); size = txt.length; ok = r.ok && txt.length > 80;
      } catch (e) { err = e.message || String(e); }
      results.push({ agent, path: p, status, size, ok, ms: Date.now() - t0, err });
    }
  }
  res.json({ ok: results.every(r => r.ok), results });
});

// ---- 全站挂件安装检测 ----
app.get('/api/widget-status', auth, (req, res) => {
  let pages = 0, installed = 0;
  const all = statikPages().concat(fs.readdirSync(path.join(SITE_ROOT, 'jw-pages')).filter(n => n.startsWith('post_') && n.endsWith('.html')).map(n => path.join(SITE_ROOT, 'jw-pages', n)));
  for (const fp of all) {
    try {
      pages++;
      if (/cs-widget\.js/.test(fs.readFileSync(fp, 'utf8'))) installed++;
    } catch (e) {}
  }
  res.json({ pages, installed });
});

// ---- AI 客服：嵌入后台页 / 附件 / 接口代理 ----
app.get('/ai-cs-admin', (req, res) => { res.set('Cache-Control', 'no-store'); res.sendFile(CS_ADMIN_HTML); });
app.use('/ai-cs/uploads', (req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(405).end();
  const p = http.request({ host: '172.23.0.1', port: 8895, path: '/uploads' + req.url, method: req.method, headers: { ...req.headers, host: '172.23.0.1:8895' } }, pr => { res.writeHead(pr.statusCode, pr.headers); pr.pipe(res); });
  p.on('error', () => { if (!res.headersSent) res.status(404).end(); });
  p.end();
});
app.use('/api/cs', auth, (req, res) => {
  if (req.user && req.user.role === 'editor') return res.status(403).json({ error: '当前账号无此操作权限' });
  const targetPath = '/api' + req.url;
  const headers = { ...req.headers, host: '172.23.0.1:8895' };
  let bodyBuf = null;
  if (req.method === 'GET' || req.method === 'HEAD') {
    delete headers['content-length'];
    delete headers['transfer-encoding'];
  } else if (/application\/json/i.test(req.headers['content-type'] || '') && req.body !== undefined) {
    bodyBuf = Buffer.from(JSON.stringify(req.body));
    headers['content-length'] = String(bodyBuf.length);
    delete headers['transfer-encoding'];
  }
  const p = http.request({ host: '172.23.0.1', port: 8895, path: targetPath, method: req.method, headers }, pr => {
    res.writeHead(pr.statusCode, pr.headers);
    pr.pipe(res);
  });
  p.on('error', e => { if (!res.headersSent) res.status(502).json({ error: 'AI 客服服务暂时不可用：' + e.message }); });
  if (req.method === 'GET' || req.method === 'HEAD') p.end();
  else if (bodyBuf) p.end(bodyBuf);
  else req.pipe(p);
});

// ---- 访问统计报表 ----
app.get('/api/analytics', auth, (req, res) => {
  const days = Math.min(60, Math.max(1, parseInt(req.query.days || '14', 10) || 14));
  const today = db.prepare("SELECT COUNT(*) pv, COUNT(DISTINCT visitor) uv FROM page_views WHERE date(created_at)=date('now','localtime')").get();
  const yest = db.prepare("SELECT COUNT(*) pv, COUNT(DISTINCT visitor) uv FROM page_views WHERE date(created_at)=date('now','localtime','-1 day')").get();
  const week = db.prepare("SELECT COUNT(*) pv, COUNT(DISTINCT visitor) uv FROM page_views WHERE created_at >= datetime('now','localtime','-6 days')").get();
  const month = db.prepare("SELECT COUNT(*) pv, COUNT(DISTINCT visitor) uv FROM page_views WHERE created_at >= datetime('now','localtime','-29 days')").get();
  const trend = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = db.prepare("SELECT date('now','localtime','-" + i + " day') d").get().d;
    const r = db.prepare("SELECT COUNT(*) pv, COUNT(DISTINCT visitor) uv FROM page_views WHERE date(created_at)=?").get(d);
    trend.push({ date: d, pv: r.pv, uv: r.uv });
  }
  const from = "datetime('now','localtime','-" + (days - 1) + " days')";
  const pages = db.prepare("SELECT path, COUNT(*) pv, COUNT(DISTINCT visitor) uv FROM page_views WHERE created_at >= " + from + " GROUP BY path ORDER BY pv DESC LIMIT 15").all();
  const channels = db.prepare("SELECT channel, COUNT(*) pv FROM page_views WHERE created_at >= " + from + " GROUP BY channel ORDER BY pv DESC").all();
  const sources = db.prepare("SELECT source, COUNT(*) pv FROM page_views WHERE source<>'' AND created_at >= " + from + " GROUP BY source ORDER BY pv DESC LIMIT 10").all();
  const inqByPage = {};
  try {
    db.prepare("SELECT source_page, COUNT(*) n FROM inquiries GROUP BY source_page").all().forEach(r => {
      let pth = String(r.source_page || '');
      try { const u = new URL(pth); pth = u.pathname; } catch (e) {}
      if (!pth.startsWith('/')) pth = '/' + pth;
      inqByPage[pth] = (inqByPage[pth] || 0) + r.n;
    });
  } catch (e) {}
  const topPages = pages.map(x => Object.assign({}, x, { inquiries: inqByPage[x.path] || 0 }));
  const inqTotal = db.prepare("SELECT COUNT(*) n FROM inquiries").get().n;
  const inqRecent = db.prepare("SELECT COUNT(*) n FROM inquiries WHERE created_at >= " + from).get().n;
  res.json({
    days, today: { pv: today.pv, uv: today.uv }, yesterday: { pv: yest.pv, uv: yest.uv },
    week: { pv: week.pv, uv: week.uv }, month: { pv: month.pv, uv: month.uv },
    trend, pages: topPages, channels, sources,
    inquiries: { total: inqTotal, recent: inqRecent, convRate: week.uv ? Math.round(inqRecent / Math.max(1, week.uv) * 1000) / 10 : 0 }
  });
});

app.get('/api/audit-logs', auth, (req, res) => {
  if (!(req.user.role === 'admin' || req.user.ops)) return res.status(403).json({ error: '仅管理员可查看' });
  const limit = Math.min(500, parseInt(req.query.limit || '200', 10) || 200);
  const q = String(req.query.q || '').trim();
  let rows;
  if (q) {
    const like = '%' + q + '%';
    rows = db.prepare('SELECT * FROM audit_logs WHERE username LIKE ? OR path LIKE ? OR detail LIKE ? ORDER BY id DESC LIMIT ?').all(like, like, like, limit);
  } else {
    rows = db.prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT ?').all(limit);
  }
  res.json({ items: rows, total: db.prepare('SELECT COUNT(*) n FROM audit_logs').get().n });
});

// ---- 全局搜索 ----
app.get('/api/search', auth, (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 50);
  if (!q) return res.json({ articles: [], inquiries: [], faqs: [], products: [], pages: [] });
  const like = '%' + q + '%';
  const role = req.user.role || 'admin';
  const out = { articles: [], inquiries: [], faqs: [], products: [], pages: [] };
  if (role !== 'agent') {
    out.articles = db.prepare("SELECT id,title,status FROM articles WHERE title LIKE ? OR category LIKE ? OR keywords LIKE ? ORDER BY updated_at DESC LIMIT 6").all(like, like, like);
    out.faqs = db.prepare("SELECT id,question FROM faqs WHERE question LIKE ? OR answer LIKE ? LIMIT 6").all(like, like);
    out.products = db.prepare("SELECT id,name,status FROM products WHERE name LIKE ? OR category LIKE ? OR summary LIKE ? LIMIT 6").all(like, like, like);
    out.pages = db.prepare("SELECT DISTINCT page_file, label FROM page_copy WHERE content LIKE ? OR label LIKE ? LIMIT 5").all(like, like);
  }
  if (role === 'agent' || role === 'admin' || role === 'ops') {
    out.inquiries = db.prepare("SELECT id,name,email,company,topic,status FROM inquiries WHERE name LIKE ? OR email LIKE ? OR company LIKE ? OR message LIKE ? ORDER BY id DESC LIMIT 6").all(like, like, like, like);
  }
  res.json(out);
});

// ---- 备份管理 ----
const BACKUP_DIR = '/opt/generic-cms/data/backups';
try { fs.mkdirSync(BACKUP_DIR, { recursive: true }); } catch (e) {}
async function createBackup(tag) {
  const ts = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
  const name = 'cms-' + (tag || 'manual') + '-' + ts + '.db';
  await db.backup(path.join(BACKUP_DIR, name));
  try {
    const files = fs.readdirSync(BACKUP_DIR).filter(f => /^cms-.*\.db$/.test(f)).map(f => ({ f, t: fs.statSync(path.join(BACKUP_DIR, f)).mtimeMs })).sort((a, b) => b.t - a.t);
    files.slice(20).forEach(x => { try { fs.unlinkSync(path.join(BACKUP_DIR, x.f)); } catch (e) {} });
  } catch (e) {}
  return name;
}
app.get('/api/backups', auth, (req, res) => {
  try {
    const items = fs.readdirSync(BACKUP_DIR).filter(f => /^cms-.*\.db$/.test(f)).map(f => {
      const st = fs.statSync(path.join(BACKUP_DIR, f));
      return { name: f, size: st.size, mtime: st.mtime.toISOString() };
    }).sort((a, b) => b.mtime.localeCompare(a.mtime));
    res.json({ items });
  } catch (e) { res.json({ items: [] }); }
});
app.post('/api/backups/create', auth, async (req, res) => {
  try { const name = await createBackup('manual'); res.json({ ok: true, name }); }
  catch (e) { res.status(500).json({ error: '备份失败：' + e.message }); }
});
app.get('/api/backups/download/:name', auth, (req, res) => {
  const name = String(req.params.name || '');
  if (!/^cms-[\w.-]+\.db$/.test(name)) return res.status(400).json({ error: '文件名无效' });
  const fp = path.join(BACKUP_DIR, name);
  if (!fs.existsSync(fp)) return res.status(404).json({ error: '备份不存在' });
  res.download(fp, name);
});
app.post('/api/backups/restore', auth, async (req, res) => {
  if (!(req.user.role === 'admin' || req.user.ops)) return res.status(403).json({ error: '仅管理员可操作' });
  const name = String((req.body && req.body.name) || '');
  if (!/^cms-[\w.-]+\.db$/.test(name)) return res.status(400).json({ error: '文件名无效' });
  const fp = path.join(BACKUP_DIR, name);
  if (!fs.existsSync(fp)) return res.status(404).json({ error: '备份不存在' });
  try {
    await createBackup('before-restore');
    db.pragma('wal_checkpoint(TRUNCATE)');
    db.close();
    fs.copyFileSync(fp, DB_PATH);
    try { if (fs.existsSync(DB_PATH + '-wal')) fs.unlinkSync(DB_PATH + '-wal'); } catch (e) {}
    try { if (fs.existsSync(DB_PATH + '-shm')) fs.unlinkSync(DB_PATH + '-shm'); } catch (e) {}
    res.json({ ok: true, message: '已恢复备份，服务即将重启' });
    setTimeout(() => process.exit(0), 600);
  } catch (e) { res.status(500).json({ error: '恢复失败：' + e.message }); }
});

// ---- 文章预览（带签名 token，按模板真实文章详情页渲染）----
app.get('/api/preview/article/:id', (req, res) => {
  try {
    let u = null; try { u = jwt.verify(String(req.query.t || ''), JWT_SECRET); } catch (e) {}
    if (!u) return res.status(401).type('html').send('<h2>预览链接无效或已过期，请回到后台重新点击预览</h2>');
    const row = db.prepare('SELECT id FROM articles WHERE id=?').get(req.params.id);
    if (!row) return res.status(404).type('html').send('<h2>文章不存在</h2>');
    const { execFile } = require('child_process');
    execFile('/usr/bin/python3', ['/opt/generic-cms/build.py', '--preview-article', String(row.id)], { cwd: '/opt/generic-cms', timeout: 20000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err || !stdout) {
        console.error('preview render failed:', err && err.message, String(stderr || '').slice(0, 300));
        return res.status(500).type('html').send('<h2>预览生成失败，请稍后重试</h2>');
      }
      res.set('Cache-Control', 'no-store');
      res.type('html').send(stdout);
    });
  } catch (e) { res.status(500).type('html').send('预览失败'); }
});

// Static admin UI
app.get(OPS_ROUTE, (req, res) => res.sendFile('/opt/generic-cms/private/ops.html'));
app.use(express.static('/opt/generic-cms/public'));
app.get('*', (req, res) => res.sendFile('/opt/generic-cms/public/index.html'));

// ---- 定时任务：文章定时发布 + 每日自动备份 ----
function runBuildCmd() {
  const { exec } = require('child_process');
  return new Promise((resolve, reject) => {
    exec('/usr/bin/python3 /opt/generic-cms/build.py', { cwd: '/opt/generic-cms', timeout: 180000, maxBuffer: 10 * 1024 * 1024 }, (err, stdout) => err ? reject(err) : resolve(stdout));
  });
}
let _schedBusy = false;
async function runScheduledPublish() {
  if (_schedBusy) return;
  try {
    const due = db.prepare("SELECT * FROM articles WHERE status='scheduled' AND publish_at<>'' AND publish_at <= datetime('now','localtime')").all();
    if (!due.length) return;
    _schedBusy = true;
    for (const a of due) db.prepare("UPDATE articles SET status='published', published_at=datetime('now','localtime'), updated_at=datetime('now','localtime') WHERE id=?").run(a.id);
    await runBuildCmd();
    await syncCsKnowledge();
    console.log('scheduled published:', due.map(a => a.id).join(','));
  } catch (e) { console.error('scheduled publish:', e.message); }
  finally { _schedBusy = false; }
}
async function autoBackupTick() {
  try {
    const files = fs.readdirSync(BACKUP_DIR).filter(f => /^cms-.*\.db$/.test(f)).map(f => fs.statSync(path.join(BACKUP_DIR, f)).mtimeMs);
    const latest = files.length ? Math.max.apply(null, files) : 0;
    if (Date.now() - latest > 20 * 3600 * 1000) {
      const name = await createBackup('auto');
      console.log('auto backup created:', name);
    }
  } catch (e) { console.error('auto backup:', e.message); }
}
setInterval(() => { runScheduledPublish().catch(() => {}); }, 60000);
setInterval(() => { autoBackupTick().catch(() => {}); }, 30 * 60 * 1000);
setTimeout(() => { autoBackupTick().catch(() => {}); }, 15000);

app.listen(PORT, '0.0.0.0', () => console.log(`cms2 listening on ${PORT}`));
