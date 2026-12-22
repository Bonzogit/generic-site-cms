#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Scaffold a new site instance for Generic Template CMS v2.

Creates a per-site directory with config.json (random secrets), data dirs and an
optional systemd unit template. The application code (app/) is shared and pointed
at each site's config through CMS_CONFIG.

Examples:
  python3 scripts/new_site.py --id acme --port 18910 --site-url https://acme.example.com --out /srv/generic-cms
  python3 scripts/new_site.py --id acme --port 18910 --site-url https://acme.example.com --out /srv/generic-cms --systemd --site-root /var/www/acme.example.com --log-path /var/log/nginx
"""
import argparse
import json
import os
import secrets
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
APP_DIR = os.path.abspath(os.path.join(HERE, '..', 'app'))

def main():
    ap = argparse.ArgumentParser(description='Create a new Generic Template CMS v2 site directory')
    ap.add_argument('--id', required=True, help='site id (lowercase letters, digits, hyphen)')
    ap.add_argument('--port', type=int, required=True)
    ap.add_argument('--site-url', required=True, help='public site URL, e.g. https://www.example.com')
    ap.add_argument('--out', default='/srv/generic-cms', help='base directory holding all site configs/data')
    ap.add_argument('--site-root', default='', help='static output directory (default: <out>/<id>/site)')
    ap.add_argument('--templates-dir', default='', help='templates directory (default: <app>/templates)')
    ap.add_argument('--bind', default='127.0.0.1', help='listen host (default 127.0.0.1, put a reverse proxy in front)')
    ap.add_argument('--upload-path', default='/cms-uploads')
    ap.add_argument('--python', default='python3')
    ap.add_argument('--log-path', default='', help='nginx/json access log file or directory (crawler monitor)')
    ap.add_argument('--admin-url', default='', help='admin panel public URL (CORS allowlist)')
    ap.add_argument('--systemd', action='store_true', help='also write generic-cms@<id>.service unit snippet')
    ap.add_argument('--force', action='store_true')
    a = ap.parse_args()

    sid = a.id.strip().lower()
    if not all(c.isalnum() or c in '-_' for c in sid) or len(sid) > 32:
        sys.exit('invalid --id (use lowercase letters, digits, - or _)')
    base = os.path.abspath(a.out)
    sdir = os.path.join(base, sid)
    cfg_path = os.path.join(sdir, 'config.json')
    if os.path.exists(cfg_path) and not a.force:
        sys.exit('already exists: ' + cfg_path + ' (use --force to overwrite config.json)')
    for d in (os.path.join(sdir, 'data'), os.path.join(sdir, 'data', 'uploads'), os.path.join(sdir, 'data', 'backups')):
        os.makedirs(d, exist_ok=True)
    site_root = os.path.abspath(a.site_root) if a.site_root else os.path.join(sdir, 'site')
    os.makedirs(site_root, exist_ok=True)
    templates_dir = os.path.abspath(a.templates_dir) if a.templates_dir else os.path.join(APP_DIR, 'templates')

    cfg = {
        'port': a.port,
        'host': a.bind,
        'dbPath': os.path.join(sdir, 'data', 'cms.db'),
        'siteRoot': site_root,
        'templatesDir': templates_dir,
        'uploadDir': os.path.join(sdir, 'data', 'uploads'),
        'uploadUrlPath': a.upload_path,
        'backupDir': os.path.join(sdir, 'data', 'backups'),
        'pythonBin': a.python,
        'buildCommand': '',
        'publishHook': '',
        'csBaseUrl': '',
        'csAdminUrl': '',
        'csAdminFile': '',
        'csStatsDb': '',
        'jwtSecret': secrets.token_hex(32),
        'internalSecret': secrets.token_hex(24),
        'trustProxy': '',
        'allowedOrigins': [],
        'accessLogPath': a.log_path,
        'siteUrl': a.site_url.rstrip('/'),
        'adminUrl': a.admin_url.rstrip('/') if a.admin_url else '',
        'serveSite': False,
    }
    with open(cfg_path, 'w', encoding='utf-8') as f:
        json.dump(cfg, f, ensure_ascii=False, indent=2)
    try:
        os.chmod(cfg_path, 0o600)
    except Exception:
        pass

    print('created:', cfg_path)
    print('db      :', cfg['dbPath'])
    print('siteRoot:', cfg['siteRoot'])
    print('\nNext steps:')
    print('  1) npm install --omit=dev   (inside', APP_DIR + ')')
    print('  2) first start prints a random admin password (or set ADMIN_PASSWORD):')
    print('     CMS_CONFIG=%s node %s' % (cfg_path, os.path.join(APP_DIR, 'server.js')))
    print('  3) login, open 网站设置 → 外观/模板, then 发布 to build the static site')
    print('  4) reverse proxy: forward your domain to 127.0.0.1:%d' % a.port)

    if a.systemd:
        unit_name = 'generic-cms@.service'
        unit = """[Unit]
Description=Generic Template CMS v2 (%i)
After=network.target

[Service]
Type=simple
WorkingDirectory={app}
Environment=CMS_CONFIG={base}/%i/config.json
Environment=NODE_ENV=production
ExecStart=/usr/bin/env node {app}/server.js
Restart=always
RestartSec=3
# Optional: run as an unprivileged user that can write to the site's db/siteRoot/backup dirs
# User=www-data
# Group=www-data

[Install]
WantedBy=multi-user.target
""".format(app=APP_DIR, base=base)
        unit_path = os.path.join(sdir, 'generic-cms@.service')
        with open(unit_path, 'w', encoding='utf-8') as f:
            f.write(unit)
        print('\nsystemd unit written:', unit_path)
        print('  cp "%s" /etc/systemd/system/%s' % (unit_path, unit_name))
        print('  systemctl daemon-reload && systemctl enable --now generic-cms@%s' % sid)

if __name__ == '__main__':
    main()
