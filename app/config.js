'use strict';
/**
 * Generic Template CMS v2 — configuration loader.
 *
 * Precedence: environment variables > config.json (or CMS_CONFIG path) > built-in defaults.
 * Every instance (one site) has its own config file / env. Nothing site-specific lives in code.
 */
const path = require('path');
const fs = require('fs');

const ROOT = __dirname;
const CONFIG_FILE = process.env.CMS_CONFIG ? path.resolve(process.env.CMS_CONFIG) : path.join(ROOT, 'config.json');

let fileCfg = {};
try {
  if (fs.existsSync(CONFIG_FILE)) fileCfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) || {};
} catch (e) {
  console.error('[config] failed to read ' + CONFIG_FILE + ': ' + e.message);
  process.exit(1);
}

function pick(envKey, fileKey, def) {
  const ev = process.env[envKey];
  if (ev !== undefined && ev !== '') return ev;
  if (fileCfg[fileKey] !== undefined && fileCfg[fileKey] !== null && fileCfg[fileKey] !== '') return fileCfg[fileKey];
  return def;
}
function resolvePath(p, fallback) {
  return path.resolve(ROOT, String(p || fallback || '.'));
}
function list(val) {
  if (Array.isArray(val)) return val.filter(Boolean);
  if (typeof val === 'string' && val.trim()) return val.split(',').map(s => s.trim()).filter(Boolean);
  return [];
}

const dataDir = resolvePath(pick('DATA_DIR', 'dataDir', path.join(ROOT, 'data')));
const cfg = {
  root: ROOT,
  configFile: CONFIG_FILE,
  port: Number(pick('PORT', 'port', 18900)),
  host: pick('HOST', 'host', '0.0.0.0'),
  dbPath: resolvePath(pick('DB_PATH', 'dbPath', path.join(dataDir, 'cms.db'))),
  dataDir,
  siteRoot: resolvePath(pick('SITE_ROOT', 'siteRoot', path.join(ROOT, 'site'))),
  templatesDir: resolvePath(pick('TEMPLATES_DIR', 'templatesDir', path.join(ROOT, 'templates'))),
  uploadDir: resolvePath(pick('UPLOAD_DIR', 'uploadDir', path.join(dataDir, 'uploads'))),
  uploadUrlPath: '/' + String(pick('UPLOAD_URL_PATH', 'uploadUrlPath', 'cms-uploads')).replace(/^\/+|\/+$/g, ''),
  backupDir: resolvePath(pick('BACKUP_DIR', 'backupDir', path.join(dataDir, 'backups'))),
  publicDir: path.join(ROOT, 'public'),
  assetsDir: path.join(ROOT, 'assets'),
  buildScript: path.join(ROOT, 'build.py'),
  pythonBin: pick('PYTHON_BIN', 'pythonBin', process.platform === 'win32' ? 'python' : 'python3'),
  // Optional custom build command (executed with shell). Empty => use built-in build.py.
  buildCommand: pick('BUILD_COMMAND', 'buildCommand', ''),
  // Optional shell command run after every successful publish (deploy sync, cache purge, ...).
  publishHook: pick('PUBLISH_HOOK', 'publishHook', ''),
  // Optional Smart CS integration. When csBaseUrl is empty the Smart CS feature is disabled.
  csBaseUrl: String(pick('CS_BASE_URL', 'csBaseUrl', '')).replace(/\/+$/, ''),
  csAdminUrl: String(pick('CS_ADMIN_URL', 'csAdminUrl', '')),
  csAdminFile: pick('CS_ADMIN_FILE', 'csAdminFile', ''),
  // Optional path to the Smart CS SQLite file, used only for dashboard stats when present.
  csStatsDb: pick('CS_STATS_DB', 'csStatsDb', ''),
  jwtSecret: String(process.env.JWT_SECRET || fileCfg.jwtSecret || ''),
  internalSecret: String(process.env.CMS_INTERNAL_SECRET || fileCfg.internalSecret || ''),
  trustProxy: pick('TRUST_PROXY', 'trustProxy', ''),
  allowedOrigins: list(process.env.ALLOWED_ORIGINS || fileCfg.allowedOrigins),
  // Optional nginx/json access log path for the crawler monitor module.
  accessLogPath: pick('ACCESS_LOG_PATH', 'accessLogPath', ''),
  // Default site URL, used only when the database setting site_url is empty.
  defaultSiteUrl: String(pick('SITE_URL', 'siteUrl', '')).replace(/\/+$/, ''),
  siteApiBase: String(pick('SITE_API_BASE', 'siteApiBase', '')).replace(/\/+$/, ''),
  serveSite: String(pick('SERVE_SITE', 'serveSite', '0')).toLowerCase() === 'true' || String(pick('SERVE_SITE', 'serveSite', '0')) === '1',
  // Optional admin panel URL (e.g. https://cms.example.com), used for CORS allowlist only.
  adminUrl: String(pick('ADMIN_URL', 'adminUrl', '')).replace(/\/+$/, ''),
};

module.exports = cfg;
