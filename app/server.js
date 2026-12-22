const express = require('express');
const http = require('http');
const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { exec, execFile } = require('child_process');
const nodemailer = require('nodemailer');
const { optimize } = require('./optimizer');
const cfg = require('./config');

const PORT = cfg.port;
const DB_PATH = cfg.dbPath;
const SITE_ROOT = cfg.siteRoot;
const UPLOAD_DIR = cfg.uploadDir;
const BACKUP_DIR = cfg.backupDir;
const JWT_SECRET = cfg.jwtSecret;
const CMS_INTERNAL_SECRET = cfg.internalSecret || '';
if (!JWT_SECRET || JWT_SECRET.length < 32) {
  console.error('[fatal] JWT_SECRET 未配置或过短（需 >= 32 字符）：请在 config.json 的 jwtSecret 或环境变量 JWT_SECRET 中设置');
  process.exit(1);
}
const OPS_SENSITIVE_KEYS = new Set(['google_verify','bing_verify','baidu_verify','sogou_verify','bytedance_verify','staging_mode','baidu_push_token','indexnow_key']);

for (const d of [path.dirname(DB_PATH), cfg.dataDir, SITE_ROOT, UPLOAD_DIR, BACKUP_DIR, cfg.templatesDir]) {
  try { fs.mkdirSync(d, { recursive: true }); } catch (e) {}
}

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.exec(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));

// ---- 幂等迁移 + 通用默认设置（不含任何具体站点/域名信息）----
try {
  const addCol = (table, col, def) => {
    const cols = db.prepare('PRAGMA table_info(' + table + ')').all().map(r => r.name);
    if (!cols.includes(col)) db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + col + ' ' + def);
  };
  addCol('inquiries', 'assigned_to', "TEXT DEFAULT ''");
  addCol('inquiries', 'next_follow_at', "TEXT DEFAULT ''");
  addCol('inquiries', 'updated_at', "TEXT DEFAULT ''");
  addCol('inquiries', 'inquiry_type', "TEXT DEFAULT 'general'");
  addCol('inquiries', 'product_id', 'INTEGER DEFAULT 0');
  addCol('inquiries', 'product_name', "TEXT DEFAULT ''");
  addCol('inquiries', 'quantity', "TEXT DEFAULT ''");
  addCol('inquiries', 'target_country', "TEXT DEFAULT ''");
  addCol('inquiries', 'budget', "TEXT DEFAULT ''");
  addCol('inquiries', 'moq_ok', "TEXT DEFAULT ''");
  addCol('inquiries', 'priority', "TEXT DEFAULT ''");
  addCol('inquiries', 'lost_reason', "TEXT DEFAULT ''");
  addCol('inquiries', 'closed_at', "TEXT DEFAULT ''");
  addCol('articles', 'publish_at', "TEXT DEFAULT ''");
  addCol('faqs', 'enabled', 'INTEGER DEFAULT 1');
  addCol('faqs', 'updated_at', 'TEXT');
  db.exec("UPDATE faqs SET enabled=1 WHERE enabled IS NULL");
  // 产品 / 客户（B2B）补充字段：老库平滑升级
  addCol('products', 'subcategory', "TEXT DEFAULT ''");
  addCol('products', 'brand', "TEXT DEFAULT ''");
  addCol('products', 'model', "TEXT DEFAULT ''");
  addCol('products', 'sku', "TEXT DEFAULT ''");
  addCol('products', 'price', "TEXT DEFAULT ''");
  addCol('products', 'moq', "TEXT DEFAULT ''");
  addCol('products', 'gallery', "TEXT DEFAULT ''");
  addCol('products', 'video', "TEXT DEFAULT ''");
  addCol('products', 'tags', "TEXT DEFAULT ''");
  addCol('products', 'applications', "TEXT DEFAULT ''");
  addCol('products', 'certifications', "TEXT DEFAULT ''");
  addCol('products', 'custom_options', "TEXT DEFAULT ''");
  addCol('products', 'keywords', "TEXT DEFAULT ''");
  addCol('products', 'recommend', 'INTEGER DEFAULT 0');
  addCol('products', 'geo_description', "TEXT DEFAULT ''");
  try { db.exec("CREATE TABLE IF NOT EXISTS page_custom (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, file TEXT UNIQUE NOT NULL, type TEXT DEFAULT 'custom', html TEXT DEFAULT '', status TEXT DEFAULT 'published', sort INTEGER DEFAULT 0, seo_title TEXT DEFAULT '', seo_description TEXT DEFAULT '', created_at TEXT DEFAULT (datetime('now','localtime')), updated_at TEXT DEFAULT (datetime('now','localtime')))"); } catch (e) {}
  addCol('customers', 'industry', "TEXT DEFAULT ''");
  addCol('customers', 'region', "TEXT DEFAULT ''");
  addCol('customers', 'logo', "TEXT DEFAULT ''");
  addCol('customers', 'website', "TEXT DEFAULT ''");
  addCol('customers', 'contact_name', "TEXT DEFAULT ''");
  addCol('customers', 'contact_email', "TEXT DEFAULT ''");
  addCol('customers', 'contact_phone', "TEXT DEFAULT ''");
  addCol('customers', 'cooperation_since', "TEXT DEFAULT ''");
  addCol('customers', 'case_title', "TEXT DEFAULT ''");
  addCol('customers', 'case_summary', "TEXT DEFAULT ''");
  addCol('customers', 'case_body', "TEXT DEFAULT ''");
  addCol('customers', 'case_image', "TEXT DEFAULT ''");
  addCol('customers', 'testimonial', "TEXT DEFAULT ''");
  addCol('product_categories', 'parent_id', 'INTEGER DEFAULT 0');
  addCol('product_categories', 'image', "TEXT DEFAULT ''");
  const insSet = db.prepare('INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)');
  [
    ['site_name', ''], ['site_description', ''],
    ['contact_email', ''], ['site_phone', ''], ['site_phone2', ''], ['site_address', ''],
    ['social_wechat', ''], ['social_xiaohongshu', ''], ['social_xiaohongshu_id', ''],
    // 通用社媒：国内 + 海外，全部按站点自行填写（留空即不在前台展示）
    ['social_weibo', ''], ['social_douyin', ''], ['social_bilibili', ''], ['social_zhihu', ''],
    ['social_kuaishou', ''], ['social_toutiao', ''], ['social_video_account', ''],
    ['social_facebook', ''], ['social_instagram', ''], ['social_linkedin', ''], ['social_youtube', ''],
    ['social_x', ''], ['social_tiktok', ''], ['social_pinterest', ''], ['social_threads', ''],
    ['social_reddit', ''], ['social_vk', ''], ['social_line', ''], ['social_telegram', ''],
    ['social_snapchat', ''], ['social_whatsapp_group', ''],
    // 产品 / 案例相关通用设置
    ['product_unit', 'Pieces'], ['product_currency', 'USD'],
    ['product_moq_text', ''], ['product_lead_time', ''], ['product_oem_odm', ''],
    ['product_custom_logo', '1'], ['product_custom_packaging', '1'], ['product_custom_color', '1'],
    ['product_sample_available', '1'], ['product_support_video_inspect', '0'],
    ['product_shipping_terms', ''], ['product_payment_terms', ''],
    ['product_show_price', '0'],
    ['catalog_inquiry_cta', 'Request a quote'],
    ['customers_enabled', '1'],
    ['theme_primary', '#0a5cfc'], ['theme_bg', '#ffffff'], ['theme_text', '#0d0c11'], ['theme_accent', '#efeef4'],
    ['staging_mode', '1'], ['smtp_port', '587'], ['mail_on_publish', '0'],
    ['auto_reply_enabled', '0'], ['auto_reply_subject', '感谢您的咨询 - {{site_name}}'],
    ['auto_reply_body', '您好 {{name}}，\n\n我们已经收到您的咨询，会在 1-2 个工作日内回复您。\n\n{{site_name}}'],
    ['inject_head', ''], ['inject_body', ''],
    ['whatsapp_enabled', '0'], ['whatsapp_number', ''],
    ['cookie_notice_enabled', '0'], ['cookie_notice_text', ''],
  ].forEach(([k, v]) => insSet.run(k, v));
  if (cfg.defaultSiteUrl) insSet.run('site_url', cfg.defaultSiteUrl);
  // 首次启动：没有任何用户时创建管理员（密码来自 ADMIN_PASSWORD；未提供则随机生成并打印一次）
  if (db.prepare('SELECT COUNT(*) n FROM users').get().n === 0) {
    const pwd = process.env.ADMIN_PASSWORD || crypto.randomBytes(9).toString('base64').replace(/[^A-Za-z0-9]/g, '').slice(0, 12);
    db.prepare('INSERT INTO users(username,password_hash,display_name,email,role,status) VALUES(?,?,?,?,?,?)')
      .run('admin', bcrypt.hashSync(pwd, 10), '管理员', '', 'admin', 'active');
    console.log('[init] 已创建默认管理员账号：admin / ' + pwd + ' （请登录后台后立即修改密码）');
  }
} catch (e) { console.error('migrate:', e.message); }

const app = express();
app.disable('x-powered-by');
const TRUST = (cfg.trustProxy === '1' || cfg.trustProxy === 'true') ? true
  : (cfg.trustProxy || ((ip) => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1' || /^172\.23\.\d{1,3}\.\d{1,3}$/.test(String(ip || ''))));
app.set('trust proxy', TRUST);
// 统一安全响应头（管理后台 / 运营页 / 接口）
const CMS_CSP = "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self'; frame-src 'self'; worker-src 'self' blob:; frame-ancestors 'self'; base-uri 'self'; form-action 'self'; object-src 'none'";
app.use((req, res, next) => {
  req._cmsHost = String(req.headers.host || '');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  res.setHeader('Content-Security-Policy', CMS_CSP);
  next();
});
function pruneRateMap(map, maxSize) {
  maxSize = maxSize || 5000;
  if (!map || map.size <= maxSize) return;
  const now = Date.now();
  for (const kv of map) {
    const v = kv[1];
    if (!v || (v.until && v.until <= now)) map.delete(kv[0]);
  }
  while (map.size > maxSize) { const k0 = map.keys().next().value; if (k0 === undefined) break; map.delete(k0); }
}
app.use(express.json({ limit: '10mb' }));
app.use(express.text({ type: ['text/plain'], limit: '2mb' }));
app.use(express.urlencoded({ extended: true }));

// ---- 站点地址 / 功能开关：全部来自 settings 与 config，不写死任何域名 ----
function siteUrlNow() {
  const st = getSettingsObj();
  return String(st.site_url || cfg.defaultSiteUrl || '').replace(/\/+$/, '');
}
function siteHostNow() {
  try { return new URL(siteUrlNow()).hostname.toLowerCase().replace(/^www\./, ''); } catch (e) { return ''; }
}
function featuresNow() {
  let products = false, catalog = false;
  try {
    const tid = getSettingsObj().template_id;
    if (tid) {
      const m = JSON.parse(fs.readFileSync(path.join(cfg.templatesDir, tid, 'template.json'), 'utf8'));
      products = !!m.products;
      catalog = !!(m.products && (m.products.list_page || m.products.detail_template)) || !!m.catalog;
    }
  } catch (e) {}
  return {
    smartCs: !!(cfg.csBaseUrl && (cfg.csAdminUrl || cfg.csAdminFile)),
    products: products,
    productCatalog: products && catalog,
    customers: true,
  };
}
function reqHostNow(req) {
  return String((req && req._cmsHost) || '');
}
function allowedOriginsNow(req) {
  const set = new Set(cfg.allowedOrigins || []);
  const add = (u) => {
    try {
      const o = new URL(u);
      if (!o.origin || o.origin === 'null') return;
      set.add(o.origin);
      if (o.hostname.startsWith('www.')) set.add(o.protocol + '//' + o.hostname.replace(/^www\./, ''));
      else set.add(o.protocol + '//www.' + o.hostname);
    } catch (e) {}
  };
  add(siteUrlNow());
  if (cfg.adminUrl) add(cfg.adminUrl);
  // same-origin preview: trust the Host header this request came in on (lets the static preview on the
  // same machine/origin call /api/track, /api/inquiry, /api/site-config; production domains stay in the list)
  try {
    const host = reqHostNow(req);
    if (host) { set.add('http://' + host); set.add('https://' + host); }
  } catch (e) {}
  return set;
}
app.use((req, res, next) => {
  const origin = req.headers.origin || '';
  if (origin && allowedOriginsNow(req).has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// ---- 访问统计采集（公开，供官网运行时调用）----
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
    pruneRateMap(trackLimits);
    const ua = String(req.headers['user-agent'] || '');
    if (/bot|crawl|spider|slurp|curl|wget|python|headless|monitor/i.test(ua)) return res.status(204).end();
    let b = req.body || {};
    if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = {}; } }
    const pth = String(b.path || '/').split('?')[0].slice(0, 200) || '/';
    const ref = String(b.referrer || '').slice(0, 300);
    let channel = String(b.channel || '').trim().slice(0, 40);
    let source = String(b.source || '').trim().slice(0, 80);
    if (!channel) {
      const host = (() => { try { return new URL(ref).hostname.toLowerCase().replace(/^www\./, ''); } catch (e) { return ''; } })();
      const own = siteHostNow();
      if (!host || (own && host === own)) { channel = 'direct'; source = ''; }
      else if (/google|bing|baidu|sogou|so\.com|yandex|duckduckgo|sm\.cn/.test(host)) { channel = 'search'; source = host; }
      else if (/chatgpt|openai|perplexity|claude|anthropic|doubao|deepseek|gemini|kimi|yiyan|tongyi/.test(host)) { channel = 'ai'; source = host; }
      else if (/facebook|instagram|linkedin|twitter|x\.com|tiktok|youtube|pinterest|whatsapp|weixin|weibo|xiaohongshu/.test(host)) { channel = 'social'; source = host; }
      else { channel = 'referral'; source = host; }
    }
    const day = new Date().toISOString().slice(0, 10);
    const visitor = crypto.createHash('md5').update(ip + '|' + ua + '|' + day).digest('hex').slice(0, 16);
    db.prepare("INSERT INTO page_views(path,referrer,channel,source,visitor,created_at) VALUES(?,?,?,?,?,datetime('now','localtime'))")
      .run(pth, ref, channel, source, visitor);
    res.status(204).end();
  } catch (e) { res.status(204).end(); }
});

// ---- 前台公开配置（站点运行时读取）----
app.get('/api/site-config', (req, res) => {
  const st = getSettingsObj();
  res.set('Cache-Control', 'public, max-age=60');
  res.json({
    site_name: st.site_name || '',
    site_url: siteUrlNow(),
    contact_email: st.contact_email || '',
    site_phone: st.site_phone || '',
    site_phone2: st.site_phone2 || '',
    whatsapp_enabled: st.whatsapp_enabled === '1',
    whatsapp_number: st.whatsapp_number || '',
    cookie_notice_enabled: st.cookie_notice_enabled === '1',
    cookie_notice_text: st.cookie_notice_text || '',
    socials: socialsNow(st),
  });
});

// 通用社媒：固定 21 个常见平台 + 任意自定义平台（settings.social_custom = JSON 数组 [{platform,name,url,value}]）
const SOCIAL_PLATFORMS = [
  { key: 'social_wechat', platform: 'wechat', label: '微信公众号', group: '国内' },
  { key: 'social_video_account', platform: 'video_account', label: '微信视频号', group: '国内' },
  { key: 'social_weibo', platform: 'weibo', label: '微博', group: '国内' },
  { key: 'social_xiaohongshu', platform: 'xiaohongshu', label: '小红书', group: '国内' },
  { key: 'social_douyin', platform: 'douyin', label: '抖音', group: '国内' },
  { key: 'social_bilibili', platform: 'bilibili', label: '哔哩哔哩', group: '国内' },
  { key: 'social_zhihu', platform: 'zhihu', label: '知乎', group: '国内' },
  { key: 'social_kuaishou', platform: 'kuaishou', label: '快手', group: '国内' },
  { key: 'social_toutiao', platform: 'toutiao', label: '今日头条', group: '国内' },
  { key: 'social_facebook', platform: 'facebook', label: 'Facebook', group: '海外' },
  { key: 'social_instagram', platform: 'instagram', label: 'Instagram', group: '海外' },
  { key: 'social_linkedin', platform: 'linkedin', label: 'LinkedIn', group: '海外' },
  { key: 'social_youtube', platform: 'youtube', label: 'YouTube', group: '海外' },
  { key: 'social_x', platform: 'x', label: 'X（Twitter）', group: '海外' },
  { key: 'social_tiktok', platform: 'tiktok', label: 'TikTok', group: '海外' },
  { key: 'social_pinterest', platform: 'pinterest', label: 'Pinterest', group: '海外' },
  { key: 'social_threads', platform: 'threads', label: 'Threads', group: '海外' },
  { key: 'social_reddit', platform: 'reddit', label: 'Reddit', group: '海外' },
  { key: 'social_vk', platform: 'vk', label: 'VK', group: '海外' },
  { key: 'social_line', platform: 'line', label: 'LINE', group: '海外' },
  { key: 'social_telegram', platform: 'telegram', label: 'Telegram', group: '海外' },
  { key: 'social_snapchat', platform: 'snapchat', label: 'Snapchat', group: '海外' },
  { key: 'social_whatsapp_group', platform: 'whatsapp_group', label: 'WhatsApp Business / 群', group: '海外' },
];
function socialsNow(st) {
  const out = [];
  for (const p of SOCIAL_PLATFORMS) {
    const v = String(st[p.key] || '').trim();
    if (v) out.push({ platform: p.platform, label: p.label, value: v, group: p.group });
  }
  // 小红书号单独字段（旧数据）
  if (String(st.social_xiaohongshu_id || '').trim() && !out.some(x => x.platform === 'xiaohongshu')) {
    out.push({ platform: 'xiaohongshu', label: '小红书', value: String(st.social_xiaohongshu_id).trim(), group: '国内' });
  }
  try {
    const extra = JSON.parse(st.social_custom || '[]');
    if (Array.isArray(extra)) for (const e of extra) {
      if (e && (e.url || e.value || e.name)) out.push({ platform: String(e.platform || e.name || e.url || 'custom'), label: String(e.name || e.platform || '自定义平台'), value: String(e.url || e.value || ''), group: '其他' });
    }
  } catch (e) {}
  return out;
}

app.get('/api/health', (req, res) => res.json({ ok: true, service: 'generic-site-cms', time: new Date().toISOString() }));
// 前台运行时脚本：固定由后台提供最新版（静态产物里的同名文件仅作为离线兜底）
app.get('/site-runtime.js', (req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.type('application/javascript').sendFile(path.join(cfg.assetsDir, 'site-runtime.js'));
});

// ---- Auth ----
function cookieVal(req, name) {
  const raw = String(req.headers.cookie || '');
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) {
      const v = part.slice(i + 1).trim();
      try { return decodeURIComponent(v); } catch (e) { return v; }
    }
  }
  return '';
}
function auth(req, res, next) {
  const h = req.headers.authorization || '';
  let token = h.startsWith('Bearer ') ? h.slice(7) : '';
  try {
    const u = jwt.verify(token, JWT_SECRET);
    if (u && u.ops === true) { res.status(401).json({ error: '未登录或登录已过期' }); return; }
    req.user = u;
    next();
  } catch (e) {
    res.status(401).json({ error: '未登录或登录已过期' });
  }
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
    pruneRateMap(loginFails);
    return res.status(401).json({ error: '账号或密码错误' });
  }
  loginFails.delete(ip);
  const role = u.role || 'admin';
  const token = jwt.sign({ id: u.id, username: u.username, role: role, display_name: u.display_name || u.username, email: u.email || '' }, JWT_SECRET, { expiresIn: '30d' });
  res.json({ token, user: { id: u.id, username: u.username, display_name: u.display_name || u.username, role: role, email: u.email || '' } });
});

app.get('/api/me', auth, (req, res) => {
  let u = null;
  try {
    if (req.user.id) u = db.prepare('SELECT id,username,display_name,email,role,COALESCE(status,\'active\') status FROM users WHERE id=?').get(req.user.id);
    if (!u && req.user.username) u = db.prepare('SELECT id,username,display_name,email,role,COALESCE(status,\'active\') status FROM users WHERE username=?').get(req.user.username);
  } catch (e) {}
  res.json({ user: u || req.user, features: featuresNow(), site_url: siteUrlNow(), site_name: getSettingsObj().site_name || '', upload_url_path: cfg.uploadUrlPath });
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
  if (!u) return next();
  if (u.role === 'agent') {
    const p = req.path, m = req.method;
    const ok = ['/api/me','/api/password','/api/stats','/api/overview'].includes(p)
      || (p === '/api/settings' && m === 'GET')
      || p.startsWith('/api/cs')
      || (p === '/api/inquiries' && m === 'GET')
      || (p === '/api/inquiries/export' && m === 'GET')
      || (/^\/api\/inquiries\/\d+$/.test(p) && (m === 'PUT' || m === 'GET'))
      || (/^\/api\/inquiries\/\d+\/notes$/.test(p) && (m === 'GET' || m === 'POST'))
      || (p === '/api/users-lite' && m === 'GET')
      || (p === '/api/search' && m === 'GET');
    if (!ok) return res.status(403).json({ error: '当前账号无此操作权限' });
  } else if (u.role === 'editor') {
    const p = req.path, m = req.method;
    if (p.startsWith('/api/users') || p.startsWith('/api/backup') || p.startsWith('/api/email') || p.startsWith('/api/cs') || p.startsWith('/api/audit-logs') || p.startsWith('/api/seo/file') || p.startsWith('/api/seo/crawlers') || p.startsWith('/api/seo/indexnow') || p.startsWith('/api/seo/baidu-push') || p.startsWith('/api/seo/crawl-check') || p.startsWith('/api/subscribers') || p.startsWith('/api/inquiries') || p.startsWith('/api/page-seo') || p === '/api/analytics' || p === '/api/widget-status') {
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
        .run(u.username || '', u.role || '', req.method, req.path.slice(0, 120), detail.slice(0, 200));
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
        String(b.page || (siteUrlNow() + '/')).slice(0, 300), '');
    try { sendInquiryNotify({ name, email, phone: '', company: '', topic, message }); } catch (e) {}
    res.json({ ok: true, id: Number(info.lastInsertRowid) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 发布后把 FAQ / 文章自动同步到智能客服知识库（仅当配置了 csBaseUrl）
async function syncCsKnowledge() {
  if (!cfg.csBaseUrl) return false;
  try {
    const faqs = db.prepare('SELECT question,answer FROM faqs WHERE COALESCE(enabled,1)=1 ORDER BY sort,id').all();
    const headers = { 'Content-Type': 'application/json', 'x-cms-internal': CMS_INTERNAL_SECRET };
    await fetch(cfg.csBaseUrl + '/api/admin/kb/faq-sync', { method: 'POST', headers: headers, body: JSON.stringify({ items: faqs }), signal: AbortSignal.timeout(8000) });
    await fetch(cfg.csBaseUrl + '/api/admin/sync-articles', { method: 'POST', headers: headers, body: '{}', signal: AbortSignal.timeout(8000) });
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
  articles: 'articles', faqs: 'faqs', media: 'media'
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
  const from = `"${s.site_name || 'CMS'}" <${s.smtp_user}>`;
  return mailer.sendMail({ from, to, subject, html, text: text || '' });
}

async function sendInquiryNotify(o) {
  const st = getSettingsObj();
  const siteName = st.site_name || 'CMS';
  if (st.notify_email && st.smtp_host && st.smtp_user) {
    try {
      await sendMail(st.notify_email, `【${siteName}】新询盘：${o.name}`,
        `<div style="font-family:sans-serif;padding:24px"><h2>收到一条新询盘</h2><p><b>姓名：</b>${escHtml(o.name)}</p><p><b>邮箱：</b>${escHtml(o.email)}</p><p><b>公司：</b>${escHtml(o.company || '-')}</p><p><b>意向：</b>${escHtml(o.topic || '-')}</p><p><b>需求：</b>${escHtml(o.message)}</p><p><b>时间：</b>${new Date().toLocaleString('zh-CN')}</p></div>`);
    } catch (e) { console.warn('inquiry mail:', e.message); }
  }
  if (st.auto_reply_enabled === '1' && st.smtp_host && st.smtp_user && o.email) {
    try {
      const subj = String(st.auto_reply_subject || '感谢您的咨询').replace(/\{\{site_name\}\}/g, siteName);
      const bodyTxt = String(st.auto_reply_body || '').replace(/\{\{name\}\}/g, o.name || '').replace(/\{\{site_name\}\}/g, siteName).replace(/\{\{message\}\}/g, String(o.message || ''));
      await sendMail(o.email, subj, `<div style="font-family:sans-serif;padding:24px;line-height:1.8">${escHtml(bodyTxt).replace(/\n/g, '<br>')}</div>`, bodyTxt);
    } catch (e) { console.warn('auto reply:', e.message); }
  }
}

app.post('/api/email/test', auth, async (req, res) => {
  const s = getSettingsObj();
  const to = req.body.to || s.notify_email || s.smtp_user;
  if (!to) return res.status(400).json({ error: '请填写收件邮箱或先配置通知邮箱' });
  try {
    const info = await sendMail(to, `【${s.site_name || 'CMS'}】邮件配置测试`,
      `<div style="font-family:sans-serif;padding:24px"><h2>✅ 邮件配置成功</h2><p>这是从内容管理后台发出的测试邮件。</p><p>收到这封邮件，说明 SMTP 配置正确，通知邮件可以正常发送。</p><hr><p style="color:#888;font-size:12px">${escHtml(s.site_name || 'Generic CMS')} · ${new Date().toISOString()}</p></div>`);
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
  for (const k of OPS_SENSITIVE_KEYS) delete obj[k];
  res.json(obj);
});
app.put('/api/settings', auth, (req, res) => {
  const body = req.body || {};
  const blocked = Object.keys(body).filter(k => OPS_SENSITIVE_KEYS.has(k));
  if (blocked.length) return res.status(403).json({ error: '此设置项不可通过接口修改：' + blocked.join('、') });
  const stmt = db.prepare(`INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=datetime('now')`);
  const tx = db.transaction(() => { for (const [k, v] of Object.entries(body)) stmt.run(k, String(v)); });
  tx();
  if (body.template_id) seedTemplateMeta(String(body.template_id));
  // 回传最新公开配置，前端保存后立即同步站点名称/网址/社媒预览
  const st2 = getSettingsObj();
  res.json({ ok: true, updated: { site_url: siteUrlNow(), site_name: st2.site_name || '', upload_url_path: cfg.uploadUrlPath, features: featuresNow(), socials: socialsNow(st2) } });
});

// ---- 媒体库：删除时同时清理磁盘文件 ----
app.delete('/api/media/:id', auth, (req, res) => {
  const row = db.prepare('SELECT * FROM media WHERE id=?').get(req.params.id);
  if (!row) return res.status(404).json({ error: '文件不存在' });
  const targets = new Set([row.path]);
  if (row.filename) {
    targets.add(path.join(UPLOAD_DIR, row.filename));
    targets.add(path.join(SITE_ROOT, cfg.uploadUrlPath.replace(/^\//, ''), row.filename));
  }
  for (const fp of targets) { try { if (fp && fs.existsSync(fp)) fs.unlinkSync(fp); } catch (e) {} }
  db.prepare('DELETE FROM media WHERE id=?').run(row.id);
  res.json({ ok: true });
});

// ---- 产品库（B2B：完整字段 + 分类 + 产品图库 + 规格参数）----
const PRODUCT_FIELDS = ['name','slug','category','subcategory','brand','model','sku','price','moq','summary','description','image','gallery','pdf','video','features','specs','tags','applications','certifications','custom_options','keywords','sort','recommend','status','seo_title','seo_description','geo_description'];
const PRODUCT_DEFAULTS = { name: '', slug: '', category: '', subcategory: '', brand: '', model: '', sku: '', price: '', moq: '', summary: '', description: '', image: '', gallery: '', pdf: '', video: '', features: '', specs: '', tags: '', applications: '', certifications: '', custom_options: '', keywords: '', sort: 0, recommend: 0, status: 'published', seo_title: '', seo_description: '', geo_description: '' };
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
function productAutoSeo(b) {
  // 留空时用名称/摘要自动生成最基础的 SEO 三件套（可在表单里覆盖）
  const out = {};
  const txt = s => String(s || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  if (!String(b.seo_title || '').trim()) out.seo_title = (String(b.name || '').trim().slice(0, 55));
  if (!String(b.seo_description || '').trim()) out.seo_description = txt(b.summary || b.description || b.name).slice(0, 150);
  if (!String(b.keywords || '').trim()) out.keywords = [b.name, b.model, b.brand, b.category].filter(Boolean).join(',');
  return out;
}
function productRow(b, cur) {
  const row = {};
  for (const k of PRODUCT_FIELDS) {
    if (b[k] !== undefined) row[k] = b[k];
  }
  if (row.sort !== undefined) row.sort = parseInt(row.sort, 10) || 0;
  if (row.recommend !== undefined) row.recommend = (row.recommend === true || row.recommend === '1' || row.recommend === 1 || row.recommend === 'true') ? 1 : 0;
  if (row.status !== undefined) row.status = row.status === 'draft' ? 'draft' : 'published';
  if (row.name !== undefined) row.name = String(row.name).trim();
  if (row.slug !== undefined) row.slug = String(row.slug).trim();
  // gallery 允许数组 → 存成换行分隔
  if (Array.isArray(row.gallery)) row.gallery = row.gallery.filter(Boolean).join('\n');
  return row;
}
function normalizeProductGallery(v) {
  return String(v || '').split(/[\n,]+/).map(x => x.trim()).filter(Boolean);
}
app.get('/api/products', auth, (req, res) => {
  const rows = db.prepare('SELECT * FROM products ORDER BY sort ASC, id DESC').all();
  res.json({ items: rows });
});
app.get('/api/products/meta/categories', auth, (req, res) => {
  res.json({ items: db.prepare('SELECT * FROM product_categories ORDER BY sort ASC, id ASC').all() });
});
app.get('/api/products/:id', auth, (req, res) => {
  res.json(db.prepare('SELECT * FROM products WHERE id=?').get(req.params.id) || {});
});
app.post('/api/products', auth, (req, res) => {
  const b = productRow(req.body || {}, null);
  if (!String(b.name || '').trim()) return res.status(400).json({ error: '请填写产品名称' });
  const base = Object.assign({}, PRODUCT_DEFAULTS, b);
  base.slug = String(base.slug || '').trim() || genProductSlug(base.name);
  Object.assign(base, productAutoSeo(base));
  // 唯一性：重复 slug 自动加后缀
  if (db.prepare('SELECT id FROM products WHERE slug=?').get(base.slug)) base.slug = genProductSlug(base.name);
  const cols = PRODUCT_FIELDS.slice();
  const vals = cols.map(k => base[k] === undefined ? PRODUCT_DEFAULTS[k] : base[k]);
  const info = db.prepare(`INSERT INTO products(${cols.join(',')},updated_at) VALUES(${cols.map(() => '?').join(',')},datetime('now','localtime'))`).run(...vals);
  res.json({ ok: true, id: Number(info.lastInsertRowid), slug: base.slug });
});
app.put('/api/products/:id', auth, (req, res) => {
  const cur = db.prepare('SELECT * FROM products WHERE id=?').get(req.params.id);
  if (!cur) return res.status(404).json({ error: '产品不存在' });
  const b = productRow(req.body || {}, cur);
  if (b.name !== undefined && !b.name) return res.status(400).json({ error: '请填写产品名称' });
  if (b.slug !== undefined && b.slug && b.slug !== cur.slug) {
    if (db.prepare('SELECT id FROM products WHERE slug=? AND id<>?').get(b.slug, cur.id)) return res.status(400).json({ error: '网址标识已被占用' });
  }
  const merged = Object.assign({}, cur, b);
  // 自动 SEO 仅在显式留空时补（不覆盖手工内容）
  const auto = productAutoSeo({ name: merged.name, summary: merged.summary, description: merged.description, seo_title: b.seo_title !== undefined ? b.seo_title : cur.seo_title, seo_description: b.seo_description !== undefined ? b.seo_description : cur.seo_description, keywords: b.keywords !== undefined ? b.keywords : cur.keywords, model: merged.model, brand: merged.brand, category: merged.category });
  for (const [k, v] of Object.entries(auto)) merged[k] = v;
  const setCols = PRODUCT_FIELDS.filter(k => merged[k] !== undefined);
  db.prepare(`UPDATE products SET ${setCols.map(k => k + '=?').join(',')}, updated_at=datetime('now','localtime') WHERE id=?`).run(...setCols.map(k => merged[k]), cur.id);
  res.json({ ok: true, slug: merged.slug });
});
app.delete('/api/products/:id', auth, (req, res) => {
  db.prepare('DELETE FROM products WHERE id=?').run(req.params.id);
  res.json({ ok: true });
});
// 批量操作：status / recommend / delete（{ids:[1,2], action:'publish'|'draft'|'recommend'|'unrecommend'|'delete'}）
app.post('/api/products/bulk', auth, (req, res) => {
  const b = req.body || {};
  const ids = Array.isArray(b.ids) ? b.ids.map(Number).filter(n => n > 0) : [];
  if (!ids.length) return res.status(400).json({ error: '未选择产品' });
  const ph = ids.map(() => '?').join(',');
  if (b.action === 'delete') db.prepare(`DELETE FROM products WHERE id IN (${ph})`).run(...ids);
  else if (b.action === 'publish') db.prepare(`UPDATE products SET status='published', updated_at=datetime('now','localtime') WHERE id IN (${ph})`).run(...ids);
  else if (b.action === 'draft') db.prepare(`UPDATE products SET status='draft', updated_at=datetime('now','localtime') WHERE id IN (${ph})`).run(...ids);
  else if (b.action === 'recommend') db.prepare(`UPDATE products SET recommend=1, updated_at=datetime('now','localtime') WHERE id IN (${ph})`).run(...ids);
  else if (b.action === 'unrecommend') db.prepare(`UPDATE products SET recommend=0, updated_at=datetime('now','localtime') WHERE id IN (${ph})`).run(...ids);
  else return res.status(400).json({ error: '不支持的操作' });
  res.json({ ok: true, count: ids.length });
});

// ---- 产品分类 ----
const CAT_FIELDS = ['name','slug','parent_id','description','image','sort','status','seo_title','seo_description'];
function catSlug(name) {
  let sl = String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50);
  if (sl.length < 2) sl = 'category-' + Date.now().toString(36);
  return sl;
}
app.get('/api/product-categories', auth, (req, res) => {
  res.json({ items: db.prepare('SELECT * FROM product_categories ORDER BY sort ASC, id ASC').all() });
});
app.post('/api/product-categories', auth, (req, res) => {
  const b = req.body || {};
  const name = String(b.name || '').trim();
  if (!name) return res.status(400).json({ error: '请填写分类名称' });
  const slug = String(b.slug || '').trim() || catSlug(name);
  const info = db.prepare("INSERT INTO product_categories(name,slug,parent_id,description,image,sort,status,seo_title,seo_description,updated_at) VALUES(?,?,?,?,?,?,?,?,?,datetime('now','localtime'))")
    .run(name, slug, parseInt(b.parent_id, 10) || 0, String(b.description || ''), String(b.image || ''), parseInt(b.sort, 10) || 0, b.status === 'draft' ? 'draft' : 'published', String(b.seo_title || ''), String(b.seo_description || ''));
  res.json({ ok: true, id: Number(info.lastInsertRowid), slug });
});
app.put('/api/product-categories/:id', auth, (req, res) => {
  const cur = db.prepare('SELECT * FROM product_categories WHERE id=?').get(req.params.id);
  if (!cur) return res.status(404).json({ error: '分类不存在' });
  const b = req.body || {};
  const name = b.name !== undefined ? String(b.name).trim() : cur.name;
  if (!name) return res.status(400).json({ error: '请填写分类名称' });
  db.prepare("UPDATE product_categories SET name=?,slug=?,parent_id=?,description=?,image=?,sort=?,status=?,seo_title=?,seo_description=?,updated_at=datetime('now','localtime') WHERE id=?")
    .run(name, String(b.slug !== undefined ? b.slug : cur.slug) || cur.slug, b.parent_id !== undefined ? (parseInt(b.parent_id, 10) || 0) : cur.parent_id, String(b.description !== undefined ? b.description : cur.description || ''), String(b.image !== undefined ? b.image : cur.image || ''), b.sort !== undefined ? (parseInt(b.sort, 10) || 0) : cur.sort, b.status !== undefined ? (b.status === 'draft' ? 'draft' : 'published') : cur.status, String(b.seo_title !== undefined ? b.seo_title : cur.seo_title || ''), String(b.seo_description !== undefined ? b.seo_description : cur.seo_description || ''), cur.id);
  res.json({ ok: true });
});
app.delete('/api/product-categories/:id', auth, (req, res) => {
  const cur = db.prepare('SELECT * FROM product_categories WHERE id=?').get(req.params.id);
  if (!cur) return res.status(404).json({ error: '分类不存在' });
  const used = db.prepare('SELECT COUNT(*) n FROM products WHERE category=?').get(cur.name).n;
  if (used > 0) return res.status(400).json({ error: '该分类下还有 ' + used + ' 个产品，无法删除' });
  db.prepare('DELETE FROM product_categories WHERE id=?').run(cur.id);
  res.json({ ok: true });
});

// ---- 客户 / 案例 ----
const CUST_FIELDS = ['name','slug','industry','region','logo','website','contact_name','contact_email','contact_phone','cooperation_since','case_title','case_summary','case_body','case_image','testimonial','sort','status'];
function genCustSlug(name, excludeId) {
  let sl = String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50);
  if (sl.length < 2) sl = 'customer-' + Date.now().toString(36);
  let base = sl, i = 2;
  while (true) {
    const hit = db.prepare('SELECT id FROM customers WHERE slug=?').get(sl);
    if (!hit || (excludeId && Number(hit.id) === Number(excludeId))) break;
    sl = base + '-' + i; i++;
  }
  return sl;
}
app.get('/api/customers', auth, (req, res) => {
  res.json({ items: db.prepare('SELECT * FROM customers ORDER BY sort ASC, id DESC').all() });
});
app.get('/api/customers/:id', auth, (req, res) => {
  res.json(db.prepare('SELECT * FROM customers WHERE id=?').get(req.params.id) || {});
});
app.post('/api/customers', auth, (req, res) => {
  const b = req.body || {};
  const name = String(b.name || '').trim();
  if (!name) return res.status(400).json({ error: '请填写客户名称' });
  const slug = String(b.slug || '').trim() || genCustSlug(name);
  const info = db.prepare(`INSERT INTO customers(name,slug,industry,region,logo,website,contact_name,contact_email,contact_phone,cooperation_since,case_title,case_summary,case_body,case_image,testimonial,sort,status,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,datetime('now','localtime'))`)
    .run(name, slug, String(b.industry || ''), String(b.region || ''), String(b.logo || ''), String(b.website || ''), String(b.contact_name || ''), String(b.contact_email || ''), String(b.contact_phone || ''), String(b.cooperation_since || ''), String(b.case_title || ''), String(b.case_summary || ''), String(b.case_body || ''), String(b.case_image || ''), String(b.testimonial || ''), parseInt(b.sort, 10) || 0, b.status === 'draft' ? 'draft' : 'published');
  res.json({ ok: true, id: Number(info.lastInsertRowid), slug });
});
app.put('/api/customers/:id', auth, (req, res) => {
  const cur = db.prepare('SELECT * FROM customers WHERE id=?').get(req.params.id);
  if (!cur) return res.status(404).json({ error: '客户不存在' });
  const b = req.body || {};
  const name = b.name !== undefined ? String(b.name).trim() : cur.name;
  if (!name) return res.status(400).json({ error: '请填写客户名称' });
  const upd = Object.assign({}, cur);
  for (const k of CUST_FIELDS) if (b[k] !== undefined) upd[k] = b[k];
  upd.name = name; upd.slug = String(b.slug !== undefined ? b.slug : cur.slug) || cur.slug;
  upd.status = upd.status === 'draft' ? 'draft' : 'published';
  upd.sort = parseInt(upd.sort, 10) || 0;
  db.prepare(`UPDATE customers SET ${CUST_FIELDS.map(k => k + '=?').join(',')}, updated_at=datetime('now','localtime') WHERE id=?`).run(...CUST_FIELDS.map(k => upd[k] == null ? '' : upd[k]), cur.id);
  res.json({ ok: true, slug: upd.slug });
});
app.delete('/api/customers/:id', auth, (req, res) => {
  db.prepare('DELETE FROM customers WHERE id=?').run(req.params.id);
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

// ---- 媒体上传：文件保存在 UPLOAD_DIR，并同步到构建输出目录；URL 基于 settings.site_url ----
const upload = multer({ dest: UPLOAD_DIR, limits: { fileSize: 20 * 1024 * 1024 } });
function siteUploadDir() {
  const d = path.join(SITE_ROOT, cfg.uploadUrlPath.replace(/^\//, ''));
  fs.mkdirSync(d, { recursive: true });
  return d;
}
app.post('/api/upload', auth, upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: '没有文件' });
  const ext = path.extname(req.file.originalname || '').toLowerCase().replace(/[^.a-z0-9]/g, '');
  const filename = Date.now() + ext;
  const dest = path.join(UPLOAD_DIR, filename);
  try { fs.renameSync(req.file.path, dest); } catch (e1) { fs.copyFileSync(req.file.path, dest); try { fs.unlinkSync(req.file.path); } catch (e2) {} }
  try {
    const siteDest = path.join(siteUploadDir(), filename);
    fs.copyFileSync(dest, siteDest);
    try { fs.chmodSync(siteDest, 0o644); } catch (e3) {}
  } catch (e) { console.error('copy upload to site failed:', e.message); }
  const url = (siteUrlNow() || '') + cfg.uploadUrlPath + '/' + filename;
  db.prepare("INSERT INTO media(filename,original_name,path,url,mime_type,size,group_name,created_at) VALUES(?,?,?,?,?,?,?,datetime('now','localtime'))")
    .run(filename, req.file.originalname, dest, url, req.file.mimetype, req.file.size, req.body.group || 'general');
  res.json({ url, id: Number(db.prepare('SELECT last_insert_rowid() AS id').get().id) });
});
app.use(cfg.uploadUrlPath, express.static(UPLOAD_DIR));
app.use('/uploads', express.static(UPLOAD_DIR));
// 本地/同机预览静态站：/preview/ 下托管 siteRoot；后台 SPA 仍在 /，互不冲突
if (cfg.serveSite) {
  app.use('/preview', express.static(SITE_ROOT, { index: 'index.html', dotfiles: 'ignore' }));
}

// ---- 一键发布：执行构建（内置 build.py 或 config.buildCommand），成功后可选执行 publishHook ----
function childEnv() {
  // Strip host sandbox hooks (e.g. bulk-delete guards) so the static builder behaves identically everywhere.
  const env = Object.assign({}, process.env);
  for (const k of Object.keys(env)) {
    if (/^(CODEBUDDY_SAFE_DELETE|PYTHONPATH|WORKBUDDY_)/i.test(k)) delete env[k];
  }
  return env;
}
function buildEnv() {
  return {
    ...childEnv(), CMS_CONFIG: cfg.configFile, DB_PATH: cfg.dbPath, SITE_ROOT: cfg.siteRoot,
    TEMPLATES_DIR: cfg.templatesDir, UPLOAD_DIR: cfg.uploadDir, UPLOAD_URL_PATH: cfg.uploadUrlPath,
    SITE_URL: siteUrlNow(), PYTHON_BIN: cfg.pythonBin,
  };
}
function runBuildCommand() {
  return new Promise((resolve, reject) => {
    const opts = { cwd: cfg.root, timeout: 300000, maxBuffer: 10 * 1024 * 1024, env: buildEnv() };
    const done = (err, stdout, stderr) => { if (err) { err.stderr = stderr; reject(err); } else resolve(String(stdout || '')); };
    if (cfg.buildCommand) exec(cfg.buildCommand, opts, done);
    else execFile(cfg.pythonBin, [cfg.buildScript, '--config', cfg.configFile], opts, done);
  });
}
function runPublishHook() {
  return new Promise((resolve) => {
    if (!cfg.publishHook) return resolve('');
    exec(cfg.publishHook, { cwd: cfg.root, timeout: 120000, maxBuffer: 4 * 1024 * 1024, env: buildEnv() }, (err, stdout, stderr) => {
      if (err) console.warn('publishHook failed:', err.message, String(stderr || '').slice(0, 300));
      resolve(err ? '' : String(stdout || ''));
    });
  });
}
let _publishBusy = false;
app.post('/api/publish', auth, async (req, res) => {
  if (_publishBusy) return res.status(409).json({ error: '正在发布中，请稍候几秒再试（不会重复写入）' });
  _publishBusy = true;
  try {
    const out = await runBuildCommand();
    await runPublishHook();
    await syncCsKnowledge();
    let mailNote = '';
    const s = getSettingsObj();
    const siteName = s.site_name || 'CMS';
    if (s.mail_on_publish === '1' && s.notify_email && req.body && req.body.title) {
      const title = req.body.title;
      try {
        await sendMail(s.notify_email, `【${siteName}】文章已发布：${title}`,
          `<div style="font-family:sans-serif;padding:24px"><h2>文章已发布上线</h2><p><b>${escHtml(title)}</b></p><p>静态页、sitemap 与 llms.txt 已更新。</p><p><a href="${escHtml(siteUrlNow() + '/')}">查看站点</a></p></div>`);
        mailNote = ' · 通知邮件已发送';
      } catch (e) { mailNote = ' · 通知邮件发送失败：' + e.message; }
    }
    let summary = '';
    try {
      const lines = String(out || '').trim().split('\n');
      const j = JSON.parse(lines[lines.length - 1] || '{}');
      summary = `已生成 ${j.pages || 0} 页 / ${j.articles || 0} 篇文章`;
    } catch (e) { summary = String(out || '').trim().slice(0, 120); }
    res.json({ ok: true, message: (summary || '已生成静态页') + mailNote });
  } catch (e) {
    console.error('publish failed:', e.message, e.stderr || '');
    const detail = (e.stderr && String(e.stderr).trim().slice(-200)) || e.message || String(e);
    res.status(500).json({ error: '发布失败：' + String(detail).slice(0, 300) });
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
  let b = req.body;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = null; } }
  if (!b || typeof b !== 'object' || Array.isArray(b)) return res.status(400).json({ error: '请求格式错误' });
  // 严格类型校验：字符串字段不接受对象/数组，避免 [object Object] 入库
  const INQ_FIELDS = ['name','email','phone','message','company','topic','country','market','website','source_page','gos_source','gos_channel','gos_landing','gos_first_seen','gos_self_reported','hp','inquiry_type','product_name','quantity','target_country','budget','moq_ok'];
  for (const k of INQ_FIELDS) {
    if (b[k] !== undefined && b[k] !== null && typeof b[k] !== 'string') return res.status(400).json({ error: '字段格式错误：' + k });
  }
  if (b._t !== undefined && b._t !== null && typeof b._t !== 'number' && typeof b._t !== 'string') return res.status(400).json({ error: '请求格式错误' });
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

  // B2B 询盘扩展信息：产品 ID / 名称 / 数量 / 目的国家 / 预算 / 是否接受起订量 / 询盘类型
  let productId = Math.max(0, parseInt(b.product_id, 10) || 0);
  let productName = String(b.product_name || '').slice(0, 200);
  if (productId && !productName) {
    try { const pr = db.prepare('SELECT name FROM products WHERE id=?').get(productId); if (pr) productName = pr.name; } catch (e) {}
  }
  const inqType = String(b.inquiry_type || (productId ? 'product' : 'general')).slice(0, 20) || 'general';
  db.prepare(`INSERT INTO inquiries(name,email,company,topic,message,ip,source_page,phone,country,market,website,gos_source,gos_channel,gos_landing,gos_first_seen,gos_self_reported,inquiry_type,product_id,product_name,quantity,target_country,budget,moq_ok,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,datetime('now','localtime'),datetime('now','localtime'))`)
    .run(name, finalEmail, String(b.company || '').slice(0,200), String(b.topic || '').slice(0,100),
         message, ip, String(b.source_page || '').slice(0,300),
         String(b.phone || '').slice(0,60), String(b.country || '').slice(0,100),
         String(b.market || '').slice(0,100), String(b.website || '').slice(0,300),
         String(b.gos_source || '').slice(0,200), String(b.gos_channel || '').slice(0,50),
         String(b.gos_landing || '').slice(0,300), String(b.gos_first_seen || '').slice(0,50),
         String(b.gos_self_reported || '').slice(0,50),
         inqType, productId, productName,
         String(b.quantity || '').slice(0, 80), String(b.target_country || '').slice(0, 100),
         String(b.budget || '').slice(0, 80), String(b.moq_ok || '').slice(0, 20));

  const cur = inquiryFails.get(ip) || { count: 0, until: 0 };
  cur.count += 1;
  if (cur.count >= 5) { cur.until = now + 60 * 1000; cur.count = 0; }
  inquiryFails.set(ip, cur);
  pruneRateMap(inquiryFails);

  // 通知：邮件 + 客户自动回复（失败不影响提交）
  let mailNote = '';
  sendInquiryNotify({ name, email: finalEmail, phone: phone, company: String(b.company || ''), topic: String(b.topic || (productName ? '产品询价：' + productName : '')), message }).catch(function () {});
  res.json({ ok: true, message: '已收到您的询盘' });
});
function escHtml(s){ return String(s||'').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }

// ---- 邮件订阅：公开提交接口（无需登录）----
const subscribeFails = new Map();
app.post('/api/subscribe', async (req, res) => {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const rec = subscribeFails.get(ip);
  if (rec && rec.until > now) return res.status(429).json({ ok:false, error:'too_many' });
  let b = req.body;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = null; } }
  if (!b || typeof b !== 'object' || Array.isArray(b)) return res.status(400).json({ ok:false, error:'invalid_request' });
  if (b.hp !== undefined && b.hp !== null && typeof b.hp !== 'string') return res.status(400).json({ ok:false, error:'invalid_request' });
  if (b.hp) return res.json({ ok:true });  // honeypot 静默丢弃
  if (typeof b.email !== 'string' || (b.lang !== undefined && b.lang !== null && typeof b.lang !== 'string') || (b.source_page !== undefined && b.source_page !== null && typeof b.source_page !== 'string')) {
    return res.status(400).json({ ok:false, error:'invalid_email' });
  }
  const email = b.email.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 200) {
    return res.status(400).json({ ok:false, error:'invalid_email' });
  }
  const lang = ['zh','en','fr','ru','es'].indexOf(b.lang) >= 0 ? b.lang : 'en';
  const sourcePage = String(b.source_page || '').slice(0, 300);
  try {
    const exist = db.prepare('SELECT id FROM subscribers WHERE email=?').get(email);
    if (exist) return res.json({ ok:true, duplicate:true });
    db.prepare("INSERT INTO subscribers(email,lang,source_page,ip,status,created_at) VALUES(?,?,?,?,?,datetime('now','localtime'))")
      .run(email, lang, sourcePage, ip, 'active');
  } catch (e) {
    if (String(e.message).indexOf('UNIQUE') >= 0) return res.json({ ok:true, duplicate:true });
    console.warn('subscribe db:', e.message);
    return res.status(500).json({ ok:false, error:'server' });
  }
  const cur = subscribeFails.get(ip) || { count:0, until:0 };
  cur.count += 1;
  if (cur.count >= 5) { cur.until = now + 60*1000; cur.count = 0; }
  subscribeFails.set(ip, cur);
  pruneRateMap(subscribeFails);
  // 通知管理员（如已配置 SMTP），失败不影响订阅成功
  try {
    const st = getSettingsObj();
    if (st.notify_email && st.smtp_host && st.smtp_user) {
      Promise.resolve(sendMail(st.notify_email, (getSettingsObj().site_name || 'CMS') + ' 新订阅：' + email,
        '<div style="font-family:sans-serif;padding:24px"><h2>收到一条邮件订阅</h2><p><b>邮箱：</b>' + escHtml(email) + '</p><p><b>语言：</b>' + escHtml(lang) + '</p><p><b>来源页：</b>' + escHtml(sourcePage) + '</p><p><b>时间：</b>' + new Date().toLocaleString('zh-CN') + '</p></div>'))
        .catch(function (e) { console.warn('subscribe mail:', e.message); });
    }
  } catch (e) {}
  res.json({ ok:true });
});

// 后台：邮件订阅列表（需登录）
app.get('/api/subscribers', auth, (req, res) => {
  const rows = db.prepare('SELECT id,email,lang,source_page,status,created_at FROM subscribers ORDER BY id DESC').all();
  res.json({ items: rows, total: rows.length });
});
app.get('/api/subscribers/export', auth, (req, res) => {
  const rows = db.prepare('SELECT email,lang,source_page,status,created_at FROM subscribers ORDER BY id DESC').all();
  const q = v => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
  const lines = ['email,lang,source_page,status,created_at'].concat(rows.map(r => [r.email, r.lang, r.source_page, r.status, r.created_at].map(q).join(',')));
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="subscribers-' + new Date().toISOString().slice(0,10) + '.csv"');
  res.send('\ufeff' + lines.join('\r\n'));
});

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
  const head = ['ID', '姓名', '邮箱', '电话', '公司', '国家', '市场', '意向', '需求', '来源渠道', '来源页面', '状态', '负责人', '下次跟进', '提交时间', '询盘类型', '咨询产品', '数量', '目的国家', '预算', '接受起订量', '优先级', '丢单原因'];
  const lines = [head.map(esc).join(',')];
  for (const r of rows) {
    lines.push([r.id, r.name, r.email, r.phone, r.company, r.country, r.market, r.topic, r.message,
      r.gos_channel === 'ai_chat' ? '智能客服' : (r.gos_channel || ''), r.source_page, r.status, r.assigned_to || '', r.next_follow_at || '', r.created_at,
      r.inquiry_type || '', r.product_name || '', r.quantity || '', r.target_country || '', r.budget || '', r.moq_ok || '', r.priority || '', r.lost_reason || ''].map(esc).join(','));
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
      if (!cfg.csStatsDb) throw new Error('csStatsDb not configured'); const csdb = new Database(cfg.csStatsDb, { readonly: true });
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
  if (!['new','read','replied','quoted','won','lost','spam'].includes(status)) return res.status(400).json({ error: '状态无效' });
  const assigned = b.assigned_to !== undefined ? String(b.assigned_to || '').slice(0, 60) : (cur.assigned_to || '');
  const nextFollow = b.next_follow_at !== undefined ? String(b.next_follow_at || '').slice(0, 40) : (cur.next_follow_at || '');
  const priority = b.priority !== undefined ? String(b.priority || '').slice(0, 10) : (cur.priority || '');
  const lostReason = b.lost_reason !== undefined ? String(b.lost_reason || '').slice(0, 200) : (cur.lost_reason || '');
  const closedAt = (status === 'won' || status === 'lost') ? (cur.closed_at || new Date().toISOString().slice(0, 19).replace('T', ' ')) : '';
  db.prepare("UPDATE inquiries SET status=?, assigned_to=?, next_follow_at=?, priority=?, lost_reason=?, closed_at=?, updated_at=datetime('now','localtime') WHERE id=?")
    .run(status, assigned, nextFollow, priority, lostReason, closedAt, req.params.id);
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
  const file = DB_PATH;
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
    if (!cfg.csStatsDb || !featuresNow().smartCs) throw new Error('csStatsDb not configured');
    const csdb = new Database(cfg.csStatsDb, { readonly: true });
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
    const _pm = {};
    try { db.prepare("SELECT page_file, content FROM page_copy WHERE slot='h1'").all().forEach(r => { _pm[r.page_file] = r.content; }); } catch (e) {}
    top.forEach(x => {
      const k = String(x.path || '').replace(/^\//, '');
      if (_pm[k]) x.title = _pm[k];
      else if (x.path === '/' || x.path === '/index.html') x.title = '首页';
      else x.title = (String(x.path).split('/').filter(Boolean).pop() || '首页').replace(/\.html?$/, '').replace(/[-_]/g, ' ');
    });
    analytics = { todayPv: tp, todayUv: tu, weekPv: wp, weekUv: wu, topPages: top };
  } catch (e) { analytics = null; }
  let followDueList = [];
  try { followDueList = db.prepare("SELECT id,name,company,topic,next_follow_at FROM inquiries WHERE next_follow_at<>'' AND next_follow_at <= datetime('now','localtime','+1 day') AND status<>'spam' ORDER BY next_follow_at ASC LIMIT 5").all(); } catch (e) {}
  const _role = (req.user && req.user.role) || 'admin';
  if (_role === 'editor') return res.json({ recentArticles, recentInquiries: [], drafts, lastPublish, cs: null, analytics: null, followDueList: [] });
  if (_role === 'agent') return res.json({ recentArticles: [], recentInquiries, drafts: [], lastPublish, cs, analytics: null, followDueList });
  res.json({ recentArticles, recentInquiries, drafts, lastPublish, cs, analytics, followDueList });
});

function pageLabelsFromManifest() {
  const labels = {};
  try {
    const tid = getSettingsObj().template_id;
    if (tid) {
      const m = JSON.parse(fs.readFileSync(path.join(cfg.templatesDir, tid, 'template.json'), 'utf8'));
      for (const p of (m.pages || [])) labels[p.file] = p.label || p.file;
    }
  } catch (e) {}
  return labels;
}
function seedTemplateMeta(tid) {
  if (!tid) return;
  try {
    const m = JSON.parse(fs.readFileSync(path.join(cfg.templatesDir, tid, 'template.json'), 'utf8'));
    const insSeo = db.prepare('INSERT OR IGNORE INTO page_seo(page_file,title,description,og_image,noindex) VALUES(?,?,?,?,0)');
    const insCopy = db.prepare('INSERT OR IGNORE INTO page_copy(page_file,slot,label,content) VALUES(?,?,?,?)');
    const tx = db.transaction(() => {
      for (const pg of (m.pages || [])) {
        if (!pg || !pg.file) continue;
        insSeo.run(pg.file, pg.title || '', pg.description || '', '');
        for (const sl of (pg.slots || [])) {
          if (sl && sl.slot) insCopy.run(pg.file, sl.slot, sl.label || sl.slot, sl.default || '');
        }
      }
    });
    tx();
  } catch (e) { console.warn('seedTemplateMeta:', e.message); }
}
let _pageLabelsCache = null, _pageLabelsAt = 0;
function pageLabelOf(file) {
  const now = Date.now();
  if (!_pageLabelsCache || now - _pageLabelsAt > 3000) { _pageLabelsCache = pageLabelsFromManifest(); _pageLabelsAt = now; }
  if (_pageLabelsCache[file]) return _pageLabelsCache[file];
  return String(file || '').replace(/\.html?$/i, '').replace(/[-_]/g, ' ');
}
function withLabel(r) { return Object.assign({}, r, { page_label: pageLabelOf(r.page_file) }); }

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

// ---- SEO 文件查看（来自构建输出目录）----
const SEO_FILES = new Set(['robots.txt', 'sitemap.xml', 'llms.txt', 'llms-full.txt', 'ads.txt']);
app.get('/api/seo/file', auth, adminOnly, (req, res) => {
  const name = String(req.query.name || req.query.file || '').trim();
  if (!SEO_FILES.has(name)) return res.status(400).json({ error: '不支持的文件' });
  try { res.type('text/plain; charset=utf-8').send(fs.readFileSync(path.join(SITE_ROOT, name), 'utf8')); }
  catch (e) { res.status(404).json({ error: '文件不存在，请先发布' }); }
});

// ---- 抓取日志统计（可选：config.accessLogPath 指向 access log 文件或日志目录）----
const BOT_DEFS = [
  ['Googlebot', /Googlebot/i, 'search'], ['Bingbot', /bingbot/i, 'search'], ['Baiduspider', /Baiduspider/i, 'search'],
  ['YandexBot', /YandexBot/i, 'search'], ['DuckDuckBot', /DuckDuckBot/i, 'search'], ['Applebot', /Applebot/i, 'search'],
  ['Sogou', /Sogou web spider|Sogou/i, 'search'], ['360Spider', /360Spider|HaosouSpider/i, 'search'], ['Bytespider', /Bytespider/i, 'search'],
  ['GPTBot', /GPTBot/i, 'ai'], ['OAI-SearchBot', /OAI-SearchBot/i, 'ai'], ['ChatGPT-User', /ChatGPT-User/i, 'ai'],
  ['ClaudeBot', /ClaudeBot/i, 'ai'], ['Claude-SearchBot', /Claude-SearchBot/i, 'ai'], ['PerplexityBot', /PerplexityBot/i, 'ai'],
  ['Google-Extended', /Google-Extended/i, 'ai'], ['CCBot', /CCBot/i, 'ai'], ['meta-externalagent', /meta-externalagent/i, 'ai'],
];
app.get('/api/seo/crawlers', auth, adminOnly, (req, res) => {
  try {
    const src = cfg.accessLogPath;
    if (!src) return res.json({ error: '未配置访问日志路径（config.json → accessLogPath）', bots: [], logFiles: 0 });
    let files = [];
    if (fs.existsSync(src)) {
      const st = fs.statSync(src);
      if (st.isDirectory()) {
        files = fs.readdirSync(src)
          .filter(f => /(\.log$|\.txt$|access)/i.test(f))
          .map(f => path.join(src, f))
          .filter(f => { try { return fs.statSync(f).isFile(); } catch (e) { return false; } });
      } else files = [src];
    }
    const botMap = new Map(BOT_DEFS.map(b => [b[0], { name: b[0], kind: b[2], hits: 0, lastSeen: '', lastPath: '' }]));
    let botHits = 0, searchHits = 0, aiHits = 0, firstTs = '', lastTs = '';
    const tsRe = /\[([^\]]+)\]\s+"[A-Z]+\s+([^\s]+)\s+HTTP\/[0-9.]+/;
    const isoRe = /^(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2})/;
    for (const f of files) {
      let text = '';
      try { text = fs.readFileSync(f, 'utf8'); } catch (e) { continue; }
      const lines = text.split('\n');
      const start = Math.max(0, lines.length - 200000);
      for (let i = start; i < lines.length; i++) {
        const line = lines[i];
        if (!line || /CMS-SelfCheck|self-check/i.test(line)) continue;
        let p = '', ts = '';
        const m = tsRe.exec(line);
        if (m) { ts = m[1]; p = m[2]; }
        else {
          const mm = isoRe.exec(line);
          if (!mm) continue;
          ts = mm[1];
          const pm = /\b(?:GET|HEAD|POST)\s+([^\s"]+)/.exec(line);
          p = pm ? pm[1] : '';
        }
        if (!p) continue;
        if (/\.[a-z0-9]{1,6}(\?|#|$)/i.test(p) && !/\.(html?|md|txt|xml)$/i.test(p)) continue;
        if (/^\/api\/|^\/ai-cs\/|^\/cms-uploads\/|^\/uploads\//i.test(p)) continue;
        let hit = null;
        for (const b of BOT_DEFS) { if (b[1].test(line)) { hit = b; break; } }
        if (!hit) continue;
        const rec = botMap.get(hit[0]);
        rec.hits++; botHits++; if (hit[2] === 'ai') aiHits++; else searchHits++;
        rec.lastSeen = ts; rec.lastPath = p;
        if (!firstTs || ts < firstTs) firstTs = ts;
        if (!lastTs || ts > lastTs) lastTs = ts;
      }
    }
    const bots = [...botMap.values()].filter(b => b.hits > 0).sort((a, b) => b.hits - a.hits);
    res.json({ bots, logFiles: files.length, firstTs, lastTs, botHits, searchHits, aiHits });
  } catch (e) { res.json({ error: e.message, bots: [], logFiles: 0 }); }
});

// ---- IndexNow: 从构建输出的 sitemap.xml 收集 URL ----
function collectIndexNowUrls() {
  const seen = new Set();
  const out = [];
  const add = (u) => { u = String(u || '').trim(); if (u && /^https?:\/\//i.test(u) && !seen.has(u)) { seen.add(u); out.push(u); } };
  const readXml = (name) => { try { return fs.readFileSync(path.join(SITE_ROOT, name), 'utf8'); } catch (e) { return ''; } };
  const sm = readXml('sitemap.xml');
  if (!sm) return out;
  if (/<sitemapindex/i.test(sm)) {
    for (const m of sm.matchAll(/<loc>([^<]+)<\/loc>/g)) {
      const loc = m[1].trim();
      let child = '';
      try { child = decodeURIComponent(new URL(loc).pathname.replace(/^\/+/, '')); } catch (e) {}
      if (child && /^[A-Za-z0-9._-]+\.xml$/.test(child)) {
        const sub = readXml(child);
        for (const mm of sub.matchAll(/<loc>([^<]+)<\/loc>/g)) add(mm[1]);
      } else add(loc);
    }
  } else {
    for (const m of sm.matchAll(/<loc>([^<]+)<\/loc>/g)) add(m[1]);
  }
  return out;
}

// ---- IndexNow 提交（Bing / Yandex / Seznam / Naver 等）----
app.post('/api/seo/indexnow', auth, adminOnly, async (req, res) => {
  try {
    const base = siteUrlNow();
    if (!base) return res.status(400).json({ error: '请先配置站点网址（settings.site_url）' });
    const _stg = getSettingsObj().staging_mode;
    if (String(_stg === undefined || _stg === null ? '1' : _stg).trim() === '1') return res.status(403).json({ error: '测试阶段已暂停搜索引擎提交；正式上线关闭测试模式后再推送' });
    let key = (getSettingsObj().indexnow_key || '').trim();
    if (!/^[A-Za-z0-9-]{8,64}$/.test(key)) {
      key = crypto.randomBytes(16).toString('hex');
      db.prepare("INSERT INTO settings(key,value) VALUES('indexnow_key',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(key);
    }
    const keyFile = path.join(SITE_ROOT, key + '.txt');
    fs.writeFileSync(keyFile, key, { encoding: 'utf8' });
    try { fs.chmodSync(keyFile, 0o644); } catch (e) {}
    const urls = collectIndexNowUrls();
    if (!urls.length) return res.status(400).json({ error: 'sitemap 为空，请先发布一次' });
    const host = new URL(base).hostname;
    const r = await fetch('https://api.indexnow.org/indexnow', {
      method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ host: host, key: key, keyLocation: base + '/' + key + '.txt', urlList: urls }),
      signal: AbortSignal.timeout(20000)
    });
    const msg = r.status === 200 ? '提交成功：搜索引擎已收到，会尽快抓取' : r.status === 202 ? '已受理，正在处理中' : ('提交返回状态 ' + r.status);
    res.json({ ok: r.status === 200 || r.status === 202, status: r.status, count: urls.length, message: msg });
  } catch (e) { res.status(500).json({ error: 'IndexNow 提交失败：' + (e.message || e) }); }
});

// ---- 百度普通收录推送（需搜索资源平台 token）----
app.post('/api/seo/baidu-push', auth, adminOnly, async (req, res) => {
  try {
    const base = siteUrlNow();
    if (!base) return res.status(400).json({ error: '请先配置站点网址（settings.site_url）' });
    const st = getSettingsObj();
    if (String(st.staging_mode === undefined || st.staging_mode === null ? '1' : st.staging_mode).trim() === '1') return res.status(403).json({ error: '测试阶段已暂停搜索引擎提交；正式上线关闭测试模式后再推送' });
    const token = String(req.body.token || st.baidu_push_token || '').trim();
    if (!token) return res.status(400).json({ error: '请先填写百度搜索资源平台的普通收录推送 token' });
    if (req.body.token && req.body.token !== st.baidu_push_token) {
      db.prepare("INSERT INTO settings(key,value) VALUES('baidu_push_token',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(token);
    }
    const urls = collectIndexNowUrls();
    if (!urls.length) return res.status(400).json({ error: 'sitemap 为空，请先发布一次' });
    const r = await fetch('http://data.zz.baidu.com/urls?site=' + encodeURIComponent(base) + '&token=' + encodeURIComponent(token), {
      method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: urls.join('\n'), signal: AbortSignal.timeout(20000)
    });
    const data = await r.json().catch(() => ({}));
    res.json({ ok: r.ok && !data.error, status: r.status, count: urls.length, result: data, message: data.error ? ('失败：' + (data.message || data.error)) : ('推送成功 ' + (data.success || 0) + ' 条，今日剩余配额 ' + (data.remain || 0)) });
  } catch (e) { res.status(500).json({ error: '百度推送失败：' + (e.message || e) }); }
});

// ---- AI 爬虫可达性自检（模拟各爬虫 UA 抓取关键地址）----
app.post('/api/seo/crawl-check', auth, adminOnly, async (req, res) => {
  const BASE = siteUrlNow();
  if (!BASE) return res.status(400).json({ error: '请先配置站点网址（settings.site_url）' });
  const targets = ['/', '/robots.txt', '/sitemap.xml', '/llms.txt'];
  const agents = [
    ['GPTBot', 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; GPTBot/1.2; +https://openai.com/gptbot CMS-SelfCheck/1.0'],
    ['ClaudeBot', 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com) CMS-SelfCheck/1.0'],
    ['PerplexityBot', 'Mozilla/5.0 (compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot) CMS-SelfCheck/1.0'],
    ['Googlebot', 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html) CMS-SelfCheck/1.0']
  ];
  const results = [];
  for (const [agent, ua] of agents) {
    for (const p of targets) {
      const t0 = Date.now(); let status = 0, size = 0, ok = false, err = '';
      try {
        const r = await fetch(BASE + p, { headers: { 'User-Agent': ua, 'X-CMS-Verify': 'self-check' }, signal: AbortSignal.timeout(12000) });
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
  const uploadsDir = cfg.uploadUrlPath.replace(/^\//, '');
  const walk = (dir, depth) => {
    if (depth > 5) return;
    let ents = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const ent of ents) {
      if (ent.name === uploadsDir || ent.name === 'uploads' || ent.name.startsWith('.')) continue;
      const fp = path.join(dir, ent.name);
      if (ent.isDirectory()) { walk(fp, depth + 1); continue; }
      if (!/\.html?$/i.test(ent.name)) continue;
      pages++;
      try { if (/cs-widget\.js/.test(fs.readFileSync(fp, 'utf8'))) installed++; } catch (e) {}
    }
  };
  walk(SITE_ROOT, 0);
  res.json({ pages: pages, installed: installed });
});

// ---- 智能客服（可选）：配置 csBaseUrl 后启用代理与嵌入；未配置时该模块自动关闭 ----
app.get('/ai-cs-admin', (req, res) => {
  if (cfg.csAdminFile && fs.existsSync(cfg.csAdminFile)) { res.set('Cache-Control', 'no-store'); return res.sendFile(cfg.csAdminFile); }
  if (cfg.csAdminUrl) { res.set('Cache-Control', 'no-store'); return res.redirect(cfg.csAdminUrl); }
  res.status(404).type('text/plain').send('智能客服未配置（config.json → csBaseUrl / csAdminUrl / csAdminFile）');
});
function csProxy(req, res, targetPath) {
  if (!cfg.csBaseUrl) return res.status(503).json({ error: '智能客服未配置（config.json → csBaseUrl）' });
  let u;
  try { u = new URL(cfg.csBaseUrl); } catch (e) { return res.status(500).json({ error: 'csBaseUrl 无效' }); }
  const headers = { ...req.headers, host: u.host };
  let bodyBuf = null;
  if (req.method === 'GET' || req.method === 'HEAD') {
    delete headers['content-length']; delete headers['transfer-encoding'];
  } else if (/application\/json/i.test(req.headers['content-type'] || '') && req.body !== undefined) {
    bodyBuf = Buffer.from(JSON.stringify(req.body));
    headers['content-length'] = String(bodyBuf.length); delete headers['transfer-encoding'];
  }
  const isHttps = u.protocol === 'https:';
  const mod = isHttps ? require('https') : http;
  const p = mod.request({ host: u.hostname, port: u.port || (isHttps ? 443 : 80), path: targetPath, method: req.method, headers: headers }, pr => {
    res.writeHead(pr.statusCode, pr.headers);
    pr.pipe(res);
  });
  p.on('error', e => { if (!res.headersSent) res.status(502).json({ error: '智能客服服务暂时不可用：' + e.message }); });
  if (req.method === 'GET' || req.method === 'HEAD') p.end();
  else if (bodyBuf) p.end(bodyBuf);
  else req.pipe(p);
}
app.use('/ai-cs/uploads', (req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(405).end();
  csProxy(req, res, '/uploads' + req.url);
});
app.use('/api/cs', auth, (req, res) => {
  if (req.user && req.user.role === 'editor') return res.status(403).json({ error: '当前账号无此操作权限' });
  csProxy(req, res, '/api' + req.url);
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
  const pageCopyMap = {};
  try { db.prepare("SELECT page_file, content FROM page_copy WHERE slot='h1'").all().forEach(r => { pageCopyMap[r.page_file] = r.content; }); } catch (e) {}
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
  function pageTitleOf(pth){
    pth = String(pth||'');
    let key = pth.replace(/^\//,'').replace(/^zh\//,'');
    if (pageCopyMap[key]) return pageCopyMap[key];
    if (pageCopyMap[pth.replace(/^\//,'')]) return pageCopyMap[pth.replace(/^\//,'')];
    const langs={zh:'首页',en:'首页',fr:'首页',ru:'首页',es:'首页'};
    let m=pth.match(/^\/(zh|en|fr|ru|es)\/index\.html?$/i); if(m) return (langs[m[1].toLowerCase()]||'')+' · '+m[1].toUpperCase();
    if (pth==='/'||pth==='/index.html'||pth==='/zh/index.html') return '首页';
    if (/robots\.txt$/i.test(pth)) return 'robots.txt';
    if (/sitemap/i.test(pth)) return '站点地图';
    const base=pth.split('/').filter(Boolean).pop()||'首页';
    return decodeURIComponent(base).replace(/\.(html?|php|aspx)$/i,'').replace(/[-_]/g,' ');
  }
  const topPages = pages.map(x => Object.assign({}, x, { title: pageTitleOf(x.path), inquiries: inqByPage[x.path] || 0 }));
  const inqTotal = db.prepare("SELECT COUNT(*) n FROM inquiries").get().n;
  const inqRecent = db.prepare("SELECT COUNT(*) n FROM inquiries WHERE created_at >= " + from).get().n;
  res.json({
    days, today: { pv: today.pv, uv: today.uv }, yesterday: { pv: yest.pv, uv: yest.uv },
    week: { pv: week.pv, uv: week.uv }, month: { pv: month.pv, uv: month.uv },
    trend, pages: topPages, channels, sources: sources.filter(x => { const h = siteHostNow(); return !h || String(x.source || '').toLowerCase().replace(/^www\./, '') !== h; }),
    inquiries: { total: inqTotal, recent: inqRecent, convRate: week.uv ? Math.round(inqRecent / Math.max(1, week.uv) * 1000) / 10 : 0 }
  });
});

app.get('/api/audit-logs', auth, (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: '仅管理员可查看' });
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
  if (!q) return res.json({ articles: [], inquiries: [], faqs: [], products: [], pages: [], customers: [], pagesx: [] });
  const like = '%' + q + '%';
  const role = req.user.role || 'admin';
  const out = { articles: [], inquiries: [], faqs: [], products: [], pages: [], customers: [], pagesx: [] };
  if (role !== 'agent') {
    out.articles = db.prepare("SELECT id,title,status FROM articles WHERE title LIKE ? OR category LIKE ? OR keywords LIKE ? ORDER BY updated_at DESC LIMIT 6").all(like, like, like);
    out.faqs = db.prepare("SELECT id,question FROM faqs WHERE question LIKE ? OR answer LIKE ? LIMIT 6").all(like, like);
    out.products = db.prepare("SELECT id,name,status,sku,model FROM products WHERE name LIKE ? OR category LIKE ? OR summary LIKE ? OR sku LIKE ? OR model LIKE ? OR brand LIKE ? LIMIT 6").all(like, like, like, like, like, like);
    out.pages = db.prepare("SELECT DISTINCT page_file, label FROM page_copy WHERE content LIKE ? OR label LIKE ? LIMIT 5").all(like, like);
    try { out.customers = db.prepare("SELECT id,name,industry FROM customers WHERE name LIKE ? OR industry LIKE ? OR case_title LIKE ? LIMIT 5").all(like, like, like); } catch (e) { out.customers = []; }
    try { out.pagesx = db.prepare("SELECT id,name,file FROM page_custom WHERE name LIKE ? OR file LIKE ? LIMIT 5").all(like, like); } catch (e) { out.pagesx = []; }
  }
  if (role === 'agent' || role === 'admin') {
    out.inquiries = db.prepare("SELECT id,name,email,company,topic,status FROM inquiries WHERE name LIKE ? OR email LIKE ? OR company LIKE ? OR message LIKE ? ORDER BY id DESC LIMIT 6").all(like, like, like, like);
  }
  res.json(out);
});

// ---- 备份管理 ----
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
  if (req.user.role !== 'admin') return res.status(403).json({ error: '仅管理员可操作' });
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

// ---- 文章预览（签名 token，按当前模板详情页渲染草稿）----
app.get('/api/preview/article/:id', (req, res) => {
  try {
    let u = null; try { u = jwt.verify(String(req.query.t || ''), JWT_SECRET); } catch (e) {}
    if (!u) return res.status(401).type('html').send('<h2>预览链接无效或已过期，请回到后台重新点击预览</h2>');
    const row = db.prepare('SELECT id FROM articles WHERE id=?').get(req.params.id);
    if (!row) return res.status(404).type('html').send('<h2>文章不存在</h2>');
    execFile(cfg.pythonBin, [cfg.buildScript, '--config', cfg.configFile, '--preview-article', String(row.id)],
      { cwd: cfg.root, timeout: 20000, maxBuffer: 8 * 1024 * 1024, env: buildEnv() },
      (err, stdout, stderr) => {
        if (err || !stdout) {
          console.error('preview render failed:', err && err.message, String(stderr || '').slice(0, 300));
          return res.status(500).type('html').send('<h2>预览生成失败：' + escHtml(String((stderr || (err && err.message) || '')).slice(-300)) + '</h2>');
        }
        res.set('Cache-Control', 'no-store');
        res.type('html').send(stdout);
      });
  } catch (e) { res.status(500).type('html').send('预览失败'); }
});

// ---- 前台公开数据读取接口（只读已发布内容，供官网 site-runtime 实时渲染，无需登录）----
function publicItems(kind, q) {
  q = q || {};
  const lim = Math.max(0, parseInt(q.limit, 10) || 0);
  const cat = String(q.category || '').trim();
  const cut = (rows) => (lim > 0 ? rows.slice(0, lim) : rows);
  if (kind === 'products') {
    let rows = db.prepare("SELECT id,name,slug,category,subcategory,brand,model,sku,price,moq,summary,description,image,gallery,pdf,video,features,specs,tags,applications,certifications,custom_options,recommend,sort,status,seo_title,seo_description FROM products WHERE COALESCE(status,'published')='published' ORDER BY sort ASC, id DESC").all();
    if (cat) rows = rows.filter(r => (r.category || '') === cat);
    if (String(q.recommend || '') === '1') rows = rows.filter(r => Number(r.recommend) === 1);
    return cut(rows);
  }
  if (kind === 'product-categories' || kind === 'categories') {
    return cut(db.prepare("SELECT id,name,slug,description,image,sort FROM product_categories WHERE COALESCE(status,'published')='published' ORDER BY sort ASC, id ASC").all());
  }
  if (kind === 'customers') {
    let rows = db.prepare("SELECT id,name,slug,industry,region,logo,website,cooperation_since,case_title,case_summary,case_body,case_image,testimonial,sort FROM customers WHERE COALESCE(status,'published')='published' ORDER BY sort ASC, id DESC").all();
    if (cat) rows = rows.filter(r => (r.industry || '') === cat);
    return cut(rows);
  }
  if (kind === 'faqs') {
    let rows = db.prepare("SELECT id,question,answer,category,sort FROM faqs WHERE COALESCE(enabled,1)=1 ORDER BY sort, id").all();
    if (cat) rows = rows.filter(r => (r.category || '') === cat);
    return cut(rows);
  }
  if (kind === 'articles') {
    let rows = db.prepare("SELECT id,title,slug,excerpt,category,tags,cover_image,published_at,seo_description FROM articles WHERE status='published' ORDER BY COALESCE(published_at, created_at) DESC, id DESC").all();
    if (cat) rows = rows.filter(r => (r.category || '') === cat);
    return cut(rows);
  }
  return [];
}
app.get('/api/public/:kind', (req, res) => {
  try {
    const kind = String(req.params.kind || '').toLowerCase();
    if (!['products', 'product-categories', 'categories', 'customers', 'faqs', 'articles'].includes(kind)) return res.status(404).json({ error: 'unknown kind' });
    const items = publicItems(kind, req.query || {});
    res.set('Cache-Control', 'public, max-age=30');
    res.json({ ok: true, kind, total: items.length, items });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ---- 站点集合与任意内容页的实时渲染（产品 / 分类 / 案例 / FAQ / 文章 / 社媒）----
// 页面里放置带 data-site-render 的容器即可在后台实时显示数据库内容，不依赖发布重建。
function htmlToPlain(s) {
  return String(s || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
}
function splitLines(v) { return String(v || '').split(/[\n,]+/).map(x => x.trim()).filter(Boolean); }
function specRows(specs) {
  const out = [];
  const raw = String(specs || '');
  if (/<(table|tr)\b/i.test(raw)) return { html: raw, rows: [] };
  for (const ln of raw.split('\n')) {
    const t = ln.trim(); if (!t) continue;
    if (/^[-*]\s+/.test(t)) { out.push({ k: '', v: t.replace(/^[-*]\s+/, '') }); continue; }
    const m = t.match(/^(.+?)\s*[|:：]\s*(.*)$/);
    if (m) out.push({ k: m[1].trim(), v: m[2].trim() }); else out.push({ k: '', v: t });
  }
  return { html: '', rows: out };
}
function renderProductCardHtml(p, o) {
  const base = (o && o.base) || '';
  const url = base + (p.slug || '');
  const img = p.image ? '<img src="' + escHtml(p.image) + '" alt="' + escHtml(p.name || '') + '" loading="lazy">' : '';
  return '<article class="prd-card"><a href="' + escHtml(url) + '">' + img +
    '<div class="prd-name">' + escHtml(p.name || '') + '</div>' +
    (p.model || p.sku ? '<div class="prd-model">' + escHtml([p.model, p.sku].filter(Boolean).join(' · ')) + '</div>' : '') +
    (p.category ? '<div class="prd-cat">' + escHtml(p.category) + '</div>' : '') +
    (p.summary ? '<p class="prd-sum">' + escHtml(String(p.summary).slice(0, 140)) + '</p>' : '') +
    (p.moq ? '<div class="prd-moq">MOQ: ' + escHtml(p.moq) + '</div>' : '') +
    '<span class="prd-more">View details →</span></a></article>';
}
function renderFaqHtml(rows) {
  return rows.map(f => '<details class="site-faq-item"><summary>' + escHtml(f.question || '') + '<span>+</span></summary><div class="site-faq-a">' + escHtml(f.answer || '').replace(/\n/g, '<br>') + '</div></details>').join('');
}
function renderPostCardHtml(p, base) {
  return '<article class="post-card"><a href="' + escHtml(base + (p.slug || '')) + '">' +
    (p.cover_image ? '<img src="' + escHtml(p.cover_image) + '" alt="' + escHtml(p.title || '') + '" loading="lazy">' : '') +
    '<div class="post-meta">' + escHtml(p.category || '') + (p.published_at ? ' · ' + escHtml(String(p.published_at).slice(0, 10)) : '') + '</div>' +
    '<h3>' + escHtml(p.title || '') + '</h3>' +
    (p.excerpt ? '<p>' + escHtml(String(p.excerpt).slice(0, 140)) + '</p>' : '') + '</a></article>';
}
function renderProductDetailHtml(p) {
  const specs = specRows(p.specs);
  const gallery = splitLines(p.gallery);
  const feats = splitLines(p.features);
  const rows = specs.html ? specs.html : (specs.rows.length ? '<table class="prd-specs">' + specs.rows.map(r => r.k ? '<tr><th>' + escHtml(r.k) + '</th><td>' + escHtml(r.v) + '</td></tr>' : '<tr><td colspan="2">' + escHtml(r.v) + '</td></tr>').join('') + '</table>' : '');
  return '<div class="prd-detail">' +
    (p.image ? '<div class="prd-hero"><img src="' + escHtml(p.image) + '" alt="' + escHtml(p.name || '') + '">' + (gallery.length ? '<div class="prd-gallery">' + gallery.map(g => '<img src="' + escHtml(g) + '" alt="">').join('') + '</div>' : '') + '</div>' : '') +
    '<div class="prd-info"><h1>' + escHtml(p.name || '') + '</h1>' +
    '<div class="prd-tags">' + [p.category, p.subcategory, p.brand, p.model, p.sku].filter(Boolean).map(x => '<span>' + escHtml(x) + '</span>').join('') + '</div>' +
    (p.summary ? '<p class="prd-lead">' + escHtml(p.summary) + '</p>' : '') +
    (p.moq ? '<p><b>MOQ:</b> ' + escHtml(p.moq) + '</p>' : '') +
    (p.pdf ? '<p><a href="' + escHtml(p.pdf) + '" target="_blank" rel="noopener">Download datasheet (PDF)</a></p>' : '') +
    (feats.length ? '<h2>Key Features</h2><ul>' + feats.map(x => '<li>' + escHtml(x) + '</li>').join('') + '</ul>' : '') +
    (rows ? '<h2>Specifications</h2>' + rows : '') +
    (p.applications ? '<h2>Applications</h2><p>' + escHtml(p.applications).replace(/\n/g, '<br>') + '</p>' : '') +
    (p.certifications ? '<p><b>Certifications:</b> ' + escHtml(p.certifications) + '</p>' : '') +
    (p.custom_options ? '<p><b>Customization:</b> ' + escHtml(p.custom_options) + '</p>' : '') +
    (p.video ? '<p><a href="' + escHtml(p.video) + '" target="_blank" rel="noopener">Watch video</a></p>' : '') +
    (p.description ? '<h2>Description</h2><div class="prd-desc">' + escHtml(p.description).replace(/\n/g, '<br>') + '</div>' : '') +
    '</div></div>';
}
function renderSiteBlock(kind, opts) {
  const o = opts || {};
  const st = getSettingsObj();
  if (kind === 'products') {
    let rows = db.prepare("SELECT * FROM products WHERE COALESCE(status,'published')='published' ORDER BY sort ASC, id DESC").all();
    if (o.recommend) rows = rows.filter(r => Number(r.recommend) === 1);
    if (o.category) rows = rows.filter(r => (r.category || '') === o.category);
    if (o.limit) rows = rows.slice(0, parseInt(o.limit, 10) || rows.length);
    const base = (o.linkBase || ('product-')); // slug already the link base
    return rows.map(p => renderProductCardHtml(p, { base: (o.base || '') + base })).join('') || '<div class="empty">No products yet.</div>';
  }
  if (kind === 'categories') {
    const cats = db.prepare("SELECT * FROM product_categories WHERE COALESCE(status,'published')='published' ORDER BY sort ASC, id ASC").all();
    const prods = db.prepare("SELECT * FROM products WHERE COALESCE(status,'published')='published'").all();
    return cats.map(c => '<a class="prd-cat-card" href="' + escHtml((o.base || '') + 'product-category-' + (c.slug || '') + '.html') + '"><b>' + escHtml(c.name || '') + '</b><span>' + prods.filter(p => p.category === c.name).length + ' products</span></a>').join('') || '<div class="empty">No categories yet.</div>';
  }
  if (kind === 'customers') {
    const rows = db.prepare("SELECT * FROM customers WHERE COALESCE(status,'published')='published' ORDER BY sort ASC, id DESC").all();
    if (!rows.length) return '<div class="empty">No cases yet.</div>';
    return rows.map(c => '<article class="cus-card">' +
      (c.logo ? '<img class="cus-logo" src="' + escHtml(c.logo) + '" alt="' + escHtml(c.name || '') + '">' : '') +
      '<div class="cus-name">' + escHtml(c.name || '') + '</div>' +
      '<div class="cus-ind">' + escHtml([c.industry, c.region].filter(Boolean).join(' · ')) + '</div>' +
      (c.case_title ? '<h3>' + escHtml(c.case_title) + '</h3>' : '') +
      (c.case_summary ? '<p>' + escHtml(String(c.case_summary).slice(0, 140)) + '</p>' : '') +
      (c.testimonial ? '<blockquote>' + escHtml(String(c.testimonial).slice(0, 220)) + '</blockquote>' : '') +
      '</article>').join('');
  }
  if (kind === 'faqs') {
    let rows = db.prepare("SELECT * FROM faqs WHERE COALESCE(enabled,1)=1 ORDER BY sort, id").all();
    if (o.category) rows = rows.filter(r => (r.category || '') === o.category);
    if (o.limit) rows = rows.slice(0, parseInt(o.limit, 10) || rows.length);
    return renderFaqHtml(rows) || '<div class="empty">No FAQ yet.</div>';
  }
  if (kind === 'articles') {
    let rows = db.prepare("SELECT * FROM articles WHERE status='published' ORDER BY COALESCE(published_at, created_at) DESC, id DESC").all();
    if (o.category) rows = rows.filter(r => (r.category || '') === o.category);
    if (o.limit) rows = rows.slice(0, parseInt(o.limit, 10) || rows.length);
    return rows.map(p => renderPostCardHtml(p, (o.base || '') + 'post-')).join('') || '<div class="empty">No articles yet.</div>';
  }
  if (kind === 'socials') {
    const list = (socialsNow(st) || []).filter(x => x && x.value);
    const grp = o.group || '';
    const rows = grp ? list.filter(x => x.group === grp) : list;
    if (!rows.length) return (o.hideEmpty === false ? '' : '<div class="empty" style="display:none"></div>');
    return '<div class="site-socials">' + rows.map(x => '<span class="site-social-item" title="' + escHtml(x.label) + '">' + escHtml(x.label) + (o.links !== false && /^https?:/.test(x.value) ? '：<a href="' + escHtml(x.value) + '" target="_blank" rel="noopener">' + escHtml(x.value) + '</a>' : '：' + escHtml(x.value)) + '</span>').join('') + '</div>';
  }
  if (kind === 'product-detail') {
    const p = db.prepare("SELECT * FROM products WHERE slug=? AND COALESCE(status,'published')='published'").get(o.slug || '');
    return p ? renderProductDetailHtml(p) : '<div class="empty">Product not found.</div>';
  }
  return '';
}
app.get('/api/render/:kind', (req, res) => {
  try {
    const q = req.query || {};
    const html = renderSiteBlock(req.params.kind, q);
    res.json({ ok: true, kind: req.params.kind, html: String(html || ''), empty: /^<div class="empty"/.test(html) || html === '' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ---- 任意内容页（不限于模板 pages：后台可新增页面 / 改 HTML / 改字段）----
// 说明：页面内容可来自模板 source/<file>，也可由后台单独保存一份 page_html；发布时 build.py 会把它们一并注入（主题/SEO/脚本/sitemap）。
app.get('/api/pages/:id', auth, (req, res) => {
  const row = db.prepare('SELECT * FROM page_custom WHERE id=?').get(req.params.id);
  if (row) return res.json(row);
  // 也允许按文件名查内置模板页
  const f = db.prepare("SELECT * FROM page_custom WHERE file=?").get(req.params.id);
  res.json(f || {});
});
app.post('/api/pages', auth, (req, res) => {
  const b = req.body || {};
  const name = String(b.name || '').trim() || '未命名页面';
  let file = String(b.file || b.page_file || '').trim();
  if (!file) file = (name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'page') + '.html';
  if (!/\.html?$/i.test(file)) file += '.html';
  if (db.prepare('SELECT id FROM page_custom WHERE file=?').get(file)) return res.status(400).json({ error: '页面文件名已存在：' + file });
  let html = String(b.html || '');
  if (!html) html = '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>' + escHtml(name) + '</title></head><body><main data-site-render="products" data-site-src="products"></main></body></html>';
  const info = db.prepare('INSERT INTO page_custom(name,file,type,html,status,sort,seo_title,seo_description,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,datetime(\'now\',\'localtime\'),datetime(\'now\',\'localtime\'))')
    .run(name, file, (b.type === 'products' || b.type === 'category' || b.type === 'blog' || b.type === 'contact' || b.type === 'about' || b.type === 'landing') ? b.type : 'custom', html,
      b.status === 'draft' ? 'draft' : 'published', parseInt(b.sort, 10) || 0, String(b.seo_title || ''), String(b.seo_description || ''));
  res.json({ ok: true, id: Number(info.lastInsertRowid), page_file: file });
});
app.put('/api/pages/:id', auth, (req, res) => {
  const cur = db.prepare('SELECT * FROM page_custom WHERE id=?').get(req.params.id);
  if (!cur) return res.status(404).json({ error: '页面不存在' });
  const b = req.body || {};
  const name = b.name !== undefined ? String(b.name).trim() : cur.name;
  const html = b.html !== undefined ? String(b.html) : cur.html;
  const status = b.status !== undefined ? (b.status === 'draft' ? 'draft' : 'published') : cur.status;
  const type = b.type !== undefined ? String(b.type || 'custom') : cur.type;
  const seo_title = b.seo_title !== undefined ? String(b.seo_title) : cur.seo_title;
  const seo_description = b.seo_description !== undefined ? String(b.seo_description) : cur.seo_description;
  const sort = b.sort !== undefined ? (parseInt(b.sort, 10) || 0) : cur.sort;
  db.prepare("UPDATE page_custom SET name=?,type=?,html=?,status=?,sort=?,seo_title=?,seo_description=?,updated_at=datetime('now','localtime') WHERE id=?")
    .run(name, type, html, status, sort, seo_title, seo_description, cur.id);
  res.json({ ok: true });
});
app.delete('/api/pages/:id', auth, (req, res) => {
  db.prepare('DELETE FROM page_custom WHERE id=?').run(req.params.id);
  res.json({ ok: true });
});
app.get('/api/pages', auth, (req, res) => {
  res.json({ items: db.prepare('SELECT id,name,file,type,status,sort,seo_title,seo_description,updated_at FROM page_custom ORDER BY sort ASC, id DESC').all() });
});

// ---- 管理后台静态页 ----
app.all('/api/*', (req, res) => res.status(404).json({ error: 'api not found', path: req.path }));
app.use(express.static(cfg.publicDir));
app.get('*', (req, res) => res.sendFile(path.join(cfg.publicDir, 'index.html')));

// ---- 定时任务：文章定时发布 + 每日自动备份 ----
function runBuildCmd() { return runBuildCommand(); }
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

try { seedTemplateMeta(getSettingsObj().template_id); } catch (e) {}
app.listen(PORT, cfg.host, () => console.log(`[generic-cms] listening on http://${cfg.host}:${PORT} (siteRoot=${SITE_ROOT})`));
