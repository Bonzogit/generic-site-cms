#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""End-to-end self-test for Generic Template CMS v2 (stdlib only).

Boots app/server.js against a throw-away config/data dir, drives the HTTP API,
runs the static builder through /api/publish, and asserts generated output.

Usage:
  python tests/test_v2.py            # run all checks
  python tests/test_v2.py --keep     # keep temp dir for inspection
"""
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import uuid

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.path.abspath(os.path.join(HERE, '..', 'app'))
SITE_URL = 'https://example.test'
ADMIN_PW = 'TestAdmin#2026'
JWT_SECRET = 'x' * 48
INTERNAL = 'y' * 32

passed = []
failed = []

def check(name, cond, detail=''):
    if cond:
        passed.append(name)
        print('  [PASS] ' + name)
    else:
        failed.append((name, detail))
        print('  [FAIL] ' + name + ((' :: ' + str(detail)[:300]) if detail else ''))

def free_port():
    s = socket.socket()
    s.bind(('127.0.0.1', 0))
    p = s.getsockname()[1]
    s.close()
    return p

class Client:
    def __init__(self, base):
        self.base = base
        self.token = ''

    def req(self, method, path, body=None, raw=None, ctype=None, auth=True, timeout=60, headers=None):
        url = self.base + path
        data = None
        headers = dict(headers or {})
        if raw is not None:
            data = raw if isinstance(raw, bytes) else raw.encode('utf-8')
            headers['Content-Type'] = ctype or 'application/json'
        elif body is not None:
            data = json.dumps(body).encode('utf-8')
            headers['Content-Type'] = 'application/json'
        if auth and self.token:
            headers['Authorization'] = 'Bearer ' + self.token
        r = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(r, timeout=timeout) as resp:
                b = resp.read()
                return resp.status, b, dict(resp.headers)
        except urllib.error.HTTPError as e:
            return e.code, e.read(), dict(e.headers)

    def json(self, method, path, body=None, **kw):
        st, b, h = self.req(method, path, body=body, **kw)
        try:
            return st, json.loads(b.decode('utf-8'))
        except Exception:
            return st, {'_raw': b.decode('utf-8', 'replace')}

    def upload(self, path, filename, content, field='file'):
        boundary = '----wbtest' + uuid.uuid4().hex
        body = (
            ('--' + boundary + '\r\nContent-Disposition: form-data; name="%s"; filename="%s"\r\nContent-Type: image/png\r\n\r\n' % (field, filename)).encode('utf-8')
            + content + ('\r\n--' + boundary + '--\r\n').encode('utf-8')
        )
        return self.req('POST', path, raw=body, ctype='multipart/form-data; boundary=' + boundary)

def main():
    keep = '--keep' in sys.argv
    tmp = tempfile.mkdtemp(prefix='generic-cms-v2-test-')
    port = free_port()
    cfg = {
        'port': port, 'host': '127.0.0.1',
        'dbPath': os.path.join(tmp, 'data', 'cms.db'),
        'siteRoot': os.path.join(tmp, 'site'),
        'templatesDir': os.path.join(APP, 'templates'),
        'uploadDir': os.path.join(tmp, 'data', 'uploads'),
        'uploadUrlPath': '/cms-uploads',
        'backupDir': os.path.join(tmp, 'data', 'backups'),
        'jwtSecret': JWT_SECRET, 'internalSecret': INTERNAL,
        'pythonBin': sys.executable, 'trustProxy': '0',
        'siteUrl': SITE_URL, 'csBaseUrl': '', 'accessLogPath': '',
    }
    cfg_path = os.path.join(tmp, 'config.json')
    with open(cfg_path, 'w', encoding='utf-8') as f:
        json.dump(cfg, f, ensure_ascii=False, indent=2)
    env = dict(os.environ)
    env.update({'CMS_CONFIG': cfg_path, 'ADMIN_PASSWORD': ADMIN_PW, 'NODE_ENV': 'test'})
    for k in ('JWT_SECRET', 'SITE_ROOT', 'DB_PATH', 'TEMPLATES_DIR', 'UPLOAD_DIR', 'SITE_URL', 'BUILD_COMMAND', 'PUBLISH_HOOK', 'CS_BASE_URL'):
        env.pop(k, None)
    log_path = os.path.join(tmp, 'server.log')
    logf = open(log_path, 'wb')
    proc = subprocess.Popen(['node', os.path.join(APP, 'server.js')], cwd=APP, env=env, stdout=logf, stderr=subprocess.STDOUT)
    base = 'http://127.0.0.1:%d' % port
    cli = Client(base)
    try:
        # --- boot
        ok = False
        for _ in range(80):
            try:
                st, j = cli.json('GET', '/api/health', auth=False)
                if st == 200 and j.get('ok'):
                    ok = True
                    break
            except Exception:
                pass
            if proc.poll() is not None:
                break
            time.sleep(0.25)
        check('server boots & /api/health ok', ok, open(log_path, 'rb').read()[-600:] if os.path.exists(log_path) else '')
        if not ok:
            return

        # --- auth
        st, j = cli.json('POST', '/api/login', {'username': 'admin', 'password': 'wrong'}, auth=False)
        check('wrong password rejected (401)', st == 401, (st, j))
        st, j = cli.json('POST', '/api/login', {'username': 'admin', 'password': ADMIN_PW}, auth=False)
        check('admin login with ADMIN_PASSWORD', st == 200 and j.get('token'), (st, j))
        cli.token = j.get('token', '')
        st, me = cli.json('GET', '/api/me')
        check('/api/me returns features & site_url', st == 200 and me.get('site_url') == SITE_URL and me.get('features', {}).get('smartCs') is False and me.get('features', {}).get('products') is False, me)
        check('/api/me hides optional modules by default', me.get('site_name') == '', me)

        # --- settings & template selection
        st, j = cli.json('PUT', '/api/settings', {
            'template_id': 'aeline', 'site_name': 'Acme Demo', 'site_description': 'Acme demo site for v2 tests.',
            'site_url': SITE_URL, 'contact_email': 'hello@example.test', 'site_phone': '+1 555 0100',
            'theme_primary': '#ff5500',
        })
        check('save settings', st == 200 and j.get('ok'), (st, j))
        st, j = cli.json('PUT', '/api/settings', {'staging_mode': '0'})
        check('ops-sensitive key blocked via settings API (403)', st == 403, (st, j))

        def set_db(key, val):
            import sqlite3
            con = sqlite3.connect(cfg['dbPath'], timeout=10)
            con.execute("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", (key, val))
            con.commit(); con.close()
        set_db('staging_mode', '0')

        # --- public site-config & track
        st, sc = cli.json('GET', '/api/site-config', auth=False)
        check('public /api/site-config', st == 200 and sc.get('site_name') == 'Acme Demo' and sc.get('site_url') == SITE_URL, sc)
        UA = {'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36'}
        st, b, h = cli.req('POST', '/api/track', raw=json.dumps({'path': '/about.html', 'referrer': 'https://www.google.com/'}), ctype='text/plain', auth=False, headers=UA)
        check('public /api/track accepted (204)', st == 204, st)
        st, b, h = cli.req('POST', '/api/track', raw=json.dumps({'path': '/', 'channel': 'ai', 'source': 'chatgpt.com'}), ctype='text/plain', auth=False, headers=UA)
        check('public /api/track with explicit channel (204)', st == 204, st)

        # --- content: page copy slots, FAQ, article
        st, pc = cli.json('GET', '/api/page-copy')
        check('page-copy seeded from template manifest', st == 200 and len(pc.get('items', [])) >= 10 and any(x.get('page_file') == 'index.html' for x in pc.get('items', [])), len(pc.get('items', [])))
        idx_rows = [x for x in pc.get('items', []) if x.get('page_file') == 'index.html']
        new_items = []
        for x in idx_rows:
            c = x.get('content') or ''
            if x.get('slot') == 'h1':
                c = 'Build Faster With {{v2}}'
            elif x.get('slot') == 'lead':
                c = 'A generic template CMS demo headline.'
            new_items.append({'page_file': x['page_file'], 'slot': x['slot'], 'label': x.get('label'), 'content': c})
        st, j = cli.json('PUT', '/api/page-copy', {'items': new_items})
        check('update page-copy slots', st == 200 and j.get('ok'), (st, j))

        st, j = cli.json('POST', '/api/faqs', {'question': 'Do you ship worldwide?', 'answer': 'Yes, to most countries.', 'category': 'Shipping', 'sort': 1, 'enabled': 1})
        check('create FAQ', st == 200 and j.get('id'), (st, j))
        faq_id = j.get('id')
        st, j = cli.json('POST', '/api/faqs', {'question': 'What is the MOQ?', 'answer': 'Small trial orders are welcome.', 'category': 'Ordering', 'sort': 2, 'enabled': 1})
        st, j = cli.json('POST', '/api/faqs/bulk', {'text': 'Can I get a sample?|Yes, sample service is available.|Samples\nDisabled one|Hidden answer|Misc'})
        check('bulk import FAQ', st == 200 and j.get('added') == 2, (st, j))

        article = {
            'title': 'Five Ways Templates Speed Up Delivery', 'category': 'Guides',
            'excerpt': 'How reusable templates shorten launch time.',
            'body': 'Templates save time.\n\nThey also keep quality consistent.',
            'status': 'published', 'published_at': time.strftime('%Y-%m-%d %H:%M:%S'),
            'cover_image': '/cms-uploads/cover.jpg', 'seo_title': 'Template Speed Guide', 'seo_description': 'A short SEO description.',
            'geo_description': 'AI summary of the guide.', 'in_sitemap': 1, 'hidden_from_humans': 0,
        }
        st, j = cli.json('POST', '/api/articles', article)
        check('create article auto slug/SEO', st == 200 and j.get('id'), (st, j))
        art_id = j.get('id')
        st, al = cli.json('GET', '/api/articles')
        auto = next((x for x in al.get('items', []) if x['id'] == art_id), {})
        check('article auto-generated slug + SEO fields', auto.get('slug') == 'five-ways-templates-speed-up-delivery' and bool(auto.get('keywords')) and bool(auto.get('seo_title')), auto.get('slug'))
        st, j = cli.json('POST', '/api/articles', {'title': 'Draft Only', 'body': 'secret draft', 'status': 'draft'})
        draft_id = j.get('id')

        # --- publish (runs build.py through config)
        t0 = time.time()
        st, j = cli.json('POST', '/api/publish', {'title': article['title']}, timeout=120)
        check('POST /api/publish runs build.py', st == 200 and j.get('ok') and '已生成' in (j.get('message') or ''), (st, j))
        print('       publish:', j.get('message'), '(%.1fs)' % (time.time() - t0))

        site_root = cfg['siteRoot']
        index_p = os.path.join(site_root, 'index.html')
        check('index.html generated', os.path.exists(index_p))
        if os.path.exists(index_p):
            h = open(index_p, encoding='utf-8').read()
            check('slot content rendered (h1)', 'Build Faster With {{v2}}' in h or 'Build Faster With' in h, '')
            check('slot content escaped correctly', 'Build Faster With {{v2}}' in h)
            check('FAQ block injected with questions', 'Do you ship worldwide?' in h and 'Can I get a sample?' in h)
            check('FAQPage JSON-LD present', '"@type": "FAQPage"' in h)
            check('theme CSS variables injected from settings', '--base--blue:#ff5500' in h)
            check('runtime script injected', '/site-runtime.js' in h)
            check('no chat widget script without csBaseUrl', 'cs-widget.js' not in h)
            check('staging off => no noindex on index', 'noindex' not in h)
            check('canonical points to site_url', 'href="https://example.test/index.html"' in h)
            check('contact placeholders untouched (no hardcoded site data)', 'example.test' in h)
        st_p = os.path.join(site_root, 'post_five-ways-templates-speed-up-delivery.html')
        check('article detail page generated', os.path.exists(st_p))
        if os.path.exists(st_p):
            h = open(st_p, encoding='utf-8').read()
            check('article title + body rendered', 'Five Ways Templates Speed Up Delivery' in h and '<p>Templates save time.</p>' in h)
            check('article Article JSON-LD', '"@type": "Article"' in h and '"headline": "Five Ways Templates Speed Up Delivery"' in h)
            check('article canonical / og:type', 'rel="canonical" href="https://example.test/post_five-ways-templates-speed-up-delivery.html"' in h and 'content="article"' in h)
        check('draft article not published', not any('draft-only' in f for f in os.listdir(site_root)))
        check('article list page rendered with card link', 'post_five-ways-templates-speed-up-delivery.html' in open(os.path.join(site_root, 'blog.html'), encoding='utf-8').read())
        check('contact form hook injected', 'data-lead-form' in open(os.path.join(site_root, 'contact-us_contact-us.html'), encoding='utf-8').read())
        sm = open(os.path.join(site_root, 'sitemap.xml'), encoding='utf-8').read()
        check('sitemap lists homepage + article, not draft', 'https://example.test/' in sm and 'post_five-ways-templates-speed-up-delivery.html' in sm and 'draft-only' not in sm)
        robots = open(os.path.join(site_root, 'robots.txt'), encoding='utf-8').read()
        check('robots allows + sitemap', 'Allow: /' in robots and 'Sitemap: https://example.test/sitemap.xml' in robots)
        llms = open(os.path.join(site_root, 'llms.txt'), encoding='utf-8').read()
        check('llms.txt contains pages/articles/faq', '# Acme Demo' in llms and 'Five Ways Templates Speed Up Delivery' in llms and 'Do you ship worldwide?' in llms)
        check('llms-full.txt generated', os.path.exists(os.path.join(site_root, 'llms-full.txt')) and 'Sources' not in open(os.path.join(site_root, 'llms-full.txt'), encoding='utf-8').read()[:10])

        # --- staging mode: rebuild => noindex + robots Disallow + no sitemap urls
        set_db('staging_mode', '1')
        st, j = cli.json('POST', '/api/publish', {}, timeout=120)
        check('publish in staging mode', st == 200 and j.get('ok'), (st, j))
        hi = open(index_p, encoding='utf-8').read()
        check('staging => noindex,nofollow on page', 'noindex,nofollow' in hi)
        check('staging => robots Disallow', 'Disallow: /' in open(os.path.join(site_root, 'robots.txt'), encoding='utf-8').read())
        check('staging => empty urlset in sitemap', '<url>' not in open(os.path.join(site_root, 'sitemap.xml'), encoding='utf-8').read())
        set_db('staging_mode', '0')
        cli.json('POST', '/api/publish', {}, timeout=120)

        # --- preview article
        st, b, h = cli.req('GET', '/api/preview/article/%d?t=%s' % (draft_id, cli.token))
        pv = b.decode('utf-8', 'replace')
        check('preview renders draft with noindex', st == 200 and 'Draft Only' in pv and 'noindex,nofollow' in pv, (st, pv[:200]))

        # --- inquiry (public) + admin read + notes
        st, b, h = cli.req('POST', '/api/inquiry', raw=json.dumps({'name': 'Jane Buyer', 'email': 'jane@example.org', 'message': 'Please quote 500 units.', 'phone': '+1 555 0199', 'company': 'Buyer Co', '_t': int(time.time() * 1000)}), ctype='text/plain', auth=False)
        j = json.loads(b.decode('utf-8'))
        check('public /api/inquiry accepted', st == 200 and j.get('ok'), (st, j))
        st, b, h = cli.req('POST', '/api/inquiry', raw=json.dumps({'name': 'Bot', 'message': 'spam', 'hp': 'x'}), ctype='text/plain', auth=False)
        check('honeypot silently accepted', st == 200, st)
        st, inq = cli.json('GET', '/api/inquiries')
        items = inq.get('items', [])
        check('inquiry persisted (honeypot not stored)', len(items) == 1 and items[0]['name'] == 'Jane Buyer' and items[0]['email'] == 'jane@example.org', items)
        if items:
            iid = items[0]['id']
            st, j = cli.json('POST', '/api/inquiries/%d/notes' % iid, {'content': 'Called back, waiting for RFQ.'})
            check('add inquiry note', st == 200 and j.get('ok'), (st, j))
            st, d = cli.json('GET', '/api/inquiries/%d' % iid)
            check('inquiry detail has notes', st == 200 and len(d.get('notes', [])) == 1, d.get('notes'))
            st, j = cli.json('PUT', '/api/inquiries/%d' % iid, {'status': 'replied', 'assigned_to': 'admin'})
            check('update inquiry status', st == 200 and j.get('ok'), (st, j))
            st, b, h = cli.req('GET', '/api/inquiries/export')
            check('inquiry CSV export', st == 200 and 'Jane Buyer' in b.decode('utf-8-sig'), st)

        # --- subscribe
        st, b, h = cli.req('POST', '/api/subscribe', raw=json.dumps({'email': 'news@example.org', 'lang': 'en', 'source_page': '/blog.html'}), ctype='text/plain', auth=False)
        check('public /api/subscribe ok', st == 200 and json.loads(b.decode('utf-8')).get('ok'), st)
        st, subs = cli.json('GET', '/api/subscribers')
        check('subscriber listed', st == 200 and len(subs.get('items', [])) == 1, subs)

        # --- analytics
        st, an = cli.json('GET', '/api/analytics?days=7')
        check('analytics aggregates track + inquiry', st == 200 and an.get('today', {}).get('pv', 0) >= 2 and an.get('inquiries', {}).get('total') == 1 and any(p['path'] == '/about.html' for p in an.get('pages', [])), (st, an.get('today'), an.get('channels')))
        check('analytics excludes own host from sources', st == 200 and all('example.test' not in (x.get('source') or '') for x in an.get('sources', [])))

        # --- media upload (copied to uploadDir + site upload folder, URL based on site_url)
        png = b'\x89PNG\r\n\x1a\n' + b'\x00' * 32
        st, b, h = cli.upload('/api/upload', 'pic.png', png)
        uj = json.loads(b.decode('utf-8'))
        check('upload returns URL under site_url + upload path', st == 200 and str(uj.get('url', '')).startswith(SITE_URL + '/cms-uploads/'), (st, uj))
        if uj.get('filename') or uj.get('url'):
            fn = uj['url'].rsplit('/', 1)[-1]
            check('upload file present in uploadDir & siteRoot', os.path.exists(os.path.join(cfg['uploadDir'], fn)) and os.path.exists(os.path.join(site_root, 'cms-uploads', fn)), fn)
            st, med = cli.json('GET', '/api/media')
            mid = next((x['id'] for x in med.get('items', []) if x['filename'] == fn), 0)
            st, j = cli.json('DELETE', '/api/media/%d' % mid)
            check('delete media removes DB row and files', st == 200 and not os.path.exists(os.path.join(cfg['uploadDir'], fn)) and not os.path.exists(os.path.join(site_root, 'cms-uploads', fn)), fn)

        # --- products (generic CRUD, no page side effects)
        st, j = cli.json('POST', '/api/products', {'name': 'Test Widget', 'summary': 'A widget', 'status': 'published'})
        check('product CRUD works', st == 200 and j.get('ok'), (st, j))
        st, pl = cli.json('GET', '/api/products')
        check('product slug auto-generated', st == 200 and pl['items'][0]['slug'] == 'test-widget', pl)

        # --- B2B extras: product categories, products full fields, customers, socials, pages, render
        st, j = cli.json('POST', '/api/product-categories', {'name': 'Lighting', 'description': 'LED lights'})
        check('create product category', st == 200 and j.get('ok') and j.get('slug') == 'lighting', (st, j))
        st, cats = cli.json('GET', '/api/product-categories')
        check('list product categories', st == 200 and len(cats.get('items', [])) == 1, cats)
        st, j = cli.json('POST', '/api/products', {
            'name': 'LED Flood Light 100W', 'category': 'Lighting', 'subcategory': 'Outdoor', 'brand': 'Acme',
            'model': 'FL-100', 'sku': 'FL100', 'price': '25.00', 'moq': '500 pcs',
            'summary': 'High brightness flood light', 'description': 'Line one\nLine two',
            'features': 'Long life\nIP66\nEasy install', 'specs': 'Power|100W\nVoltage|AC 100-277V',
            'applications': 'Stadium / warehouse', 'certifications': 'CE, RoHS', 'custom_options': 'OEM / ODM / LOGO',
            'tags': 'outdoor, led, flood', 'gallery': '/cms-uploads/a.jpg\n/cms-uploads/b.jpg',
            'pdf': '/cms-uploads/spec.pdf', 'video': 'https://example.org/video', 'recommend': 1, 'status': 'published'})
        check('create full-field B2B product', st == 200 and j.get('ok') and j.get('slug') == 'led-flood-light-100w', (st, j))
        st, pl = cli.json('GET', '/api/products')
        item = pl['items'][0] if pl.get('items') else {}
        check('product stores extended fields', item.get('sku') == 'FL100' and item.get('moq') == '500 pcs' and item.get('specs', '').startswith('Power|100W') and int(item.get('recommend') or 0) == 1, item)
        check('product auto SEO filled when empty', bool(item.get('seo_title')) and bool(item.get('seo_description')), item.get('seo_title'))
        st, j = cli.json('PUT', '/api/products/%d' % item['id'], {'summary': 'Updated summary', 'price': '30'})
        check('update product fields', st == 200 and j.get('ok'), (st, j))
        st, j = cli.json('POST', '/api/products', {'name': 'Draft item', 'status': 'draft'})
        pid2 = j.get('id', 0)
        st, j = cli.json('POST', '/api/products/bulk', {'ids': [item['id'], pid2], 'action': 'publish'})
        check('bulk product action', st == 200 and j.get('ok') and j.get('count') == 2, (st, j))
        st, j = cli.json('POST', '/api/products/bulk', {'ids': [pid2], 'action': 'delete'})
        check('bulk product delete', st == 200, (st, j))
        st, j = cli.json('GET', '/api/products/%d' % pid2)
        check('deleted product gone', st == 200 and not j.get('id'), j)
        st, j = cli.json('POST', '/api/products', {'name': 'Duplicate Slug Test', 'slug': 'led-flood-light-100w'})
        check('duplicate product slug auto-suffixed', st == 200 and j.get('slug') != 'led-flood-light-100w', (st, j))
        cli.json('DELETE', '/api/products/%d' % j.get('id', 0))

        # customers / cases
        st, j = cli.json('POST', '/api/customers', {'name': 'Northwind Labs', 'industry': 'Retail', 'region': 'US', 'logo': '/cms-uploads/logo.png', 'case_title': 'Store roll-out', 'case_summary': 'Rolled out to 40 stores', 'testimonial': 'Great partner'})
        check('create customer case', st == 200 and j.get('ok') and j.get('slug') == 'northwind-labs', (st, j))
        cid = j.get('id', 0)
        st, j = cli.json('PUT', '/api/customers/%d' % cid, {'region': 'EU', 'testimonial': 'Updated'})
        check('update customer case', st == 200 and j.get('ok'), (st, j))
        st, cu = cli.json('GET', '/api/customers')
        check('list customers', st == 200 and len(cu.get('items', [])) == 1 and cu['items'][0].get('region') == 'EU', cu)

        # socials in settings + site-config
        st, j = cli.json('PUT', '/api/settings', {'social_linkedin': 'https://linkedin.com/company/acme', 'social_facebook': 'https://facebook.com/acme', 'social_wechat': 'AcmeWeChat', 'social_x': '', 'social_custom': json.dumps([{'name': 'Discord', 'url': 'https://discord.gg/acme'}])})
        check('save social settings', st == 200 and j.get('ok'), (st, j))
        st, sc = cli.json('GET', '/api/site-config', auth=False)
        plats = [x.get('platform') for x in (sc.get('socials') or [])]
        check('site-config exposes socials list', st == 200 and 'linkedin' in plats and 'wechat' in plats and 'Discord' in plats and 'x' not in plats, plats)
        check('site-config hides empty socials', len(plats) == 4, plats)

        # product inquiry via public endpoint (B2B fields)
        st, j = cli.json('POST', '/api/inquiry', {'name': 'Buyer One', 'email': 'buyer@example.org', 'message': 'Need price for 2000 pcs', 'product_id': item['id'], 'quantity': '2000', 'target_country': 'Germany', 'budget': 'USD 5000', 'moq_ok': 'yes', 'inquiry_type': 'quotation', '_t': int(time.time() * 1000)}, auth=False)
        check('public inquiry accepts product/quantity fields', st == 200 and j.get('ok'), (st, j))
        st, inq = cli.json('GET', '/api/inquiries')
        last = inq['items'][0] if inq.get('items') else {}
        check('inquiry stores product name & B2B fields', last.get('product_id') == item['id'] and last.get('product_name') == 'LED Flood Light 100W' and last.get('quantity') == '2000' and last.get('target_country') == 'Germany', last)
        st, j = cli.json('PUT', '/api/inquiries/%d' % last['id'], {'status': 'quoted', 'priority': 'high', 'assigned_to': 'admin', 'next_follow_at': '2026-12-30 10:00', 'lost_reason': ''})
        check('inquiry funnel status + priority saved', st == 200, (st, j))
        st, det = cli.json('GET', '/api/inquiries/%d' % last['id'])
        check('inquiry detail reflects funnel fields', det.get('inquiry', {}).get('status') == 'quoted' and det.get('inquiry', {}).get('priority') == 'high', det.get('inquiry', {}).get('status'))

        # custom pages CRUD + render endpoint
        st, j = cli.json('POST', '/api/pages', {'name': 'Products overview', 'type': 'products'})
        check('create custom page', st == 200 and j.get('ok') and j.get('page_file') == 'products-overview.html', (st, j))
        pgid = j.get('id', 0)
        st, j = cli.json('PUT', '/api/pages/%d' % pgid, {'html': '<!doctype html><html><head><title>P</title></head><body><div data-site-render="products" data-site-src="products"></div></body></html>'})
        check('update custom page html', st == 200, (st, j))
        st, lst = cli.json('GET', '/api/pages')
        check('list custom pages', st == 200 and len(lst.get('items', [])) == 1, lst)
        st, rr = cli.json('GET', '/api/render/products', auth=False)
        check('render endpoint returns product cards HTML', st == 200 and 'prd-card' in (rr.get('html') or '') and 'LED Flood Light 100W' in (rr.get('html') or ''), (st, (rr.get('html') or '')[:120]))
        st, rr = cli.json('GET', '/api/render/customers', auth=False)
        check('render endpoint returns customer cards', st == 200 and 'Northwind Labs' in (rr.get('html') or ''), (st, (rr.get('html') or '')[:120]))
        st, rr = cli.json('GET', '/api/render/socials', auth=False)
        check('render endpoint returns socials', st == 200 and 'LinkedIn' in (rr.get('html') or ''), (st, (rr.get('html') or '')[:120]))
        st, rr = cli.json('GET', '/api/render/product-detail?slug=led-flood-light-100w', auth=False)
        check('render product detail by slug', st == 200 and 'LED Flood Light 100W' in (rr.get('html') or '') and '100W' in (rr.get('html') or ''), (st, (rr.get('html') or '')[:120]))

        # --- SEO helpers (configured-free behavior is explicit, not crashing)
        st, j = cli.json('GET', '/api/seo/crawlers')
        check('crawlers endpoint explains missing accessLogPath', st == 200 and '未配置' in (j.get('error') or ''), j)
        st, j = cli.json('GET', '/api/seo/file?name=robots.txt')
        check('read robots.txt through SEO file API', st == 200 and 'Sitemap:' in j.get('_raw', ''), st)
        st, j = cli.json('GET', '/api/seo/file?name=../config.json')
        check('SEO file API rejects traversal', st == 400, st)
        st, w = cli.json('GET', '/api/widget-status')
        check('widget-status scans siteRoot (no cs widget installed)', st == 200 and w.get('pages', 0) > 3 and w.get('installed', 0) == 0, w)
        st, j = cli.json('GET', '/ai-cs-admin')
        check('smart CS disabled => 404 text', st == 404, st)
        st, j = cli.json('GET', '/api/cs/admin/stats')
        check('smart CS api proxy disabled => 503', st == 503, (st, j))

        # --- CS lead internal endpoint
        st, j = cli.json('POST', '/api/internal/cs-lead', {'name': 'CS Lead', 'email': 'lead@example.org', 'note': 'chat lead'}, auth=False)
        check('internal cs-lead rejects missing secret (403)', st == 403, st)
        st, j = cli.json('POST', '/api/internal/cs-lead', {'name': 'CS Lead', 'email': 'lead@example.org', 'note': 'chat lead'}, headers=None, auth=False) if False else (None, None)
        r = urllib.request.Request(base + '/api/internal/cs-lead', data=json.dumps({'name': 'CS Lead', 'email': 'lead@example.org', 'note': 'chat lead'}).encode(), headers={'Content-Type': 'application/json', 'x-cms-internal': INTERNAL}, method='POST')
        with urllib.request.urlopen(r, timeout=20) as resp:
            lj = json.loads(resp.read().decode())
        check('internal cs-lead creates inquiry with default page', lj.get('ok') and bool(lj.get('id')), lj)

        # --- users / roles
        st, j = cli.json('POST', '/api/users', {'username': 'editor1', 'password': 'Editor#123', 'role': 'editor', 'display_name': 'Editor One'})
        check('admin creates editor user', st == 200 and j.get('ok'), (st, j))
        cli2 = Client(base)
        st, lj = cli2.json('POST', '/api/login', {'username': 'editor1', 'password': 'Editor#123'}, auth=False)
        cli2.token = lj.get('token', '')
        st, j = cli2.json('GET', '/api/inquiries')
        check('editor blocked from inquiries (403)', st == 403, st)
        st, j = cli2.json('PUT', '/api/settings', {'inject_head': '<script>x</script>'})
        check('editor blocked from head injection (403)', st == 403, st)
        st, me2 = cli2.json('GET', '/api/me')
        check('editor can read own profile', st == 200 and me2.get('user', {}).get('role') == 'editor', me2)

        # --- backups & search & audit
        st, j = cli.json('POST', '/api/backups/create', {})
        check('create DB backup', st == 200 and j.get('ok') and j.get('name', '').startswith('cms-manual-'), (st, j))
        st, bl = cli.json('GET', '/api/backups')
        check('list backups', st == 200 and len(bl.get('items', [])) >= 1, bl)
        st, sr = cli.json('GET', '/api/search?q=Template')
        check('global search finds article', st == 200 and any('Templates' in x.get('title', '') for x in sr.get('articles', [])), sr.get('articles'))
        st, al = cli.json('GET', '/api/audit-logs?limit=50')
        check('audit logs recorded', st == 200 and al.get('total', 0) >= 3, al.get('total'))

        # --- role-based static-source hygiene: no baked-in sites/domains
        banned = re.compile(r'jiewaitech|nbshunyikeji|界外出海|/opt/jiwai|/var/www|172\.23\.0\.1|onda-i18n|jw-pages', re.I)
        for rel in ('server.js', 'build.py', 'config.js', 'assets/site-runtime.js', 'public/index.html', 'schema.sql', 'config.example.json', 'templates/aeline/template.json'):
            txt = open(os.path.join(APP, rel), encoding='utf-8').read()
            hits = banned.findall(txt)
            check('no baked-in site/domain in ' + rel, not hits, hits[:5])
        check('server.js requires config-driven paths', 'require(\'./config\')' in open(os.path.join(APP, 'server.js'), encoding='utf-8').read())
    finally:
        try:
            proc.terminate()
            proc.wait(timeout=8)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass
        logf.close()
        if '--keep' in sys.argv:
            print('kept temp dir:', tmp)
        else:
            shutil.rmtree(tmp, ignore_errors=True)

    print('\n==== SUMMARY: %d passed, %d failed ====' % (len(passed), len(failed)))
    for n, d in failed:
        print('FAILED:', n, '::', str(d)[:300])
    return 1 if failed else 0

if __name__ == '__main__':
    sys.exit(main())
