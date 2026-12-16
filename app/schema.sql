-- 自建 CMS 数据库结构 v1
-- 覆盖：文章/页面文字/FAQ/媒体库/SEO/设置/用户/代码注入/通知/GEO

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  display_name TEXT,
  email TEXT,
  role TEXT DEFAULT 'admin',
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS articles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  slug TEXT UNIQUE NOT NULL,
  excerpt TEXT,
  body TEXT,                       -- 正文（给人看）
  body_ai TEXT,                    -- 给AI看的内容（展示隐藏）
  cover_image TEXT,
  category TEXT,
  tags TEXT,                       -- 逗号分隔
  status TEXT DEFAULT 'draft',     -- draft/published
  published_at TEXT,
  -- SEO/GEO 自动优化字段
  seo_title TEXT,
  seo_description TEXT,
  geo_description TEXT,            -- 给AI看的描述
  keywords TEXT,                   -- 自动提炼的关键词
  auto_optimized INTEGER DEFAULT 0,
  -- GEO 开关
  geo_enabled INTEGER DEFAULT 1,
  in_sitemap INTEGER DEFAULT 1,
  hidden_from_humans INTEGER DEFAULT 0,  -- 仅AI可见
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS page_sections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  page TEXT NOT NULL,              -- 首页/关于我们/...
  section TEXT NOT NULL,           -- hero/work/...
  heading TEXT,
  subheading TEXT,
  body TEXT,
  list_items TEXT,
  sort INTEGER DEFAULT 0,
  updated_at TEXT DEFAULT (datetime('now')),
  UNIQUE(page, section)
);

CREATE TABLE IF NOT EXISTS faqs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  question TEXT NOT NULL,
  answer TEXT,
  category TEXT,
  sort INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS media (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  filename TEXT NOT NULL,
  original_name TEXT,
  path TEXT NOT NULL,
  url TEXT NOT NULL,
  mime_type TEXT,
  size INTEGER,
  group_name TEXT,                 -- 给图片分组，方便替换
  alt TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT,
  updated_at TEXT DEFAULT (datetime('now'))
);

-- 预置站点设置
INSERT OR IGNORE INTO settings(key,value) VALUES
 ('site_name','界外出海技术有限公司'),
 ('site_description','从西南出发，连接全球市场。跨境贸易服务与一体化关务，企业出海一站式支持。'),
 ('contact_email','admin@nbshunyikeji.com'),
 ('logo_url',''),
 ('seo_title',''),
 ('seo_description',''),
 ('smtp_host',''),
 ('smtp_port','587'),
 ('smtp_user',''),
 ('smtp_password',''),
 ('notify_email',''),
 ('mail_on_publish','1'),
 ('inject_head',''),
 ('inject_body',''),
 ('chatwoot_token',''),
 ('chatwoot_url','');

-- 询盘线索表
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
  created_at TEXT DEFAULT (datetime('now'))
);
