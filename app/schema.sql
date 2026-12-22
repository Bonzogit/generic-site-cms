-- Generic Template CMS v2 — schema (generic, no site-specific seeds)
-- Content, leads, SEO, analytics, users, settings. Templates/paths live in config + template manifest.

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  display_name TEXT,
  email TEXT,
  role TEXT DEFAULT 'admin',
  status TEXT DEFAULT 'active',
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS articles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  slug TEXT UNIQUE NOT NULL,
  excerpt TEXT,
  body TEXT,
  body_ai TEXT,
  cover_image TEXT,
  category TEXT,
  tags TEXT,
  status TEXT DEFAULT 'draft',              -- draft | published | scheduled
  publish_at TEXT DEFAULT '',
  published_at TEXT,
  seo_title TEXT,
  seo_description TEXT,
  geo_description TEXT,
  keywords TEXT,
  auto_optimized INTEGER DEFAULT 0,
  geo_enabled INTEGER DEFAULT 1,
  in_sitemap INTEGER DEFAULT 1,
  hidden_from_humans INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS faqs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  question TEXT NOT NULL,
  answer TEXT,
  category TEXT,
  sort INTEGER DEFAULT 0,
  enabled INTEGER DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS inquiries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  company TEXT,
  topic TEXT,
  message TEXT NOT NULL,
  ip TEXT,
  source_page TEXT,
  status TEXT DEFAULT 'new',
  phone TEXT,
  country TEXT,
  market TEXT,
  website TEXT,
  gos_source TEXT,
  gos_channel TEXT,
  gos_landing TEXT,
  gos_first_seen TEXT,
  assigned_to TEXT DEFAULT '',
  next_follow_at TEXT DEFAULT '',
  updated_at TEXT DEFAULT '',
  gos_self_reported TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS inquiry_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  inquiry_id INTEGER NOT NULL,
  content TEXT DEFAULT '',
  author TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS media (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  filename TEXT NOT NULL,
  original_name TEXT,
  path TEXT NOT NULL,
  url TEXT NOT NULL,
  mime_type TEXT,
  size INTEGER,
  group_name TEXT,
  alt TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  slug TEXT UNIQUE,
  category TEXT DEFAULT '',
  subcategory TEXT DEFAULT '',
  brand TEXT DEFAULT '',
  model TEXT DEFAULT '',
  sku TEXT DEFAULT '',
  price TEXT DEFAULT '',
  moq TEXT DEFAULT '',
  summary TEXT DEFAULT '',
  description TEXT DEFAULT '',
  image TEXT DEFAULT '',
  gallery TEXT DEFAULT '',
  pdf TEXT DEFAULT '',
  video TEXT DEFAULT '',
  features TEXT DEFAULT '',
  specs TEXT DEFAULT '',
  tags TEXT DEFAULT '',
  applications TEXT DEFAULT '',
  certifications TEXT DEFAULT '',
  custom_options TEXT DEFAULT '',
  keywords TEXT DEFAULT '',
  recommend INTEGER DEFAULT 0,
  sort INTEGER DEFAULT 0,
  status TEXT DEFAULT 'published',
  seo_title TEXT DEFAULT '',
  seo_description TEXT DEFAULT '',
  geo_description TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now','localtime')),
  updated_at TEXT DEFAULT (datetime('now','localtime'))
);

-- 产品分类（B2B 产品树的根）：可按站配置，后台可增删改查
CREATE TABLE IF NOT EXISTS product_categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  slug TEXT UNIQUE,
  parent_id INTEGER DEFAULT 0,
  description TEXT DEFAULT '',
  image TEXT DEFAULT '',
  sort INTEGER DEFAULT 0,
  status TEXT DEFAULT 'published',
  seo_title TEXT DEFAULT '',
  seo_description TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now','localtime')),
  updated_at TEXT DEFAULT (datetime('now','localtime'))
);

-- 客户 / 合作伙伴 / 案例（B2B 站常用，可作为「合作客户」板块数据源）
CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  slug TEXT UNIQUE,
  industry TEXT DEFAULT '',
  region TEXT DEFAULT '',
  logo TEXT DEFAULT '',
  website TEXT DEFAULT '',
  contact_name TEXT DEFAULT '',
  contact_email TEXT DEFAULT '',
  contact_phone TEXT DEFAULT '',
  cooperation_since TEXT DEFAULT '',
  case_title TEXT DEFAULT '',
  case_summary TEXT DEFAULT '',
  case_body TEXT DEFAULT '',
  case_image TEXT DEFAULT '',
  testimonial TEXT DEFAULT '',
  sort INTEGER DEFAULT 0,
  status TEXT DEFAULT 'published',
  created_at TEXT DEFAULT (datetime('now','localtime')),
  updated_at TEXT DEFAULT (datetime('now','localtime'))
);

-- 询盘：来源 / 需求明细 / 优先级（原字段保留，补充 B2B 跟进所需）
-- 通过幂等迁移在 server.js 启动时补齐：inquiry_type, product_id, product_name, quantity, target_country,
-- budget, moq_ok, priority, lost_reason, closed_at

CREATE TABLE IF NOT EXISTS page_copy (
  page_file TEXT NOT NULL,
  slot TEXT NOT NULL,
  label TEXT DEFAULT '',
  content TEXT DEFAULT '',
  updated_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (page_file, slot)
);

CREATE TABLE IF NOT EXISTS page_seo (
  page_file TEXT PRIMARY KEY,
  title TEXT DEFAULT '',
  description TEXT DEFAULT '',
  og_image TEXT DEFAULT '',
  noindex INTEGER DEFAULT 0,
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS subscribers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  lang TEXT DEFAULT '',
  source_page TEXT,
  ip TEXT,
  status TEXT DEFAULT 'active',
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

-- 任意内容页（后台可新增页面 / 改 HTML / 改字段；不限于模板 pages 声明）
CREATE TABLE IF NOT EXISTS page_custom (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  file TEXT UNIQUE NOT NULL,
  type TEXT DEFAULT 'custom',
  html TEXT DEFAULT '',
  status TEXT DEFAULT 'published',
  sort INTEGER DEFAULT 0,
  seo_title TEXT DEFAULT '',
  seo_description TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now','localtime')),
  updated_at TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT,
  updated_at TEXT DEFAULT (datetime('now'))
);
