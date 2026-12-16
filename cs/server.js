/* 界外智能客服 · 服务端
 * 完全独立系统：不依赖 Chatwoot / jiewai-cs，自己的数据库、自己的 API、自己的后台。
 * 只共用 Cloudflare AI 网关端点（当作普通云端服务）。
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
  adminPassword: 'ChangeMe-CS-Admin',
  aiProxyUrl: 'https://jiewai-ai-proxy.zjy596437387.workers.dev',
  aiProxyToken: '',
  siteName: '界外出海 · 智能客服',
  contactEmail: 'hello@jiewai.cn'
};
let CFG = { ...DEFAULT_CFG };
if (fs.existsSync(CFG_PATH)) {
  try { CFG = { ...DEFAULT_CFG, ...JSON.parse(fs.readFileSync(CFG_PATH, 'utf8')) }; } catch (e) {}
} else {
  fs.writeFileSync(CFG_PATH, JSON.stringify(CFG, null, 2));
}
AI.configureAI(CFG.aiProxyUrl, CFG.aiProxyToken);
const CMS_JWT_SECRET = CFG.cmsJwtSecret || 'generic-cms-secret-2026';
const CMS_INTERNAL_SECRET = CFG.cmsInternalSecret || 'generic-cms-internal-2026';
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
  db.prepare("UPDATE conversations SET status='closed', close_reason=?, updated_at=? WHERE id=?").run(reason || '', nowISO(), id);
  try { db.prepare("INSERT INTO messages (conv_id,role,content,model) VALUES (?,?,?,?)").run(id, 'bot', '会话已结束（' + (reason || '超时自动关闭') + '）。如需继续咨询，请重新发送消息。', 'system'); } catch (e) {}
}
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
if (db.prepare('SELECT COUNT(*) n FROM users').get().n === 0) {
  db.prepare('INSERT INTO users (id,username,pass_hash,name,role,status) VALUES (?,?,?,?,?,?)')
    .run(uid('u'), 'admin', hashPassword(CFG.adminPassword), '系统管理员', 'admin', 'active');
}

// 种子 KB：从 jiewai-cs 复制的 21 条（作为初始内容，之后统一由文章同步维护）
const SEED_KB = [
  ['about', '界外出海是谁/你们是谁/公司介绍', '界外出海（界外出海技术有限公司）立足广西南宁，面向西南企业，依托广西陆海新通道优势，以跨境贸易服务和一体化关务为切入点。我们不只关注货物如何出海，更关注企业如何建立通往全球市场的能力。'],
  ['positioning', '你们做什么/主营业务/服务定位', '定位：从一票报关，做到整条出海路。以关务与贸易为起点，围绕企业经营目标把需要的能力一段段接上。四件事连起来做：关务与贸易、海外市场、跨境电商与数字化、专业配套。'],
  ['team', '团队经验/服务过多少企业/实力', '团队能力：外贸业务经验与技术交付能力同行，构建「外贸一体化 + AI 产业应用」双轮驱动。8+ 年外贸关务与跨境行业经验，12+ 年开发交付经验，累计服务 1,000+ 企业，合作专业机构 100+。'],
  ['customs', '关务/报关/单证/通关/物流/出口流程', '关务、贸易与物流：以报关代理及相关贸易服务为切入点。报关与单证：报关代理、贸易单证支持与专业资源对接；流程与订单协同：梳理业务流程、协调出口步骤与订单节点；物流与仓储：按货物属性与目的地匹配运输方式，对接仓储资源。'],
  ['modes', '0110/9610/9710/9810/通关模式', '四种通关模式：0110 一般贸易；9610 跨境电商直购进出口；9710 跨境电商 B2B 直接出口；9810 跨境电商出口海外仓。'],
  ['market', '海外市场/客户开发/获客/买家/市场研究', '海外市场开发：从市场信息走向客户机会。五步推进：1 了解产品；2 明确市场；3 筛选客户；4 建立联系；5 持续跟进。'],
  ['platforms', 'tiktok/facebook/instagram/youtube/社媒/平台分工', '四平台分工：社媒引流曝光，B2B 平台、独立站与展会承接信任及成交。TikTok 短视频展示产品场景；Facebook 图文直播建信任；Instagram 产品视觉；YouTube 长视频与 Shorts。'],
  ['ecommerce', '跨境电商/独立站/亚马逊/平台入驻/数字化', '跨境电商与数字化：让企业拥有更多出海入口。不同产品、业务基础和发展阶段适合不同路径，工具应服务于真实业务。'],
  ['support', '合规/结算/知识产权/法律/认证/财税/专业配套', '专业配套与资源协同：以服务需求对接为基础。出口合规与专业咨询、跨境结算相关服务、知识产权与法律服务，对接可信赖的专业服务资源。'],
  ['ai', 'ai/人工智能/智能体/自动化/数字化工具', 'AI 在实际业务里做什么：让 AI 成为业务的效率工具，处理信息、研究市场、组织内容、管理流程；真正需要判断的部分仍由业务人员核验。'],
  ['pricing', '报价/价格/多少钱/费用/收费/预算', '报价要看服务范围和阶段，我们不在客服里直接报价。说下您的产品和目标市场，我们会先判断该从哪一步开始，再谈合作。四块服务也可以拆开用。'],
  ['start', '第一次出口/从哪开始/刚起步/出口准备', '第一次做出口，先做三件事：1 理清产品、目标市场与现有资料；2 明确出口流程、关务与单证需要准备什么；3 我们列成清单，按先后顺序推进。'],
  ['process', '怎么合作/合作流程/推进节奏/周期/复盘', '合作推进按五步走：理解、研究、计划、执行、复盘。出口流程与资料类工作通常在几周内看到结果；市场开发和平台运营需要按季度看数据。'],
  ['faq1', '出口准备/需要的资料/产品参数/认证', '第一次做出口，先把产品、目标市场和现有资料理一遍：产品参数与认证、目标国家、已有客户或渠道。我们会列成一份清单，按先后顺序推进。'],
  ['faq2', '只做一项/单独做/拆开/可以只做一项吗', '可以。四块服务本来就是可以拆开用的，先解决最卡的那一段，后面需要再接下一段。报关、物流、市场开发可以只做一项。'],
  ['faq3', '独立站和b2b平台/先做哪个/平台选择', '独立站和 B2B 平台先做哪个，看客户结构。客户主要来自搜索和社媒、需要讲清产品差异的，独立站更合适；客户集中在批发市场、习惯在平台比价的，先把平台做起来更快。两者也可以分工。'],
  ['faq4', 'amazon/亚马逊/平台运营/选品/广告投放', '可以对接 Amazon 等平台运营、选品与广告投放的相关工作，也能处理独立站建设与内容。具体范围和目标在项目开始时一起定。'],
  ['faq5', 'ai做什么/人工智能/自动化/ai在实际业务里做什么', 'AI 做整理、检索和重复性内容：资料归口、市场信息汇总、多语言素材、流程记录。涉及判断、报价和对外承诺的部分，仍然由业务人员确认。'],
  ['faq6', '多久看到进展/合作怎么推进/启动周期/见效时间', '合作按理解、研究、计划、执行、复盘五步走。出口流程与资料类工作通常在几周内看到结果；市场开发和平台运营需要按季度看数据。'],
  ['evidence', '客户评价/案例/合作企业/效果/口碑', '合作企业评价（官网公开）：新能源设备企业出口负责人说「先弄清目标市场再谈渠道，比一上来就投广告省钱省时间」；跨境电商卖家美国站运营说「把亏损的款和赚钱的款分开看，预算才知道该往哪花」。'],
  ['contact', '联系方式/邮箱/电话/地址/办公城市/南宁', '界外出海 · 广西南宁。商务合作与项目咨询邮箱：hello@jiewai.cn。适合制造企业、外贸公司、跨境电商卖家。服务范围：西南企业出海、关务、市场、数字与 AI。']
];
const insertKb = db.prepare('INSERT OR IGNORE INTO kb (id,question,answer,source) VALUES (?,?,?,?)');
for (const [id, q, a] of SEED_KB) insertKb.run(id, q, a, 'seed-jiewai-cs-copy');

const app = express();
app.use(express.json({ limit: '8mb' }));
app.use(express.static(path.join(ROOT, 'public')));
// 附件存储与访问
const UPLOAD_DIR = path.join(ROOT, 'data/uploads');
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });
app.use('/uploads', express.static(UPLOAD_DIR));
const MAX_UPLOAD = 5 * 1024 * 1024; // 5MB
const ALLOW_EXT = new Set(['.png','.jpg','.jpeg','.gif','.webp','.pdf','.txt','.doc','.docx','.xls','.xlsx','.zip']);

// 上传附件：base64 → 本地文件（客户/客服通用）
app.post('/api/upload', (req, res) => {
  try {
    const { data, filename, mime } = req.body || {};
    if (!data || !filename) return res.status(400).json({ error: '缺少文件数据' });
    const buf = Buffer.from(String(data).replace(/^data:[^;]+;base64,/, ''), 'base64');
    if (!buf.length) return res.status(400).json({ error: '文件为空' });
    if (buf.length > MAX_UPLOAD) return res.status(413).json({ error: '文件不能超过 5MB' });
    const ext = path.extname(filename).toLowerCase();
    if (!ALLOW_EXT.has(ext)) return res.status(415).json({ error: '不支持的文件类型: ' + ext });
    const saved = uid('f') + ext;
    fs.writeFileSync(path.join(UPLOAD_DIR, saved), buf);
    res.json({ ok: true, url: '/uploads/' + saved, filename, mime: mime || '', size: buf.length });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 工具
function uid(prefix) { return prefix + '-' + crypto.randomBytes(8).toString('hex'); }
function nowISO() { return new Date().toISOString(); }
function getConv(id) { return db.prepare('SELECT * FROM conversations WHERE id=?').get(id); }
function createConv(body) {
  const id = uid('c');
  db.prepare(`INSERT INTO conversations (id,status,lang,visitor_id,page,lead_product,lead_market,lead_email)
              VALUES (?,?,?,?,?,?,?,?)`).run(id, 'bot', body.lang || 'zh', body.visitorId || uid('v'), body.page || '', body.product || '', body.market || '', body.email || '');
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

function kbArticles() {
  return db.prepare('SELECT question,answer FROM kb WHERE enabled=1').all();
}
function convMessages(convId) {
  return db.prepare('SELECT role,content FROM messages WHERE conv_id=? ORDER BY id DESC LIMIT 8').all(convId).reverse();
}

// ===== 前端 API =====
// 前端轮询：拉取会话新消息（after=最后一条消息id，只返回之后的）
app.get('/api/messages', (req, res) => {
  const convId = String(req.query.conversationId || '');
  const after = parseInt(req.query.after || '0', 10) || 0;
  if (!convId || !getConv(convId)) return res.json({ items: [] });
  const rows = db.prepare("SELECT id,role,content,at,attachment FROM messages WHERE conv_id=? AND id>? AND role!='note' ORDER BY id").all(convId, after);
  rows.forEach(r => { try { r.attachment = r.attachment ? JSON.parse(r.attachment) : null; } catch (e) { r.attachment = null; } });
  res.json({ items: rows });
});
// 公开配置：widget 动态读取（含外观设置）
app.get('/api/config', (req, res) => {
  const get = (k, d) => { try { const r = db.prepare('SELECT value FROM settings WHERE key=?').get(k); return r ? JSON.parse(r.value) : d; } catch (e) { return d; } };
  const w = get('widget', {});
  res.json({
    siteName: CFG.siteName, email: CFG.contactEmail,
    widget: {
      title: w.title || CFG.siteName,
      subtitle: w.subtitle || 'AI 助手在线 · 通常几分钟内回复',
      brand: w.brand || '界',
      color: w.color || '#153e5c',
      position: w.position || 'right',
      welcome: w.welcome || '',
      quick: w.quick || []
    }
  });
});

// 访客发消息/附件 → AI 回答
app.post('/api/chat', async (req, res) => {
  try {
    let conv = req.body.conversationId ? getConv(req.body.conversationId) : null;
    if (conv && conv.status === 'closed') conv = null; // 已结束的会话不再复用，自动开新会话
    if (!conv) conv = createConv(req.body);
    const text = String(req.body.message || '').trim();
    const att = req.body.attachment || null;
    const hasAtt = !!(att && att.url);
    if (!text && !hasAtt) return res.status(400).json({ error: '消息不能为空' });
    const extra = hasAtt ? { attachment: att } : null;

    // 转人工指令：直接转，不调 AI
    if (/^(转人工|人工客服|human)/i.test(text)) {
      addMsg(conv.id, 'user', text || '[图片]', extra);
      ensureLeadFromMessage(conv, text);
      db.prepare("UPDATE conversations SET status='needs_human', transfer_note=? WHERE id=?").run('访客主动转人工', conv.id);
      const reply = '好的，正在为您转接人工客服，请稍候。您也可以留下邮箱 ' + CFG.contactEmail + '，我们会尽快联系您。';
      const mid = addMsg(conv.id, 'bot', reply, { model: 'handoff' });
      return res.json({ conversationId: conv.id, reply, status: 'needs_human', lastMsgId: mid });
    }

    // 人工已接管的会话：AI 静默，消息只入库等人工回复
    if (conv.status === 'human_active') {
      addMsg(conv.id, 'user', text || '[图片]', extra);
      ensureLeadFromMessage(conv, text);
      const last = db.prepare('SELECT MAX(id) m FROM messages WHERE conv_id=?').get(conv.id).m;
      return res.json({ conversationId: conv.id, reply: null, status: 'human_active', lastMsgId: last });
    }

    // 只发图片/附件（无文字）：AI 看不懂，直接转人工
    if (hasAtt && !text) {
      addMsg(conv.id, 'user', '[图片/附件]', extra);
      ensureLeadFromMessage(conv, text);
      db.prepare("UPDATE conversations SET status='needs_human', transfer_note=? WHERE id=?").run('客户发送附件，需人工查看', conv.id);
      const reply = '收到您的图片/附件了，正在为您转接人工客服查看，请稍候。';
      const mid = addMsg(conv.id, 'bot', reply, { model: 'handoff' });
      return res.json({ conversationId: conv.id, reply, status: 'needs_human', lastMsgId: mid });
    }

    addMsg(conv.id, 'user', text, extra);
    ensureLeadFromMessage(conv, text);
    const history = convMessages(conv.id).slice(0, -1);
    const result = await AI.aiAnswer(text, history, kbArticles(), conv.lang);
    const mid = addMsg(conv.id, 'bot', result.reply, result);

    let status = conv.status;
    if (result.needHuman || result.outOfScope) status = 'needs_human';
    db.prepare('UPDATE conversations SET status=? WHERE id=?').run(status, conv.id);

    res.json({ conversationId: conv.id, reply: result.reply, status, lang: result.lang, model: result.model, lastMsgId: mid });
  } catch (e) {
    console.error('[chat error]', e.message);
    res.status(500).json({ error: '服务暂时不可用，请稍后再试或转人工' });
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
function reqIp(req) { return (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || ''; }
function audit(req, action, detail) {
  try {
    db.prepare('INSERT INTO audit_log (user,user_name,action,detail,ip) VALUES (?,?,?,?,?)')
      .run(req.user ? req.user.username : '', req.user ? (req.user.name || '') : '', action, detail || '', reqIp(req));
  } catch (e) {}
}
// 登录：用户名 + 密码
app.post('/api/admin/login', (req, res) => {
  const username = String(req.body.username || '').trim().toLowerCase();
  const pw = String(req.body.password || '');
  const u = db.prepare('SELECT * FROM users WHERE username=?').get(username);
  const ok = u && u.status === 'active' && verifyPassword(pw, u.pass_hash);
  db.prepare('INSERT INTO login_logs (username,user_name,ok,ip) VALUES (?,?,?,?)')
    .run(username, u ? u.name : '', ok ? 1 : 0, req.ip || '');
  try { db.prepare('INSERT INTO audit_log (user,user_name,action,detail,ip) VALUES (?,?,?,?,?)').run(username, u?u.name:'', ok?'登录成功':'登录失败', '', reqIp(req)); } catch(e){}
  if (!ok) return res.status(401).json({ error: '用户名或密码错误' });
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
  res.json({ ok: true, id });
});
app.put('/api/admin/kb/:id', adminAuth, adminOnly, (req, res) => {
  db.prepare('UPDATE kb SET question=?,answer=?,updated_at=? WHERE id=?')
    .run(req.body.question || '', req.body.answer || '', nowISO(), req.params.id);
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
    res.json({ ok: true, count: keep.length });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// P0：CMS FAQ 同步（官网首页 FAQ -> AI 客服知识库，source='cms_faq'）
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
    const n = db.prepare("SELECT COUNT(*) n FROM kb WHERE source='cms_faq'").get().n;
    res.json({ ok: true, synced: n });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 会话关闭
app.post('/api/admin/conversations/:id/close', adminAuth, (req, res) => {
  db.prepare("UPDATE conversations SET status='closed', close_reason=?, updated_at=? WHERE id=?").run('客服手动结束', nowISO(), req.params.id);
  addMsg(req.params.id, 'bot', '会话已结束。如需进一步帮助，随时可以再次联系我们。');
  audit(req, '关闭会话', req.params.id);
  res.json({ ok: true });
});

// ===== 线索管理（jiewai-cs 菜单能力）=====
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

// ===== 配置读写：挂件外观 / 邮件设置（jiewai-cs 菜单能力）=====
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
const CMS_DB = '/opt/generic-cms/data/cms.db';
app.post('/api/admin/sync-articles', adminAuth, adminOnly, (req, res) => {
  try {
    const Sqlite = require('better-sqlite3');
    const cdb = new Sqlite(CMS_DB, { readonly: true });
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
    res.json({ ok: true, total: arts.length, added, updated, removed });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

const PORT = CFG.port;
app.listen(PORT, '172.23.0.1', () => {
  console.log('===================================');
  console.log(' 界外智能客服（独立系统）');
  console.log(' 端口: ' + PORT);
  console.log(' AI 网关: ' + CFG.aiProxyUrl);
  console.log(' 知识库: ' + db.prepare('SELECT COUNT(*) n FROM kb').get().n + ' 条');
  console.log('===================================');
  sweepIdleConversations();
  setInterval(sweepIdleConversations, 60 * 1000);
});
