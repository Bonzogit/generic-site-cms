#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""在一台「已经跑着通用建站系统（至少一个实例）」的 Linux 服务器上，克隆出一个新站点。

在服务器上以 root 运行（脚本自己不调用 sudo，请用 sudo python3 执行）。

示例：
  sudo python3 skill/scripts/new_site.py \
      --repo /opt/generic-site-cms --id nova --name "Nova 出海咨询" \
      --domain nova.example.com --admin-domain cms4.example.com --template nova

它会自动完成：
  发现已有实例并顺延端口 -> 复制 app 代码 -> 用 SQLite backup 复制数据库并清空业务数据、
  写入新站 site_url/template_id/staging_mode=1 -> 复制客服实例并改 config.json ->
  生成并启动两份 systemd 服务 -> 生成并 reload nginx 配置 -> 写实例登记文件 ->
  首次执行 build.py 生成静态站到 /var/www/<domain>。
不会做的事：改 DNS / Caddy（脚本最后会打印需要粘贴的 Caddy 片段和 A 记录）。
加 --dry-run 只打印计划，不改任何文件。
"""
import argparse
import glob
import json
import os
import re
import secrets
import shutil
import socket
import sqlite3
import string
import subprocess
import sys

NGINX_CONF_DIR = '/etc/nginx/conf.d'
SYSTEMD_DIR = '/etc/systemd/system'
REGISTRY_DIR = '/etc/generic-sites'
BUSINESS_TABLES = ['articles', 'audit_logs', 'faqs', 'inquiries', 'inquiry_notes', 'media',
                   'page_copy', 'page_sections', 'page_seo', 'page_views', 'products']


def sh(cmd, check=True, cwd=None):
    p = subprocess.run(cmd, shell=isinstance(cmd, str), cwd=cwd, stdout=subprocess.PIPE,
                       stderr=subprocess.STDOUT, text=True)
    if check and p.returncode != 0:
        raise RuntimeError('命令失败: %s\n%s' % (cmd, (p.stdout or '')[-800:]))
    return p.stdout or ''


def port_free(port, host='0.0.0.0'):
    s = socket.socket()
    try:
        s.bind((host, port))
        return True
    except OSError:
        return False
    finally:
        s.close()


def discover_instances():
    out = []
    for d in sorted(glob.glob('/opt/generic-cms*')):
        sj = os.path.join(d, 'server.js')
        bj = os.path.join(d, 'build.py')
        if not (os.path.isfile(sj) and os.path.isfile(bj)):
            continue
        st, bt = open(sj, encoding='utf-8').read(), open(bj, encoding='utf-8').read()
        m = re.search(r'const PORT = (\d+)', st)
        c = re.search(r"CS_INTERNAL_BASE = 'http://[^:]+:(\d+)'", st)
        u = re.search(r"DEFAULT_SITE_URL = os\.environ\.get\('GENERIC_SITE_URL', '(https://[^']+)'\)", bt)
        if not m or not u:
            continue
        domain = u.group(1).replace('https://', '').rstrip('/')
        inst = {'dir': d, 'cms_port': int(m.group(1)), 'domain': domain,
                'cs_port': int(c.group(1)) if c else 0, 'nginx_port': 0,
                'cs_dir': d.replace('generic-cms', 'generic-cs', 1)}
        for cf in glob.glob(NGINX_CONF_DIR + '/*.conf'):
            t = open(cf, encoding='utf-8', errors='ignore').read()
            if ('root /var/www/' + domain + ';') in t:
                l = re.search(r'listen\s+[\d.]+:(\d+)', t)
                if l:
                    inst['nginx_port'] = int(l.group(1))
                    inst['nginx_conf'] = cf
        out.append(inst)
    return out


def rand_pw(n=10):
    alphabet = string.ascii_letters + string.digits
    return 'Cs' + ''.join(secrets.choice(alphabet) for _ in range(n)) + '!'


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--repo', required=True, help='仓库检出目录（里面有 app/ 和 skill/）')
    ap.add_argument('--id', required=True, help='新站短名，小写字母数字连字符，如 nova')
    ap.add_argument('--name', default='', help='站点名称')
    ap.add_argument('--domain', required=True, help='前台域名')
    ap.add_argument('--admin-domain', default='', help='后台域名（用于打印提示）')
    ap.add_argument('--template', required=True, help='模板 id（app/templates/<id> 或 --template-dir）')
    ap.add_argument('--template-dir', default='', help='仓库之外的模板目录（含 template.json 与 source/）')
    ap.add_argument('--cms-port', type=int, default=0)
    ap.add_argument('--cs-port', type=int, default=0)
    ap.add_argument('--nginx-port', type=int, default=0)
    ap.add_argument('--cs-password', default='')
    ap.add_argument('--server-ip', default='', help='仅用于打印 DNS 提示')
    ap.add_argument('--caddyfile', default='', help='可选：自动追加两段反代的 Caddyfile 路径')
    ap.add_argument('--caddy-reload-cmd', default='', help='可选：追加后执行的 Caddy 重载命令')
    ap.add_argument('--dry-run', action='store_true')
    a = ap.parse_args()

    if not re.match(r'^[a-z][a-z0-9-]{1,20}$', a.id):
        sys.exit('id 只能是小写字母开头、字母数字连字符，长度 2-21')
    repo = os.path.abspath(a.repo)
    app_src = os.path.join(repo, 'app')
    if not os.path.isfile(os.path.join(app_src, 'server.js')):
        sys.exit('--repo 不像仓库根目录（缺 app/server.js）: ' + repo)
    css_src = os.path.join(repo, 'cs')
    validate = os.path.join(repo, 'skill', 'scripts', 'validate_template.py')
    if not os.path.isfile(validate):
        validate = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'validate_template.py')

    insts = discover_instances()
    if not insts:
        sys.exit('服务器上没发现已运行的实例（/opt/generic-cms*）。全新服务器请先按 references/deploy.md 的“全新部署”一次性装好第一套。')
    base = insts[0]
    if not os.path.isdir(base['cs_dir']):
        for x in insts:
            if os.path.isdir(x['cs_dir']):
                base = x
                break
    base_id = base['domain'].split('.')[0]
    new_dir = '/opt/generic-cms-' + a.id
    new_cs = '/opt/generic-cs-' + a.id
    www_dir = '/var/www/' + a.domain
    for p in (new_dir, new_cs, www_dir):
        if os.path.exists(p):
            sys.exit('目标已存在，请先清理或换一个 id: ' + p)

    used = set()
    for i in insts:
        used.update([i['cms_port'], i['cs_port'], i['nginx_port']])

    def alloc(start, given):
        if given:
            if given in used or not port_free(given):
                sys.exit('指定的端口被占用: %d' % given)
            used.add(given)
            return given
        p = start
        while p in used or not port_free(p):
            p += 1
        used.add(p)
        return p

    cms_port = alloc(max([18950] + [i['cms_port'] for i in insts]) + 1, a.cms_port)
    cs_port = alloc(max([8895] + [i['cs_port'] for i in insts]) + 1, a.cs_port)
    nginx_port = alloc(max([24460] + [i['nginx_port'] for i in insts]) + 1, a.nginx_port)
    cs_password = a.cs_password or rand_pw()
    name = a.name or (a.id + ' 站点')

    tpl_dir = os.path.join(app_src, 'templates', a.template)
    if a.template_dir:
        tpl_src = os.path.abspath(a.template_dir)
    else:
        tpl_src = tpl_dir
    if not os.path.isfile(os.path.join(tpl_src, 'template.json')):
        sys.exit('找不到模板 template.json: %s（请先放到 app/templates/%s 或用 --template-dir 指定）' % (tpl_src, a.template))
    tv = subprocess.run([sys.executable, validate, '--dir', tpl_src], stdout=subprocess.PIPE, text=True)
    if tv.returncode != 0:
        sys.exit('模板校验没通过，先把模板修好：\n' + tv.stdout[-1500:])

    caddy_snippet = ('\n%s {\n    encode zstd gzip\n    reverse_proxy 172.23.0.1:%d\n}\n' % (a.domain, nginx_port)
                     + ('%s {\n    encode zstd gzip\n    reverse_proxy 172.23.0.1:%d\n}\n' % (a.admin_domain, cms_port) if a.admin_domain else ''))

    plan = {'id': a.id, 'name': name, 'domain': a.domain, 'admin_domain': a.admin_domain, 'template': a.template,
            'base_instance': base, 'new_dir': new_dir, 'new_cs_dir': new_cs, 'www_dir': www_dir,
            'cms_port': cms_port, 'cs_port': cs_port, 'nginx_port': nginx_port, 'cs_password': cs_password,
            'caddy_snippet': caddy_snippet,
            'dns_records': [r for r in [
                {'type': 'A', 'name': a.domain, 'value': a.server_ip or '<服务器IP>', 'proxied': '仅DNS'},
                ({'type': 'A', 'name': a.admin_domain, 'value': a.server_ip or '<服务器IP>', 'proxied': '仅DNS'}
                 if a.admin_domain else None)] if r]}
    if a.dry_run:
        plan['dry_run'] = True
        print(json.dumps(plan, ensure_ascii=False, indent=1))
        return

    # 1) 实例代码
    shutil.copytree(app_src, new_dir, ignore=shutil.ignore_patterns('node_modules', 'data', '__pycache__', '*.pyc', '.git'))
    os.makedirs(os.path.join(new_dir, 'data', 'uploads'), exist_ok=True)
    os.makedirs(os.path.join(new_dir, 'data', 'backups'), exist_ok=True)
    # 只保留本次要用的模板
    tpls_dir = os.path.join(new_dir, 'templates')
    for d in list(os.listdir(tpls_dir)):
        if d != a.template:
            shutil.rmtree(os.path.join(tpls_dir, d), ignore_errors=True)
    if a.template_dir:
        shutil.rmtree(tpl_dir, ignore_errors=True)
        shutil.copytree(tpl_src, tpl_dir)
    # node_modules：优先复用已有实例的
    for nm in [os.path.join(base['dir'], 'node_modules')]:
        if os.path.isdir(nm):
            shutil.copytree(nm, os.path.join(new_dir, 'node_modules'), symlinks=True)
            break
    if not os.path.isdir(os.path.join(new_dir, 'node_modules')):
        sh('npm install --omit=dev', cwd=new_dir)

    # 2) 数据库：SQLite backup + 清空业务数据 + 写新站身份
    base_db, new_db = os.path.join(base['dir'], 'data', 'cms.db'), os.path.join(new_dir, 'data', 'cms.db')
    src = sqlite3.connect(base_db)
    dst = sqlite3.connect(new_db)
    src.backup(dst)
    src.close()
    tabs = {r[0] for r in dst.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    for t in BUSINESS_TABLES:
        if t in tabs:
            dst.execute('DELETE FROM "%s"' % t)
    if 'sqlite_sequence' in tabs:
        dst.execute("DELETE FROM sqlite_sequence WHERE name IN (%s)" % ','.join('?' * len(BUSINESS_TABLES)), BUSINESS_TABLES)
    for k, v in [('template_id', a.template), ('site_url', 'https://' + a.domain), ('site_name', name),
                 ('staging_mode', '1')]:
        dst.execute("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", (k, v))
    dst.commit()
    dst.close()

    # 3) 改写实例内写死的旧值
    reps = [('/opt/generic-cms', new_dir), (base['domain'], a.domain),
            (str(base['cms_port']), str(cms_port)), (str(base['cs_port']), str(cs_port))]
    for fn in ('server.js', 'build.py', 'public/index.html'):
        fp = os.path.join(new_dir, fn)
        s = open(fp, encoding='utf-8').read()
        for old, new in reps:
            s = s.replace(old, new) if old else s
        open(fp, 'w', encoding='utf-8').write(s)

    # 4) 客服实例
    shutil.copytree(base['cs_dir'], new_cs, ignore=shutil.ignore_patterns('node_modules', 'data', '*.before-*', '*.bak*', '.git'))
    if os.path.isdir(os.path.join(base['cs_dir'], 'node_modules')):
        shutil.copytree(os.path.join(base['cs_dir'], 'node_modules'), os.path.join(new_cs, 'node_modules'), symlinks=True)
    else:
        sh('npm install --omit=dev', cwd=new_cs)
    os.makedirs(os.path.join(new_cs, 'data', 'uploads'), exist_ok=True)
    base_cfg_path = os.path.join(base['cs_dir'], 'data', 'config.json')
    cfg = {}
    if os.path.isfile(base_cfg_path):
        try:
            cfg = json.load(open(base_cfg_path, encoding='utf-8'))
        except Exception:
            cfg = {}
    cfg.update({'port': cs_port, 'adminPassword': cs_password, 'siteName': name + ' 智能客服',
                'cmsApiBase': 'http://127.0.0.1:%d' % cms_port})
    json.dump(cfg, open(os.path.join(new_cs, 'data', 'config.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=2)

    # 5) nginx
    base_conf = base.get('nginx_conf')
    if base_conf and os.path.isfile(base_conf):
        t = open(base_conf, encoding='utf-8').read()
        t = (t.replace(base['domain'], a.domain)
              .replace('172.23.0.1:%d' % base['nginx_port'], '172.23.0.1:%d' % nginx_port)
              .replace('127.0.0.1:%d' % base['cms_port'], '127.0.0.1:%d' % cms_port)
              .replace('172.23.0.1:%d' % base['cs_port'], '172.23.0.1:%d' % cs_port))
        # 日志文件名里的旧短名
        t = t.replace('/var/log/nginx/%s.' % base_id, '/var/log/nginx/%s.' % a.id)
        conf_name = os.path.join(NGINX_CONF_DIR, a.id + '-origin.conf')
        open(conf_name, 'w', encoding='utf-8').write(t)
        sh('nginx -t')
        sh('systemctl reload nginx')
    else:
        conf_name = None

    # 6) systemd
    def write_unit(src_unit, dst_unit, old_dir, new_d, desc):
        if os.path.isfile(src_unit):
            u = open(src_unit, encoding='utf-8').read()
        else:
            u = ('[Unit]\nDescription=%s\nAfter=network.target\n\n[Service]\nType=simple\nUser=root\n'
                 'WorkingDirectory=%s\nExecStart=/usr/bin/node %s/server.js\nRestart=always\nRestartSec=5\n'
                 'Environment=NODE_ENV=production\n\n[Install]\nWantedBy=multi-user.target\n' % (desc, new_d, new_d))
        u = re.sub(r'^Description=.*$', 'Description=' + desc, u, flags=re.M)
        u = u.replace(old_dir, new_d)
        open(dst_unit, 'w', encoding='utf-8').write(u)
    cms_unit = os.path.join(SYSTEMD_DIR, 'generic-cms-%s.service' % a.id)
    cs_unit = os.path.join(SYSTEMD_DIR, 'generic-cs-%s.service' % a.id)
    write_unit(os.path.join(SYSTEMD_DIR, 'generic-cms.service'), cms_unit, '/opt/generic-cms', new_dir,
               'Generic Template CMS (%s)' % a.id)
    write_unit(os.path.join(SYSTEMD_DIR, 'generic-cs.service'), cs_unit, '/opt/generic-cs', new_cs,
               'Generic AI CS (%s)' % a.id)
    sh('systemctl daemon-reload')
    sh('systemctl enable --now generic-cs-%s' % a.id)
    sh('systemctl enable --now generic-cms-%s' % a.id)

    # 7) 首次构建静态站
    build = subprocess.run([sys.executable, os.path.join(new_dir, 'build.py')], cwd=new_dir,
                           stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=240)
    scss = len(glob.glob(os.path.join(www_dir, '*.html')))

    # 8) 登记 + Caddy
    os.makedirs(REGISTRY_DIR, exist_ok=True)
    plan['nginx_conf'] = conf_name
    plan['cms_service'] = 'generic-cms-%s' % a.id
    plan['cs_service'] = 'generic-cs-%s' % a.id
    plan['built_html'] = scss
    plan['build_ok'] = build.returncode == 0
    plan['build_log_tail'] = (build.stdout or '')[-400:]
    json.dump(plan, open(os.path.join(REGISTRY_DIR, a.id + '.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
    if a.caddyfile and os.path.isfile(a.caddyfile):
        with open(a.caddyfile, 'a', encoding='utf-8') as f:
            f.write('\n# generic-site %s\n' % a.id + caddy_snippet)
        if a.caddy_reload_cmd:
            sh(a.caddy_reload_cmd, check=False)
        plan['caddy_appended'] = a.caddyfile
    print(json.dumps(plan, ensure_ascii=False, indent=1))
    return 0 if plan['build_ok'] else 2


if __name__ == '__main__':
    sys.exit(main())
