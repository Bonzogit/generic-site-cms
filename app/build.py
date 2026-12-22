#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Generic Template CMS v2 — static site builder.

Usage:
  python3 build.py [--config /path/to/config.json]
  python3 build.py [--config ...] --preview-article <id>   # render one article to stdout

Everything site-specific comes from config (config.json / env) and from the database:
  - config: dbPath, siteRoot, templatesDir, uploadDir, uploadUrlPath, siteUrl
  - settings table: template_id, site_url, site_name, site_description,
                    contact_email, site_phone, theme_*, staging_mode, inject_head/body, indexnow_key
  - templates/<template_id>/template.json : the template contract (see docs/TEMPLATE_INTEGRATION.md)

No domain, site name, template id or absolute path is hard-coded here.
"""
import argparse
import datetime
import html as H
import json
import os
import re
import shutil
import sqlite3
import sys
import urllib.parse

ROOT = os.path.dirname(os.path.abspath(__file__))

# Social platforms supported by the admin (mirrors server.js SOCIAL_PLATFORMS)
SOCIAL_DEFS = [
    ('social_wechat', 'wechat', '微信公众号', '国内'), ('social_video_account', 'video_account', '微信视频号', '国内'),
    ('social_weibo', 'weibo', '微博', '国内'), ('social_xiaohongshu', 'xiaohongshu', '小红书', '国内'),
    ('social_douyin', 'douyin', '抖音', '国内'), ('social_bilibili', 'bilibili', '哔哩哔哩', '国内'),
    ('social_zhihu', 'zhihu', '知乎', '国内'), ('social_kuaishou', 'kuaishou', '快手', '国内'),
    ('social_toutiao', 'toutiao', '今日头条', '国内'),
    ('social_facebook', 'facebook', 'Facebook', '海外'), ('social_instagram', 'instagram', 'Instagram', '海外'),
    ('social_linkedin', 'linkedin', 'LinkedIn', '海外'), ('social_youtube', 'youtube', 'YouTube', '海外'),
    ('social_x', 'x', 'X（Twitter）', '海外'), ('social_tiktok', 'tiktok', 'TikTok', '海外'),
    ('social_pinterest', 'pinterest', 'Pinterest', '海外'), ('social_threads', 'threads', 'Threads', '海外'),
    ('social_reddit', 'reddit', 'Reddit', '海外'), ('social_vk', 'vk', 'VK', '海外'),
    ('social_line', 'line', 'LINE', '海外'), ('social_telegram', 'telegram', 'Telegram', '海外'),
    ('social_snapchat', 'snapchat', 'Snapchat', '海外'), ('social_whatsapp_group', 'whatsapp_group', 'WhatsApp Business / 群', '海外'),
]

# ----------------------------------------------------------------------------- config
def _cfg_file(explicit):
    p = explicit or os.environ.get('CMS_CONFIG') or os.path.join(ROOT, 'config.json')
    p = os.path.abspath(p)
    if os.path.exists(p):
        with open(p, encoding='utf-8') as f:
            return json.load(f) or {}
    return {}

def _resolve(p):
    p = str(p or '.')
    return p if os.path.isabs(p) else os.path.abspath(os.path.join(ROOT, p))

def load_config(explicit=None):
    f = _cfg_file(explicit)
    def pick(env, key, default):
        v = os.environ.get(env)
        if v is not None and v != '':
            return v
        v = f.get(key)
        if v is not None and v != '':
            return v
        return default
    data_dir = _resolve(pick('DATA_DIR', 'dataDir', os.path.join(ROOT, 'data')))
    upload_url_path = '/' + str(pick('UPLOAD_URL_PATH', 'uploadUrlPath', 'cms-uploads')).strip('/')
    return {
        'configFile': os.path.abspath(explicit or os.environ.get('CMS_CONFIG') or os.path.join(ROOT, 'config.json')),
        'dbPath': _resolve(pick('DB_PATH', 'dbPath', os.path.join(data_dir, 'cms.db'))),
        'siteRoot': _resolve(pick('SITE_ROOT', 'siteRoot', os.path.join(ROOT, 'site'))),
        'templatesDir': _resolve(pick('TEMPLATES_DIR', 'templatesDir', os.path.join(ROOT, 'templates'))),
        'uploadDir': _resolve(pick('UPLOAD_DIR', 'uploadDir', os.path.join(data_dir, 'uploads'))),
        'uploadUrlPath': upload_url_path,
        'siteUrl': str(pick('SITE_URL', 'siteUrl', '')).rstrip('/'),
        'csBaseUrl': str(pick('CS_BASE_URL', 'csBaseUrl', '')).rstrip('/'),
        'siteConfigFile': os.path.join(os.path.dirname(os.path.abspath(explicit or os.environ.get('CMS_CONFIG') or os.path.join(ROOT, 'config.json'))), 'site-config.json'),
        'siteApiBase': str(pick('SITE_API_BASE', 'siteApiBase', '')).rstrip('/'),
        'template': os.environ.get('CMS_TEMPLATE', ''),
    }

def db_conn(db_path):
    if not os.path.exists(db_path):
        raise SystemExit('database not found: ' + db_path)
    con = sqlite3.connect(db_path)
    con.row_factory = sqlite3.Row
    return con

# ----------------------------------------------------------------------------- helpers
def esc(s):
    return H.escape(str(s or ''))

def esc_attr(s):
    return H.escape(str(s or ''), quote=True)

SKIP_SCRIPT_RE = re.compile(r'\s*<script[^>]*src="/nb-[^"]*"[^>]*>\s*</script>', re.I)

def strip_old_scripts(h):
    return SKIP_SCRIPT_RE.sub('', h)

def find_balanced_div(h, start):
    """start points at '<div'; return index right after its matching '</div>' (exclusive)."""
    if not h.startswith('<div', start):
        i = h.find('<div', start)
        if i < 0:
            return -1
        start = i
    depth = 0
    for m in re.finditer(r'<div\b|</div\s*>', h[start:], re.I):
        if m.group(0).lower().startswith('</'):
            depth -= 1
            if depth == 0:
                return start + m.end()
        else:
            depth += 1
    return -1

def set_title(h, title):
    if re.search(r'<title[^>]*>[\s\S]*?</title>', h, re.I):
        return re.sub(r'<title[^>]*>[\s\S]*?</title>', '<title>' + esc(title) + '</title>', h, count=1, flags=re.I)
    return h.replace('</head>', '<title>' + esc(title) + '</title>\n</head>', 1)

def set_meta_desc(h, desc):
    new = '<meta content="' + esc_attr(desc) + '" name="description"/>'
    if re.search(r'<meta\b[^>]*name=["\']description["\'][^>]*>', h, re.I):
        return re.sub(r'<meta\b[^>]*name=["\']description["\'][^>]*>', lambda m: new, h, count=1, flags=re.I)
    return h.replace('</head>', new + '\n</head>', 1)

def inject_before_head_end(h, extra):
    if '</head>' in h:
        return h.replace('</head>', extra + '\n</head>', 1)
    return extra + h

def parse_dt(s):
    s = str(s or '').strip()
    if not s:
        return None
    for fmt in ('%Y-%m-%d %H:%M:%S', '%Y-%m-%d', '%Y-%m-%d %H:%M', '%Y-%m-%dT%H:%M:%S', '%Y-%m-%dT%H:%M'):
        try:
            return datetime.datetime.strptime(s[:19], fmt)
        except Exception:
            pass
    return None

def fmt_date(s, fmt='%B %d, %Y'):
    d = parse_dt(s)
    return d.strftime(fmt) if d else datetime.date.today().strftime(fmt)

def body_to_html(body):
    s = str(body or '').strip()
    if not s:
        return ''
    if re.search(r'<(p|h[1-6]|ul|ol|div|blockquote|table|figure)\b', s, re.I):
        return s
    parts = [p.strip() for p in re.split(r'\n\s*\n|\n', s) if p.strip()]
    return ''.join('<p>' + esc(p).replace('\n', '<br>') + '</p>' for p in parts)

def html_to_text(s):
    s = re.sub(r'<(script|style)\b[\s\S]*?</\1>', ' ', str(s or ''), flags=re.I)
    s = re.sub(r'<br\s*/?>|</p>|</h[1-6]>|</li>', '\n', s, flags=re.I)
    s = re.sub(r'<[^>]+>', ' ', s)
    s = H.unescape(s)
    return re.sub(r'[ \t]+', ' ', s).strip()

# ----------------------------------------------------------------------------- template
def load_manifest(cfg, st):
    tid = cfg.get('template') or st.get('template_id') or ''
    tdir = None
    if tid:
        tdir = os.path.join(cfg['templatesDir'], tid)
        if not os.path.exists(os.path.join(tdir, 'template.json')):
            raise SystemExit('template not found: ' + tdir)
    else:
        # Convenience: if exactly one template is installed, use it (never a baked-in default id).
        cands = []
        if os.path.isdir(cfg['templatesDir']):
            for name in sorted(os.listdir(cfg['templatesDir'])):
                if os.path.exists(os.path.join(cfg['templatesDir'], name, 'template.json')):
                    cands.append(name)
        if len(cands) == 1:
            tid = cands[0]
            tdir = os.path.join(cfg['templatesDir'], tid)
        else:
            raise SystemExit('no template selected: set settings.template_id (or env CMS_TEMPLATE); installed: ' + (', '.join(cands) or 'none'))
    with open(os.path.join(tdir, 'template.json'), encoding='utf-8') as f:
        manifest = json.load(f)
    manifest['id'] = manifest.get('id') or tid
    manifest['_dir'] = tdir
    manifest['_src'] = os.path.join(tdir, manifest.get('source', 'source'))
    if not os.path.isdir(manifest['_src']):
        raise SystemExit('template source dir missing: ' + manifest['_src'])
    return manifest

def apply_slots(h, page, con):
    for sl in page.get('slots', []):
        row = con.execute('SELECT content FROM page_copy WHERE page_file=? AND slot=?', (page['file'], sl['slot'])).fetchone()
        if row is not None:
            content = row['content']
        else:
            content = sl.get('default', '')
            con.execute('INSERT OR IGNORE INTO page_copy(page_file,slot,label,content) VALUES(?,?,?,?)',
                        (page['file'], sl['slot'], sl.get('label', sl['slot']), content))
        pat = sl.get('regex')
        if not pat:
            tag = sl.get('tag')
            if not tag:
                continue
            pat = r'(<' + re.escape(tag) + r'\b[^>]*>)([\s\S]*?)(</' + re.escape(tag) + r'>)'
        try:
            m = re.search(pat, h)
            if m and (m.lastindex or 0) >= 3:
                val = esc(content).replace('\n', '<br>')
                h = h[:m.start()] + m.group(1) + val + m.group(3) + h[m.end():]
        except Exception as e:
            print('slot replace error', page['file'], sl['slot'], e, file=sys.stderr)
    return h

def contact_replacements(manifest, st):
    email = st.get('contact_email') or ''
    phone = st.get('site_phone') or ''
    digits = re.sub(r'[^\d+]', '', phone) or phone
    out = []
    for item in manifest.get('contact', {}).get('replace', []):
        if isinstance(item, dict):
            pat, repl = item.get('pattern', ''), item.get('replace', '')
        else:
            pat, repl = item[0], item[1]
        if not pat:
            continue
        val = str(repl).replace('{email}', email).replace('{phone}', phone).replace('{phone_digits}', digits)
        out.append((pat, val))
    return out

def apply_contact_info(h, reps):
    for pat, val in reps:
        try:
            h = re.sub(pat, lambda m, v=val: v, h)
        except Exception as e:
            print('contact replace error', pat, e, file=sys.stderr)
    return h

# ----------------------------------------------------------------------------- FAQ
FAQ_CSS = '''
.site-faq{padding:5rem 0;background:var(--site-faq-bg,#f6f6f4)}
.site-faq-head{text-align:center;max-width:46rem;margin:0 auto 2rem}
.site-faq-head h2{font-size:clamp(1.8rem,3vw,2.6rem);font-weight:600;letter-spacing:-.03em;margin:.75rem 0}
.site-faq-head p{color:#585858;font-size:1rem;line-height:1.6}
.site-faq-list{max-width:52rem;margin:0 auto;display:flex;flex-direction:column;gap:.75rem}
.site-faq-item{border:1px solid #e2e2e2;border-radius:14px;background:#fff;padding:0 1.25rem}
.site-faq-item summary{list-style:none;cursor:pointer;display:flex;align-items:center;justify-content:space-between;gap:1rem;padding:1.1rem 0;font-weight:600;font-size:1.05rem;color:var(--text-color--text-primary,#111)}
.site-faq-item summary::-webkit-details-marker{display:none}
.site-faq-ico{flex:none;width:26px;height:26px;border-radius:50%;background:#f2f2f2;display:flex;align-items:center;justify-content:center;font-size:16px;line-height:1;color:#333;transition:transform .2s}
.site-faq-item[open] .site-faq-ico{transform:rotate(45deg)}
.site-faq-a{padding:0 0 1.2rem;color:#474747;line-height:1.75;font-size:.98rem}
'''

SITE_BLOCKS_CSS = """
.site-products,.site-customers{padding:64px 20px;max-width:1200px;margin:0 auto;font-family:inherit}
.site-products-head,.site-customers-head{text-align:center;margin-bottom:32px}
.site-products-head h2,.site-customers-head h2{font-size:clamp(1.6rem,2.6vw,2.2rem);font-weight:600;letter-spacing:-.02em;margin:0 0 8px}
.site-products-head p,.site-customers-head p{color:#666;margin:0}
.site-product-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:22px}
.site-product-card{display:flex;flex-direction:column;border:1px solid #e6e8ee;border-radius:14px;overflow:hidden;text-decoration:none;color:inherit;background:#fff;transition:box-shadow .2s,transform .2s}
.site-product-card:hover{box-shadow:0 10px 30px rgba(15,23,42,.08);transform:translateY(-2px)}
.site-product-card img{width:100%;height:210px;object-fit:cover;background:#f4f6fa}
.site-product-card h3{font-size:1.02rem;font-weight:600;margin:14px 16px 4px}
.site-product-model{font-size:.82rem;color:#7a8090;margin:0 16px}
.site-product-card p{font-size:.86rem;color:#555;line-height:1.6;margin:8px 16px 0;flex:1}
.site-product-moq{font-size:.78rem;color:#0a5cfc;margin:12px 16px 16px;font-weight:600}
.site-customer-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:22px}
.site-customer-card{border:1px solid #e6e8ee;border-radius:14px;padding:20px;background:#fff}
.site-customer-card img{height:36px;width:auto;max-width:140px;object-fit:contain;display:block;margin-bottom:10px}
.site-customer-card h3{font-size:1.02rem;margin:0 0 4px}
.site-customer-meta{font-size:.82rem;color:#7a8090}
.site-customer-card p{font-size:.86rem;color:#555;line-height:1.6;margin:8px 0 0}
.prd-detail{display:grid;grid-template-columns:1.05fr 1fr;gap:34px;max-width:1160px;margin:0 auto;padding:40px 20px;font-family:inherit}
.prd-hero img{width:100%;border-radius:16px;border:1px solid #eef0f5}
.prd-gallery{display:flex;gap:8px;margin-top:8px;flex-wrap:wrap}
.prd-gallery img{width:72px;height:72px;object-fit:cover;border-radius:10px;cursor:pointer}
.prd-info h1{font-size:clamp(1.6rem,2.6vw,2.2rem);margin:0 0 10px}
.prd-tags{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px}
.prd-tags span{font-size:.78rem;background:#f1f4fa;border-radius:999px;padding:3px 10px;color:#4b5563}
.prd-lead{color:#444;line-height:1.75}
.prd-info h2{font-size:1.08rem;margin:22px 0 8px}
.prd-specs{width:100%;border-collapse:collapse;font-size:.9rem}
.prd-specs th,.prd-specs td{border:1px solid #e6e8ee;padding:8px 12px;text-align:left}
.prd-specs th{background:#f8f9fc;width:38%;font-weight:600}
.prd-info ul{padding-left:20px;line-height:1.9;font-size:.93rem}
.site-faq-item{border:1px solid #e2e2e2;border-radius:14px;background:#fff;margin-bottom:10px;padding:0 1.2rem}
.site-faq-item summary{list-style:none;cursor:pointer;display:flex;align-items:center;justify-content:space-between;gap:1rem;padding:1rem 0;font-weight:600;font-size:1.02rem}
.site-faq-item summary::-webkit-details-marker{display:none}
.site-faq-a{padding:0 0 1rem;color:#474747;line-height:1.75;font-size:.95rem}
.site-socials{display:flex;gap:10px 16px;flex-wrap:wrap}
.site-social-item{font-size:.86rem;color:#4b5563}
@media(max-width:860px){.site-product-grid,.site-customer-grid{grid-template-columns:repeat(2,1fr)}.prd-detail{grid-template-columns:1fr}}
@media(max-width:560px){.site-product-grid,.site-customer-grid{grid-template-columns:1fr}}
"""

def build_faq_block(faqs, cfg, esc_fn=esc):
    items = []
    for f in faqs:
        items.append(
            '<details class="site-faq-item"><summary>' + esc_fn(f['question']) +
            '<span class="site-faq-ico">+</span></summary><div class="site-faq-a">' +
            esc_fn(f['answer']).replace('\n', '<br>') + '</div></details>'
        )
    if not items:
        return ''
    return ('\n<section class="section_faq site-faq" id="site-faq"><div class="padding-global"><div class="container-large">'
            '<div class="site-faq-head"><div class="tag"><div class="dot-square"></div><div>FAQ</div></div>'
            '<h2>' + esc_fn(cfg.get('heading', 'Frequently asked questions')) + '</h2>'
            '<p>' + esc_fn(cfg.get('subheading', '')) + '</p></div>'
            '<div class="site-faq-list">' + ''.join(items) + '</div></div></div></section>\n')

# ----------------------------------------------------------------------------- articles
def find_card_snippet(list_inner):
    for marker in ('<div role="listitem"', '<div class="w-dyn-item"', '<article', '<div'):
        i = list_inner.find(marker)
        if i >= 0:
            end = find_balanced_div(list_inner, i) if marker.startswith('<div') else -1
            if end > i:
                return list_inner[i:end]
    return ''

def render_card(snippet, article, acfg):
    title = esc(article['title'])
    url = 'post_' + urllib.parse.quote(str(article['slug'])) + '.html'
    date = fmt_date(article.get('published_at') or article.get('created_at'), acfg.get('date_format', '%B %d, %Y'))
    cover = article.get('cover_image') or ''
    out = snippet
    # link
    link_re = acfg.get('card_link') or r'href="[^"]*"'
    out = re.sub(link_re, lambda m: 'href="' + url + '"', out, count=1)
    # date
    date_re = acfg.get('card_date') or r'(<div class="text-base text-color-secondary">)[\s\S]*?(</div>)'
    out = re.sub(date_re, lambda m: m.group(1) + date + m.group(2), out, count=1)
    # title
    title_re = acfg.get('card_title') or r'<h3[^>]*>[\s\S]*?</h3>'
    out = re.sub(title_re, lambda m: '<h3>' + title + '</h3>', out, count=1)
    # cover
    img_class = acfg.get('card_img_class') or 'img'
    if cover:
        im = re.search(r'<img\b[^>]*class="[^"]*\b' + re.escape(img_class) + r'\b[^>]*>', out, re.I)
        if im:
            tag = re.sub(r'src="[^"]*"', 'src="' + esc_attr(cover) + '"', im.group(0), count=1)
            tag = re.sub(r'srcset="[^"]*"', '', tag)
            if 'alt="' not in tag:
                tag = tag[:-1] + ' alt="' + esc_attr(article['title']) + '">'
            out = out[:im.start()] + tag + out[im.end():]
    return out

def render_article_detail(tpl, article, st, manifest, site_url, preview=False):
    acfg = manifest.get('articles', {})
    title = article['title'] or 'Untitled'
    site_name = st.get('site_name') or manifest.get('name', '')
    seo_title = article.get('seo_title') or (title + (' | ' + site_name if site_name else ''))
    desc = article.get('seo_description') or article.get('excerpt') or article.get('geo_description') or ''
    h = strip_old_scripts(tpl)
    h = set_title(h, seo_title)
    h = set_meta_desc(h, desc)
    # h1
    h = re.sub(r'(<h1\b[^>]*>)([\s\S]*?)(</h1>)', lambda m: m.group(1) + esc(title) + m.group(3), h, count=1)
    # date tag in hero
    date_re = acfg.get('detail_date') or r'(<div[^>]*class="tag"[^>]*><div class="dot-square"></div><div>)([\s\S]*?)(</div></div>)'
    date_txt = fmt_date(article.get('published_at') or article.get('created_at'), acfg.get('date_format', '%B %d, %Y'))
    h = re.sub(date_re, lambda m: m.group(1) + date_txt + m.group(3), h, count=1)
    # body container
    body_cls = acfg.get('detail_body') or 'w-richtext'
    rx = re.search(r'<div[^>]*class="[^"]*\b' + re.escape(body_cls) + r'\b[^"]*"[^>]*>', h)
    if rx:
        end = find_balanced_div(h, rx.start())
        if end > rx.start():
            inner = body_to_html(article.get('body'))
            h = h[:rx.start()] + rx.group(0) + inner + '</div>' + h[end:]
    # cover image
    cover = article.get('cover_image') or ''
    if cover:
        img_class = acfg.get('detail_img_class') or 'img'
        def repl_img(m):
            tag = m.group(0)
            if re.search(r'class="[^"]*\b' + re.escape(img_class) + r'\b', tag):
                tag = re.sub(r'src="[^"]*"', 'src="' + esc_attr(cover) + '"', tag, count=1)
                tag = re.sub(r'srcset="[^"]*"', '', tag)
                tag = re.sub(r'\s+sizes="[^"]*"', '', tag)
            return tag
        h = re.sub(r'<img\b[^>]*>', repl_img, h)
    # canonical / og / JSON-LD
    pattern = acfg.get('output_pattern', 'post_{slug}.html')
    out_name = pattern.replace('{slug}', urllib.parse.quote(str(article['slug'])))
    canon = site_url + '/' + out_name
    head_extra = '<link rel="canonical" href="' + esc_attr(canon) + '"/>\n'
    head_extra += '<meta property="og:type" content="article"/>\n<meta property="og:title" content="' + esc_attr(seo_title) + '"/>\n<meta property="og:description" content="' + esc_attr(desc) + '"/>\n<meta property="og:url" content="' + esc_attr(canon) + '"/>\n'
    if cover:
        head_extra += '<meta property="og:image" content="' + esc_attr(cover) + '"/>\n'
    ld = {
        '@context': 'https://schema.org', '@type': 'Article', 'headline': title,
        'description': desc,
        'datePublished': str(article.get('published_at') or article.get('created_at') or ''),
        'dateModified': str(article.get('updated_at') or article.get('published_at') or ''),
        'author': {'@type': 'Organization', 'name': site_name},
        'publisher': {'@type': 'Organization', 'name': site_name},
        'mainEntityOfPage': canon,
    }
    if cover:
        ld['image'] = cover
    head_extra += '<script type="application/ld+json">' + json.dumps(ld, ensure_ascii=False) + '</script>\n'
    if preview:
        head_extra += '<meta name="robots" content="noindex,nofollow"/>\n'
    return inject_before_head_end(h, head_extra)

# ----------------------------------------------------------------------------- optional B2B catalog (products / categories / customers)
PRODUCT_TOKENS = ('product_detail_html', 'name', 'slug', 'category', 'subcategory', 'brand', 'model', 'sku', 'price', 'moq',
                  'summary', 'description', 'description_html', 'image', 'gallery', 'gallery_html',
                  'pdf', 'video', 'features', 'features_html', 'specs', 'specs_html', 'tags', 'applications',
                  'certifications', 'custom_options', 'keywords', 'seo_title', 'seo_description',
                  'geo_description', 'category_url', 'inquiry_url', 'published_at', 'updated_at')

def _split_lines(v):
    return [x.strip() for x in re.split(r'[\n,]+', str(v or '')) if x.strip()]

def _specs_to_html(p):
    specs = p.get('specs') or ''
    rows = []
    if re.search(r'<(table|tr|dl)\b', str(specs), re.I):
        return str(specs)
    for ln in str(specs).split('\n'):
        ln = ln.strip()
        if not ln:
            continue
        if re.match(r'^[-*]\s+', ln):
            rows.append('<li>' + esc(re.sub(r'^[-*]\s+', '', ln)) + '</li>')
            continue
        if '|' in ln:
            k, _, v = ln.partition('|')
            rows.append('<tr><th>' + esc(k.strip()) + '</th><td>' + esc(v.strip()) + '</td></tr>')
        elif ':' in ln or '：' in ln:
            k, _, v = re.split(r'[:：]', ln, 1)[0], None, re.split(r'[:：]', ln, 1)[1]
            rows.append('<tr><th>' + esc(k.strip()) + '</th><td>' + esc(v.strip()) + '</td></tr>')
        else:
            rows.append('<li>' + esc(ln) + '</li>')
    if not rows:
        return ''
    if any(r.startswith('<tr>') for r in rows):
        return '<table class="site-specs-table">' + ''.join(rows) + '</table>'
    return '<ul class="site-specs-list">' + ''.join(rows) + '</ul>'

def _features_to_html(p):
    v = p.get('features') or ''
    if not v.strip():
        return ''
    if re.search(r'<(ul|ol|li|p|div)\b', v, re.I):
        return v
    return '<ul class="site-features-list">' + ''.join('<li>' + esc(x) + '</li>' for x in _split_lines(v)) + '</ul>'

def fill_tokens(tpl, vals):
    out = tpl
    for k in PRODUCT_TOKENS:
        if k == 'product_detail_html':
            continue
        out = out.replace('{{' + k + '}}', vals.get(k, ''))
    return out

def product_url_of(p, pcfg):
    pat = pcfg.get('output_pattern') or 'product_{slug}.html'
    return pat.replace('{slug}', urllib.parse.quote(str(p.get('slug') or '')))

def product_vals(p, site_url, pcfg, st):
    cat = p.get('category') or ''
    cat_map = pcfg.get('category_url_pattern') or ''
    cat_url = ''
    if cat and cat_map:
        cat_slug = pcfg.get('_cat_slugs', {}).get(cat) or re.sub(r'[^a-z0-9]+', '-', cat.lower()).strip('-')
        cat_url = (site_url + '/' if site_url else '') + cat_map.replace('{slug}', urllib.parse.quote(cat_slug))
    gallery = _split_lines(p.get('gallery'))
    gallery_html = ''
    if gallery:
        gallery_html = '<div class="site-gallery">' + ''.join('<img src="' + esc_attr(g) + '" alt="' + esc_attr(p.get('name') or '') + '">' for g in gallery) + '</div>'
    price = str(p.get('price') or '')
    if str(st.get('product_show_price', '0')) != '1':
        price = ''
    return {
        'name': esc(p.get('name') or ''), 'slug': urllib.parse.quote(str(p.get('slug') or '')),
        'category': esc(cat), 'subcategory': esc(p.get('subcategory') or ''),
        'brand': esc(p.get('brand') or ''), 'model': esc(p.get('model') or ''), 'sku': esc(p.get('sku') or ''),
        'price': esc(price), 'moq': esc(p.get('moq') or ''),
        'summary': esc(p.get('summary') or ''),
        'description': esc(p.get('description') or '').replace('\n', '<br>'),
        'description_html': body_to_html(p.get('description') or ''),
        'image': esc_attr(p.get('image') or ''), 'gallery': esc_attr('\n'.join(gallery)), 'gallery_html': gallery_html,
        'pdf': esc_attr(p.get('pdf') or ''), 'video': esc_attr(p.get('video') or ''),
        'features': esc(p.get('features') or ''), 'features_html': _features_to_html(p),
        'specs': esc(p.get('specs') or ''), 'specs_html': _specs_to_html(p),
        'tags': esc(p.get('tags') or ''), 'applications': esc(p.get('applications') or ''),
        'certifications': esc(p.get('certifications') or ''), 'custom_options': esc(p.get('custom_options') or ''),
        'keywords': esc(p.get('keywords') or ''),
        'seo_title': esc(p.get('seo_title') or p.get('name') or ''),
        'seo_description': esc_attr(p.get('seo_description') or p.get('summary') or ''),
        'geo_description': esc(p.get('geo_description') or ''),
        'category_url': esc_attr(cat_url),
        'inquiry_url': esc_attr((pcfg.get('inquiry_page') or 'contact.html').lstrip('/')),
        'published_at': esc(str(p.get('created_at') or '')), 'updated_at': esc(str(p.get('updated_at') or '')),
    }

def replace_balanced_el(h, open_marker, replacement):
    """Replace the first element starting with open_marker (balanced divs, or until </main> for main)."""
    si = h.find(open_marker)
    if si < 0:
        return h
    tag = 'main' if open_marker.lower().startswith('<main') else 'div'
    if tag == 'main':
        end = h.lower().find('</main>', si)
        if end < 0:
            return h
        end += len('</main>')
    else:
        end = find_balanced_div(h, si)
        if end <= si:
            return h
    m = re.search(r'<[a-zA-Z][^>]*>', h[si:si + max(len(open_marker), 80)])
    open_tag = m.group(0) if m else open_marker
    return h[:si] + open_tag + replacement + h[end:]

def render_product_detail(tpl, p, site_url, out_name, pcfg, st):
    vals = product_vals(p, site_url, pcfg, st)
    h = fill_tokens(strip_old_scripts(tpl), vals).replace('{{product_detail_html}}', render_product_detail_snippet(p, st))
    title = p.get('seo_title') or p.get('name') or ''
    h = set_title(h, title)
    if p.get('seo_description') or p.get('summary'):
        h = set_meta_desc(h, p.get('seo_description') or p.get('summary') or '')
    canon = (site_url + '/' + out_name) if site_url else out_name
    head_extra = '<link rel="canonical" href="' + esc_attr(canon) + '"/>\n<meta property="og:title" content="' + esc_attr(title) + '"/>\n<meta property="og:url" content="' + esc_attr(canon) + '"/>\n'
    if p.get('summary') or p.get('seo_description'):
        head_extra += '<meta property="og:description" content="' + esc_attr(p.get('seo_description') or p.get('summary') or '') + '"/>\n'
    if p.get('image'):
        head_extra += '<meta property="og:image" content="' + esc_attr(p['image']) + '"/>\n'
    ld = {'@context': 'https://schema.org', '@type': 'Product', 'name': p.get('name') or '',
          'description': p.get('seo_description') or p.get('summary') or '', 'sku': p.get('sku') or p.get('slug') or ''}
    if p.get('brand'):
        ld['brand'] = {'@type': 'Brand', 'name': p['brand']}
    if p.get('model'):
        ld['model'] = p['model']
    if p.get('image'):
        ld['image'] = [p['image']] + _split_lines(p.get('gallery'))[:4]
    if p.get('price') and str(st.get('product_show_price', '0')) == '1':
        cur = str(st.get('product_currency') or 'USD').strip() or 'USD'
        num = re.sub(r'[^0-9.]', '', str(p.get('price')))
        if num:
            ld['offers'] = {'@context': 'https://schema.org', '@type': 'Offer', 'priceCurrency': cur, 'price': num, 'availability': 'https://schema.org/InStock'}
    if p.get('category'):
        ld['category'] = p['category']
    head_extra += '<script type="application/ld+json">' + json.dumps(ld, ensure_ascii=False) + '</script>\n'
    return inject_before_head_end(h, head_extra)

def render_product_detail_snippet(p, st):
    """Full product detail block as HTML (for /html/product-<slug>.html static fallback)."""
    name = esc(p.get('name') or '')
    specs_html = _specs_to_html(p)
    feats = _split_lines(p.get('features'))
    gallery = _split_lines(p.get('gallery'))
    price = str(p.get('price') or '') if str(st.get('product_show_price', '0')) == '1' else ''
    meta = []
    for k, label in (('category', 'Category'), ('subcategory', 'Subcategory'), ('brand', 'Brand'), ('model', 'Model'), ('sku', 'SKU'), ('moq', 'MOQ')):
        if p.get(k):
            meta.append('<span>' + esc(label) + ': ' + esc(p.get(k)) + '</span>')
    return ('<div class="prd-detail">' +
            ('<div class="prd-hero"><img src="' + esc_attr(p.get('image') or '') + '" alt="' + esc_attr(p.get('name') or '') + '">' +
             ('<div class="prd-gallery">' + ''.join('<img src="' + esc_attr(g) + '" alt="">' for g in gallery) + '</div>' if gallery else '') + '</div>') if p.get('image') else '' +
            '<div class="prd-info"><h1>' + name + '</h1>' +
            ('<div class="prd-tags">' + ''.join(meta) + '</div>') +
            ('<p class="prd-lead">' + esc(p.get('summary') or '') + '</p>' if p.get('summary') else '') +
            ('<p><b>Price:</b> ' + esc(price) + '</p>' if price else '') +
            ('<p><a href="' + esc_attr(p['pdf']) + '" target="_blank" rel="noopener">Download datasheet (PDF)</a></p>' if p.get('pdf') else '') +
            ('<h2>Key Features</h2><ul>' + ''.join('<li>' + esc(x) + '</li>' for x in feats) + '</ul>' if feats else '') +
            ('<h2>Specifications</h2>' + specs_html if specs_html else '') +
            ('<h2>Applications</h2><p>' + esc(p.get('applications') or '').replace('\n', '<br>') + '</p>' if p.get('applications') else '') +
            ('<p><b>Certifications:</b> ' + esc(p.get('certifications') or '') + '</p>' if p.get('certifications') else '') +
            ('<p><b>Customization:</b> ' + esc(p.get('custom_options') or '') + '</p>' if p.get('custom_options') else '') +
            ('<p><a href="' + esc_attr(p['video']) + '" target="_blank" rel="noopener">Watch video</a></p>' if p.get('video') else '') +
            ('<h2>Description</h2><div class="prd-desc">' + esc(p.get('description') or '').replace('\n', '<br>') + '</div>' if p.get('description') else '') +
            '</div></div>')

def _card_datalist(vals, extra=''):
    return ' '.join('data-' + k + '="' + esc_attr(vals.get(k, '')) + '"' for k in
                    ('name', 'slug', 'category', 'subcategory', 'brand', 'model', 'sku', 'summary', 'image', 'features', 'specs', 'tags', 'recommend', 'price', 'moq')) + (' ' + extra if extra else '')

def render_product_list(tpl, template_h, products, cats, pcfg, site_url, st):
    """Fill a product list template: repeat the first card element inside the list block,
    substitute token attributes/placeholders, and render category filter buttons."""
    cat_by_name = {c.get('name'): c for c in cats}
    def one(p, snippet):
        v = product_vals(p, site_url, pcfg, st)
        v['recommend'] = '1' if int(p.get('recommend') or 0) else '0'
        url = (site_url + '/' if site_url else '') + product_url_of(p, pcfg)
        v['url'] = url
        s = fill_tokens(snippet, v)
        # replace the card's own href with the product page
        s = re.sub(r'href="(#|/product/[^"]*|\{\{url\}\})"', 'href="' + esc_attr(url) + '"', s, count=1)
        # token attributes
        for k in ('name', 'slug', 'category', 'subcategory', 'brand', 'model', 'sku', 'summary', 'image', 'features', 'specs', 'tags', 'recommend', 'price', 'moq'):
            val = v.get(k, '')
            if k == 'image' and val:
                s = s.replace('src=""', 'src="' + val + '"', 1)
                s = re.sub(r'src="\{\{' + k + r'\}\}"', 'src="' + val + '"', s)
            s = s.replace('data-field-' + k + '=""', 'data-field-' + k + '="' + val + '"')
            s = re.sub(r'data-' + k + r'="\{\{' + k + r'\}\}"', lambda m: 'data-' + k + '="' + val + '"', s)
            s = s.replace('{{' + k + '}}', val)
        s = s.replace('{{url}}', esc_attr(url))
        return s
    lt = pcfg.get('list_wrap') or '<div data-product-list'
    si = template_h.find(lt)
    if si < 0:
        return template_h
    end = find_balanced_div(template_h, si)
    if end <= si:
        return template_h
    inner = template_h[si:end]
    snip = ''
    for marker in ('<div data-product-card', '<article', '<div class="', '<li'):
        k = inner.find(marker)
        if k >= 0:
            e = find_balanced_div(inner, k) if marker != '<li' else inner.find('</li>', k) + 5
            if e > k:
                snip = inner[k:e]
                break
    if not snip:
        return template_h
    cards = ''.join(one(p, snip) for p in products)
    if not cards:
        cards = '<div class="site-empty" style="padding:20px">' + esc(pcfg.get('empty_text') or 'No products yet.') + '</div>'
    out = template_h[:si] + lt + cards + '</div>' + template_h[end:]
    # category filter: <a data-cat-filter="{{cat.slug}}">{{cat.name}}</a> repeated from a single anchor
    if 'data-cat-filter' in out:
        m = re.search(r'<a\b[^>]*data-cat-filter="[^"]*"[^>]*>[\s\S]*?</a>', out)
        if m:
            def cat_one(c):
                slug = c.get('slug') or ''
                url = (site_url + '/' if site_url else '') + (pcfg.get('category_url_pattern') or 'product-category_{slug}.html').replace('{slug}', urllib.parse.quote(slug))
                a = m.group(0)
                a = re.sub(r'href="[^"]*"', 'href="' + esc_attr(url) + '"', a, count=1)
                a = a.replace('{{cat.slug}}', esc_attr(slug)).replace('{{cat.name}}', esc(c.get('name') or '')).replace('{{cat.description}}', esc(c.get('description') or ''))
                return a
            allbtn = m.group(0)
            allbtn = re.sub(r'href="[^"]*"', 'href="' + esc_attr((site_url + '/' if site_url else '') + (pcfg.get('list_page') or 'products.html')) + '"', allbtn, count=1)
            allbtn = allbtn.replace('{{cat.slug}}', 'all').replace('{{cat.name}}', esc(pcfg.get('all_label') or 'All')).replace('{{cat.description}}', '')
            out = out.replace(m.group(0), allbtn + ''.join(cat_one(c) for c in cats))
    return out

def render_category_page(tpl, c, products, pcfg, site_url, st):
    v = {'cat.name': esc(c.get('name') or ''), 'cat.slug': esc_attr(c.get('slug') or ''),
         'cat.description': esc(c.get('description') or ''), 'cat.image': esc_attr(c.get('image') or ''),
         'cat.count': str(len(products))}
    out = fill_tokens(strip_old_scripts(tpl), v)
    return out

# ----------------------------------------------------------------------------- buildCUSTOMER_TOKENS = ('name', 'slug', 'industry', 'region', 'logo', 'website', 'cooperation_since', 'case_title', 'case_summary', 'case_body', 'case_body_html', 'case_image', 'testimonial', 'contact_name', 'contact_email')

def _customer_vals(c, url=''):
    v = {
        'name': esc(c.get('name') or ''), 'slug': esc_attr(c.get('slug') or ''),
        'industry': esc(c.get('industry') or ''), 'region': esc(c.get('region') or ''),
        'logo': esc_attr(c.get('logo') or ''), 'website': esc_attr(c.get('website') or ''),
        'cooperation_since': esc(c.get('cooperation_since') or ''),
        'case_title': esc(c.get('case_title') or c.get('name') or ''), 'case_summary': esc(c.get('case_summary') or ''),
        'case_body': esc(c.get('case_body') or ''), 'case_body_html': body_to_html(c.get('case_body') or ''),
        'case_image': esc_attr(c.get('case_image') or ''), 'testimonial': esc(c.get('testimonial') or ''),
        'contact_name': esc(c.get('contact_name') or ''), 'contact_email': esc(c.get('contact_email') or ''),
        'url': esc_attr(url),
    }
    return v

def render_customer_detail(tpl, c, site_url, out_name, st):
    vals = _customer_vals(c, (site_url + '/' + out_name) if site_url else out_name)
    h = fill_tokens(strip_old_scripts(tpl), vals)
    title = c.get('case_title') or c.get('name') or ''
    h = set_title(h, title)
    if c.get('case_summary'):
        h = set_meta_desc(h, c.get('case_summary'))
    canon = (site_url + '/' + out_name) if site_url else out_name
    head_extra = '<link rel="canonical" href="' + esc_attr(canon) + '"/>\n<meta property="og:title" content="' + esc_attr(title) + '"/>\n<meta property="og:url" content="' + esc_attr(canon) + '"/>\n'
    if c.get('case_summary') or c.get('testimonial'):
        head_extra += '<meta property="og:description" content="' + esc_attr(c.get('case_summary') or c.get('testimonial') or '') + '"/>\n'
    if c.get('case_image'):
        head_extra += '<meta property="og:image" content="' + esc_attr(c['case_image']) + '"/>\n'
    ld = {'@context': 'https://schema.org', '@type': 'Article', 'headline': title,
          'description': c.get('case_summary') or '', 'about': {'@type': 'Organization', 'name': c.get('name') or ''}}
    head_extra += '<script type="application/ld+json">' + json.dumps(ld, ensure_ascii=False) + '</script>\n'
    return inject_before_head_end(h, head_extra)

def render_customer_list(template_h, customers, manifest, site_url):
    ccfg = manifest.get('customers') if isinstance(manifest.get('customers'), dict) else {}
    pat = ccfg.get('output_pattern') or ''
    lt = ccfg.get('list_wrap') or '<div data-customer-list'
    si = template_h.find(lt)
    if si < 0:
        return template_h
    end = find_balanced_div(template_h, si)
    if end <= si:
        return template_h
    inner = template_h[si:end]
    snip = ''
    for marker in ('<div data-customer-card', '<article', '<li', '<div class="', '<div'):
        k = inner.find(marker)
        if k >= 0:
            e = find_balanced_div(inner, k) if marker != '<li' else inner.find('</li>', k) + 5
            if e > k:
                snip = inner[k:e]
                break
    if not snip:
        return template_h
    cards = []
    for c in customers:
        url = ((site_url + '/' if site_url else '') + pat.replace('{slug}', urllib.parse.quote(str(c.get('slug') or '')))) if pat else ''
        v = _customer_vals(c, url)
        s = fill_tokens(snip, v)
        if url:
            s = re.sub(r'href="(#|\{\{url\}\})"', 'href="' + esc_attr(url) + '"', s, count=1)
        if v.get('logo'):
            s = re.sub(r'src=""', 'src="' + v['logo'] + '"', s, count=1)
        cards.append(s)
    if not cards:
        cards_html = '<div class="site-empty" style="padding:20px">' + esc(ccfg.get('empty_text') or 'No customers yet.') + '</div>'
    else:
        cards_html = ''.join(cards)
    return template_h[:si] + lt + cards_html + '</div>' + template_h[end:]

# ----------------------------------------------------------------------------- build
def build(cfg):
    con = db_conn(cfg['dbPath'])
    st = {r['key']: r['value'] for r in con.execute('SELECT key,value FROM settings')}
    manifest = load_manifest(cfg, st)
    src = manifest['_src']
    template_id = manifest['id']

    site_root = cfg['siteRoot'].rstrip('/')
    site_url = (st.get('site_url') or cfg.get('siteUrl') or '').rstrip('/')
    site_name = st.get('site_name') or manifest.get('name', '')
    site_desc = st.get('site_description') or manifest.get('description', '')
    staging = str(st.get('staging_mode', '1')).strip() == '1'
    os.makedirs(site_root, exist_ok=True)

    # clean old output, preserving uploads dir, ads.txt and the IndexNow key file
    keep = {os.path.basename(cfg['uploadUrlPath']), 'ads.txt'}
    for k in ('indexnow_key',):
        if st.get(k):
            keep.add(str(st[k]) + '.txt')
    for name in os.listdir(site_root):
        if name in keep:
            continue
        p = os.path.join(site_root, name)
        if os.path.isdir(p):
            shutil.rmtree(p)
        else:
            os.remove(p)

    # copy asset dirs + non-html files from template source
    for name in os.listdir(src):
        sp = os.path.join(src, name)
        dp = os.path.join(site_root, name)
        if os.path.isdir(sp):
            shutil.copytree(sp, dp, dirs_exist_ok=True)
        elif not name.lower().endswith(('.html', '.htm')):
            shutil.copy2(sp, dp)

    # runtime script (served from backend /site-runtime.js; copied into output for self-contained hosting)
    runtime = os.path.join(ROOT, 'assets', 'site-runtime.js')
    if os.path.exists(runtime):
        shutil.copy2(runtime, os.path.join(site_root, 'site-runtime.js'))

    # seed page SEO + page copy slots
    seo_rows = {}
    for pg in manifest.get('pages', []):
        row = con.execute('SELECT * FROM page_seo WHERE page_file=?', (pg['file'],)).fetchone()
        if not row:
            con.execute('INSERT OR IGNORE INTO page_seo(page_file,title,description,og_image,noindex) VALUES(?,?,?,?,0)',
                        (pg['file'], pg.get('title', ''), pg.get('description', ''), ''))
            row = con.execute('SELECT * FROM page_seo WHERE page_file=?', (pg['file'],)).fetchone()
        if row:
            seo_rows[pg['file']] = dict(row)
        for sl in pg.get('slots', []):
            con.execute('INSERT OR IGNORE INTO page_copy(page_file,slot,label,content) VALUES(?,?,?,?)',
                        (pg['file'], sl['slot'], sl.get('label', sl['slot']), sl.get('default', '')))
    con.commit()

    faqs = [dict(r) for r in con.execute('SELECT * FROM faqs WHERE COALESCE(enabled,1)=1 ORDER BY sort, id')]
    articles_all = [dict(r) for r in con.execute('SELECT * FROM articles ORDER BY COALESCE(published_at, created_at) DESC, id DESC')]
    published = [a for a in articles_all if a.get('status') == 'published' and not a.get('hidden_from_humans')]
    try:
        products_all = [dict(r) for r in con.execute("SELECT * FROM products WHERE COALESCE(status,'published')='published' ORDER BY sort ASC, id DESC")]
    except Exception:
        products_all = []
    try:
        prod_cats_all = [dict(r) for r in con.execute("SELECT * FROM product_categories WHERE COALESCE(status,'published')='published' ORDER BY sort ASC, id ASC")]
    except Exception:
        prod_cats_all = []
    try:
        customers_all = [dict(r) for r in con.execute("SELECT * FROM customers WHERE COALESCE(status,'published')='published' ORDER BY sort ASC, id DESC")]
    except Exception:
        customers_all = []
    pcfg = manifest.get('products') if isinstance(manifest.get('products'), dict) else {}
    pcfg_enabled = bool(pcfg) and pcfg.get('enabled', True) is not False
    if pcfg_enabled:
        pcfg['_cat_slugs'] = {c.get('name'): c.get('slug') for c in prod_cats_all}
    prod_by_cat = {}
    for _p in products_all:
        prod_by_cat.setdefault(_p.get('category') or '', []).append(_p)

    # theme -> CSS variables
    theme_cfg = manifest.get('theme', {})
    theme_vals = dict(theme_cfg.get('defaults', {}))
    for k in theme_cfg.get('map', {}):
        theme_vals[k] = st.get(k) or theme_vals.get(k) or ''
    theme_css = ''
    if theme_cfg.get('map'):
        css_vars = ''.join(cssvar + ':' + str(theme_vals.get(sk, '')) + ';' for sk, cssvar in theme_cfg.get('map', {}).items() if theme_vals.get(sk))
        if css_vars:
            theme_css = '<style id="site-theme">:root{' + css_vars + '}</style>\n'

    extra_css = ''
    reps = contact_replacements(manifest, st)
    acfg = manifest.get('articles', {})
    staging_cls = 'staging'

    detail_tpl = ''
    if acfg.get('detail_template'):
        dtp = os.path.join(src, acfg['detail_template'])
        if os.path.exists(dtp):
            detail_tpl = open(dtp, encoding='utf-8', errors='replace').read()
        else:
            print('missing detail template:', acfg['detail_template'], file=sys.stderr)

        # extra CSS from manifest (helps adapt arbitrary template class names without editing source)
        if manifest.get('custom_css'):
            try:
                _ccss = open(os.path.join(src, manifest['custom_css']), encoding='utf-8', errors='replace').read()
                if _ccss.strip():
                    extra_css = '<style id="site-custom-css">' + _ccss + '</style>\n'
            except Exception:
                extra_css = ''
    def base_inject(h, canonical, page_seo=None, is_article=False):
        h = strip_old_scripts(h)
        h = apply_contact_info(h, reps)
        head_add = theme_css + (extra_css if 'extra_css' in dir() else '')
        if canonical:
            head_add += '<link rel="canonical" href="' + esc_attr(canonical) + '"/>\n'
            head_add += '<meta property="og:url" content="' + esc_attr(canonical) + '"/>\n'
        if site_url:
            org = {'@context': 'https://schema.org', '@type': 'Organization', 'name': site_name, 'url': site_url + '/'}
            if st.get('contact_email'):
                org['email'] = st['contact_email']
            if st.get('site_phone'):
                org['telephone'] = st['site_phone']
            website = {'@context': 'https://schema.org', '@type': 'WebSite', 'name': site_name, 'url': site_url + '/'}
            if not is_article:
                head_add += '<script type="application/ld+json">' + json.dumps(org, ensure_ascii=False) + '</script>\n'
                head_add += '<script type="application/ld+json">' + json.dumps(website, ensure_ascii=False) + '</script>\n'
        h = inject_before_head_end(h, head_add)
        if not is_article:
            noindex = staging or bool(page_seo and int(page_seo.get('noindex') or 0))
            if noindex:
                h = re.sub(r'<meta[^>]*name=["\']robots["\'][^>]*>\s*', '', h, flags=re.I)
                h = h.replace('</head>', '<meta name="robots" content="' + ('noindex,nofollow' if staging else 'noindex') + '"/>\n</head>', 1)
        if cfg.get('siteApiBase'):
            h = h.replace('</head>', '<script>window.__SITE_API=' + json.dumps(str(cfg['siteApiBase']).rstrip('/')) + ';</script>\n</head>', 1)
        if st.get('_serve_base'):
            h = h.replace('</head>', '<script>window.__SITE_BASE=' + json.dumps(str(st['_serve_base'])) + ';</script>\n</head>', 1)
        if st.get('inject_head'):
            h = h.replace('</head>', st['inject_head'] + '\n</head>', 1)
        body_extra = ''
        if st.get('inject_body'):
            body_extra += st['inject_body'] + '\n'
        ws = manifest.get('widgets', {})
        if ws.get('chat_script') and cfg.get('csBaseUrl'):
            body_extra += '<script src="' + ws['chat_script'] + '" defer></script>\n'
        if ws.get('runtime_script', '/site-runtime.js'):
            body_extra += '<script src="' + ws.get('runtime_script', '/site-runtime.js') + '?v=2" defer></script>\n'
        if body_extra:
            h = h.replace('</body>', body_extra + '</body>', 1)
        return h

    out_htmls = []  # (rel_path, noindex, in_sitemap)

    # 1) manifest pages
    form_cfg = manifest.get('form', {})
    faq_cfg = manifest.get('faq', {})
    for pg in manifest.get('pages', []):
        fn = pg['file']
        sp = os.path.join(src, fn)
        if not os.path.exists(sp):
            print('missing template page', fn, file=sys.stderr)
            continue
        h = open(sp, encoding='utf-8', errors='replace').read()
        h = strip_old_scripts(h)
        h = apply_slots(h, pg, con)
        h = apply_contact_info(h, reps)
        seo = seo_rows.get(fn, {})
        title = seo.get('title') or pg.get('title') or site_name
        desc = seo.get('description') or pg.get('description') or site_desc
        h = set_title(h, title)
        h = set_meta_desc(h, desc)
        h = inject_before_head_end(h, '<meta property="og:title" content="' + esc_attr(title) + '"/>\n<meta property="og:description" content="' + esc_attr(desc) + '"/>\n')
        # FAQ block + FAQPage JSON-LD
        if faq_cfg.get('page') == fn and faqs:
            fb = build_faq_block(faqs, faq_cfg)
            anchor = faq_cfg.get('insert_before', '</body>')
            idx = h.rfind(anchor)
            if idx > 0:
                h = h[:idx] + fb + h[idx:]
            else:
                h = h.replace('</body>', fb + '</body>', 1)
            ld_faq = {'@context': 'https://schema.org', '@type': 'FAQPage',
                      'mainEntity': [{'@type': 'Question', 'name': f['question'],
                                      'acceptedAnswer': {'@type': 'Answer', 'text': f['answer']}} for f in faqs]}
            h = inject_before_head_end(h, '<script type="application/ld+json">' + json.dumps(ld_faq, ensure_ascii=False) + '</script>\n')
            h = inject_before_head_end(h, '<style id="site-faq-css">' + FAQ_CSS + '</style>\n')
        # article list cards
        if acfg.get('list_page') == fn:
            list_wrap = acfg.get('list_wrap') or '<div role="list"'
            si = h.find(list_wrap)
            if si >= 0:
                end = find_balanced_div(h, si)
                if end > si:
                    inner = h[si:end]
                    snippet = find_card_snippet(inner)
                    cards = ''.join(render_card(snippet, a, acfg) for a in published) if snippet else ''
                    if not cards:
                        cards = '<div class="w-dyn-item site-empty" style="padding:20px">' + esc(manifest.get('empty_list_text', 'No articles yet.')) + '</div>'
                    h = h[:si] + list_wrap + cards + '</div>' + h[end:]
        # product catalog list page
        if pcfg_enabled and pcfg.get('list_page') == fn:
            h = render_product_list(h, h, products_all, prod_cats_all, pcfg, site_url, st)
            if pcfg.get('insert_before') and 'data-site-render="products"' not in h:
                blk = ('<section class="site-products" id="site-products"><div class="site-products-head">'
                       '<h2>' + esc(pcfg.get('heading') or 'Our Products') + '</h2>'
                       + ('<p>' + esc(pcfg.get('subheading') or '') + '</p>' if pcfg.get('subheading') else '') +
                       '</div><div class="site-product-grid" data-site-render="products" data-site-src="products" data-site-base=""'
                       + (' data-site-limit="' + esc_attr(str(pcfg.get('limit'))) + '"' if pcfg.get('limit') else '') + '></div></section>\n')
                idx = h.rfind(pcfg['insert_before'])
                if idx > 0:
                    h = h[:idx] + blk + h[idx:]
                else:
                    h = h.replace('</body>', blk + '</body>', 1)
        # customer / case list page
        ccfg_ = manifest.get('customers') if isinstance(manifest.get('customers'), dict) else {}
        if manifest.get('customers_enabled', True) and customers_all and ccfg_.get('list_page') == fn:
            h = render_customer_list(h, customers_all, manifest, site_url)
            if ccfg_.get('insert_before') and 'data-site-render="customers"' not in h:
                blk = ('<section class="site-customers" id="site-customers"><div class="site-customers-head">'
                       '<h2>' + esc(ccfg_.get('heading') or 'Trusted by Global Customers') + '</h2>'
                       + ('<p>' + esc(ccfg_.get('subheading') or '') + '</p>' if ccfg_.get('subheading') else '') +
                       '</div><div class="site-customer-grid" data-site-render="customers" data-site-src="customers"></div></section>\n')
                idx = h.rfind(ccfg_['insert_before'])
                if idx > 0:
                    h = h[:idx] + blk + h[idx:]
                else:
                    h = h.replace('</body>', blk + '</body>', 1)
        # styling for builder-injected catalog / customer blocks
        if 'data-site-render="products"' in h or 'data-site-render="customers"' in h or 'prd-detail' in h or 'site-faq-item' in h:
            h = inject_before_head_end(h, '<style id="site-blocks-css">' + SITE_BLOCKS_CSS + '</style>\n')
        # contact form hooks
        if form_cfg.get('page') == fn:
            sel = form_cfg.get('selector', '<form')
            fi = h.find(sel)
            if fi >= 0:
                tag_start = h.rfind('<form', 0, fi + len(sel))
                if tag_start >= 0:
                    tag_end = h.find('>', tag_start)
                    tag = h[tag_start:tag_end]
                    if 'data-lead-form' not in tag:
                        fields = form_cfg.get('fields', {})
                        attrs = (' data-lead-form data-field-name="' + esc_attr(fields.get('name', 'name')) +
                                 '" data-field-email="' + esc_attr(fields.get('email', 'email')) +
                                 '" data-field-phone="' + esc_attr(fields.get('phone', '')) +
                                 '" data-field-message="' + esc_attr(fields.get('message', 'message')) + '"')
                        h = h[:tag_end] + attrs + h[tag_end:]
        canon = (site_url + '/' + fn) if site_url else ''
        h = base_inject(h, canon, seo)
        with open(os.path.join(site_root, fn), 'w', encoding='utf-8') as f:
            f.write(h)
        out_htmls.append((fn, bool(staging or int(seo.get('noindex') or 0)), True))

    # 1b) custom pages managed in admin (page_custom): arbitrary HTML or a template page override
    try:
        custom_pages = [dict(r) for r in con.execute("SELECT * FROM page_custom WHERE COALESCE(status,'published')='published' ORDER BY sort ASC, id ASC")]
    except Exception:
        custom_pages = []
    for cp in custom_pages:
        fn = cp.get('file') or ''
        if not fn:
            continue
        h = cp.get('html') or ''
        if not h:
            continue
        h = strip_old_scripts(h)
        h = apply_contact_info(h, reps)
        if cp.get('seo_title'):
            h = set_title(h, cp['seo_title'])
        if cp.get('seo_description'):
            h = set_meta_desc(h, cp['seo_description'])
        h = base_inject(h, (site_url + '/' + fn) if site_url else '')
        out_path = os.path.join(site_root, fn)
        os.makedirs(os.path.dirname(out_path), exist_ok=True)
        with open(out_path, 'w', encoding='utf-8') as f:
            f.write(h)
        out_htmls.append((fn, staging, True))

    # 2) extra static pages copied verbatim (still get theme/schema injection)
    for ent in manifest.get('static_pages', []):
        fn = ent.get('file', '') if isinstance(ent, dict) else str(ent or '')
        if not fn:
            continue
        noindex_entry = bool(ent.get('noindex')) if isinstance(ent, dict) else False
        no_sm_entry = (ent.get('in_sitemap') is False) if isinstance(ent, dict) else False
        sp = os.path.join(src, fn)
        if not os.path.exists(sp) or not os.path.isfile(sp) or fn in {p['file'] for p in manifest.get('pages', [])}:
            continue
        h = open(sp, encoding='utf-8', errors='replace').read()
        h = strip_old_scripts(h)
        h = apply_contact_info(h, reps)
        h = base_inject(h, (site_url + '/' + fn) if site_url else '', {'noindex': 1 if noindex_entry else 0})
        with open(os.path.join(site_root, fn), 'w', encoding='utf-8') as f:
            f.write(h)
        out_htmls.append((fn, bool(staging or noindex_entry), not no_sm_entry))

    # 3) article detail pages
    article_urls = []
    if detail_tpl:
        pattern = acfg.get('output_pattern', 'post_{slug}.html')
        for a in published:
            out_name = pattern.replace('{slug}', urllib.parse.quote(str(a['slug'])))
            h = render_article_detail(detail_tpl, a, st, manifest, site_url)
            h = base_inject(h, (site_url + '/' + out_name) if site_url else '', is_article=True)
            with open(os.path.join(site_root, out_name), 'w', encoding='utf-8') as f:
                f.write(h)
            in_sm = int(a.get('in_sitemap') if a.get('in_sitemap') is not None else 1) != 0
            out_htmls.append((out_name, bool(staging or not in_sm), in_sm))
            article_urls.append((a, (site_url + '/' + out_name) if site_url else out_name))

    # 3b) product detail pages, category pages, customer/case pages (only when manifest declares them)
    product_urls = []
    prod_tpl = ''
    if pcfg_enabled and (pcfg.get('detail_template') or pcfg.get('detail_base')):
        pp = os.path.join(src, pcfg['detail_template']) if pcfg.get('detail_template') else ''
        if pcfg.get('detail_base'):
            bp = os.path.join(src, pcfg['detail_base'])
            if os.path.exists(bp):
                base_h = open(bp, encoding='utf-8', errors='replace').read()
                _ph = pcfg.get('detail_body_placeholder') or '<div data-product-detail>{{product_detail_html}}</div>'
                if pcfg.get('detail_anchor') and pcfg.get('detail_anchor') == '<main' and '<style' not in _ph and '<link' not in _ph:
                    _ph = '<style>' + SITE_BLOCKS_CSS + '</style>' + _ph
                prod_tpl = replace_balanced_el(base_h, pcfg.get('detail_anchor') or '<main', _ph)
        elif pp and os.path.exists(pp):
            prod_tpl = open(pp, encoding='utf-8', errors='replace').read()
        elif pcfg.get('detail_base'):
            bp = os.path.join(src, pcfg['detail_base'])
            if os.path.exists(bp):
                base_h = open(bp, encoding='utf-8', errors='replace').read()
                _ph = pcfg.get('detail_body_placeholder') or '<div data-product-detail>{{product_detail_html}}</div>'
                if pcfg.get('detail_anchor') and pcfg.get('detail_anchor') == '<main' and '<style' not in _ph and '<link' not in _ph:
                    _ph = '<style>' + SITE_BLOCKS_CSS + '</style>' + _ph
                prod_tpl = replace_balanced_el(base_h, pcfg.get('detail_anchor') or '<main', _ph)
    if pcfg_enabled and products_all and pcfg.get('output_pattern'):
        for p in products_all:
            out_name = product_url_of(p, pcfg)
            if prod_tpl:
                h = render_product_detail(prod_tpl, p, site_url, out_name, pcfg, st)
            else:
                h = '<!doctype html><html><head><meta charset="utf-8"></head><body><main id="site-product"></main></body></html>'
            h = base_inject(h, (site_url + '/' + out_name) if site_url else '')
            with open(os.path.join(site_root, out_name), 'w', encoding='utf-8') as f:
                f.write(h)
            out_htmls.append((out_name, staging, True))
            product_urls.append((p, (site_url + '/' + out_name) if site_url else out_name))
    # 3c) product category pages (optional): template file products.category_template, one page per published category
    if pcfg_enabled and pcfg.get('category_template') and prod_cats_all:
        ctp = os.path.join(src, pcfg['category_template'])
        if os.path.exists(ctp):
            ctpl = open(ctp, encoding='utf-8', errors='replace').read()
            cpat = pcfg.get('category_url_pattern') or 'product-category_{slug}.html'
            for c in prod_cats_all:
                out_name = cpat.replace('{slug}', urllib.parse.quote(str(c.get('slug') or '')))
                h = render_category_page(ctpl, c, prod_by_cat.get(c.get('name') or '', []), pcfg, site_url, st)
                h = render_product_list(h, h, prod_by_cat.get(c.get('name') or '', []), [], pcfg, site_url, st)
                h = set_title(h, c.get('name') or '')
                if c.get('description'):
                    h = set_meta_desc(h, c.get('description'))
                h = base_inject(h, (site_url + '/' + out_name) if site_url else '')
                with open(os.path.join(site_root, out_name), 'w', encoding='utf-8') as f:
                    f.write(h)
                out_htmls.append((out_name, staging, True))
    # 3d) customer / case pages (optional)
    customer_urls = []
    ccfg = manifest.get('customers') if isinstance(manifest.get('customers'), dict) else {}
    cdtpl = ''
    if customers_all and ccfg.get('detail_template'):
        cdp = os.path.join(src, ccfg['detail_template'])
        if os.path.exists(cdp):
            cdtpl = open(cdp, encoding='utf-8', errors='replace').read()
    if customers_all and ccfg.get('output_pattern'):
        for c in customers_all:
            out_name = ccfg['output_pattern'].replace('{slug}', urllib.parse.quote(str(c.get('slug') or '')))
            if cdtpl:
                h = render_customer_detail(cdtpl, c, site_url, out_name, st)
                h = base_inject(h, (site_url + '/' + out_name) if site_url else '')
                with open(os.path.join(site_root, out_name), 'w', encoding='utf-8') as f:
                    f.write(h)
                out_htmls.append((out_name, staging, True))
                customer_urls.append((c, (site_url + '/' + out_name) if site_url else out_name))

    # 4) sitemap / robots / llms
    urls = []
    for fn, noindex, in_sm in out_htmls:
        if noindex or not in_sm or not site_url:
            continue
        urls.append(site_url + '/' + ('' if fn == 'index.html' else fn))
    sitemap = ('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
               ''.join('<url><loc>' + urllib.parse.quote(u, safe=':/') + '</loc></url>\n' for u in urls) + '</urlset>\n')
    with open(os.path.join(site_root, 'sitemap.xml'), 'w', encoding='utf-8') as f:
        f.write(sitemap)
    if staging or not site_url:
        robots = 'User-agent: *\nDisallow: /\n'
    else:
        robots = 'User-agent: *\nAllow: /\n\nSitemap: ' + site_url + '/sitemap.xml\n'
    with open(os.path.join(site_root, 'robots.txt'), 'w', encoding='utf-8') as f:
        f.write(robots)

    base = site_url + '/' if site_url else ''
    llms = '# ' + site_name + '\n\n> ' + (site_desc or '') + '\n\n## Pages\n'
    for pg in manifest.get('pages', []):
        label = str(pg.get('label', pg['file'])).split(' (')[0]
        llms += '- [' + label + '](' + base + pg['file'] + ')\n'
    if product_urls:
        llms += '\n## Products\n'
        for p, u in product_urls:
            llms += '- [' + (p.get('name') or '') + '](' + u + '): ' + (p.get('summary') or '').replace('\n', ' ') + '\n'
    if customer_urls:
        llms += '\n## Customers & Cases\n'
        for c, u in customer_urls:
            llms += '- [' + (c.get('case_title') or c.get('name') or '') + '](' + u + '): ' + (c.get('case_summary') or c.get('industry') or '') + '\n'
    llms += '\n## Articles\n'
    for a, u in article_urls:
        llms += '- [' + (a.get('title') or '') + '](' + u + '): ' + (a.get('excerpt') or a.get('seo_description') or '').replace('\n', ' ') + '\n'
    llms += '\n## FAQ\n'
    for f in faqs:
        llms += '### ' + (f.get('question') or '') + '\n' + (f.get('answer') or '') + '\n\n'
    with open(os.path.join(site_root, 'llms.txt'), 'w', encoding='utf-8') as f:
        f.write(llms)

    # llms-full.txt: full text corpus for LLM ingestion
    full = '# ' + site_name + '\n\n> ' + (site_desc or '') + '\n\n'
    for pg in manifest.get('pages', []):
        sp = os.path.join(src, pg['file'])
        if not os.path.exists(sp):
            continue
        raw = open(sp, encoding='utf-8', errors='replace').read()
        raw = re.sub(r'<(script|style|noscript)\b[\s\S]*?</\1>', ' ', raw, flags=re.I)
        txt = html_to_text(raw)
        full += '## ' + str(pg.get('label', pg['file'])).split(' (')[0] + '\nURL: ' + base + pg['file'] + '\n\n' + txt + '\n\n'
    for a, u in article_urls:
        full += '## ' + (a.get('title') or '') + '\nURL: ' + u + '\nDate: ' + str(a.get('published_at') or a.get('created_at') or '') + '\n\n' + html_to_text(body_to_html(a.get('body'))) + '\n\n'
    if faqs:
        full += '## FAQ\n\n' + ''.join('### ' + (f.get('question') or '') + '\n' + (f.get('answer') or '') + '\n\n' for f in faqs)
    with open(os.path.join(site_root, 'llms-full.txt'), 'w', encoding='utf-8') as f:
        f.write(full)

    # static data snapshots for pure-static deployments: /html/<type>.json + /html/product-<slug>.html
    # (the runtime prefers live /api/*; these make FAQ/products/socials render even without a Node-proxied /api)
    try:
        snap_dir = os.path.join(site_root, 'html')
        os.makedirs(snap_dir, exist_ok=True)
        for _f in os.listdir(snap_dir):
            try:
                _p = os.path.join(snap_dir, _f)
                if os.path.isfile(_p):
                    os.remove(_p)
            except Exception:
                pass
        def _wjson(name, obj):
            with open(os.path.join(snap_dir, name), 'w', encoding='utf-8') as fh:
                json.dump(obj, fh, ensure_ascii=False)
        _wjson('products.json', {'items': [{'id': p.get('id'), 'name': p.get('name'), 'slug': p.get('slug'), 'category': p.get('category'), 'brand': p.get('brand'), 'model': p.get('model'), 'sku': p.get('sku'), 'price': p.get('price'), 'moq': p.get('moq'), 'summary': p.get('summary'), 'image': p.get('image'), 'features': p.get('features'), 'specs': p.get('specs'), 'tags': p.get('tags'), 'recommend': p.get('recommend'), 'status': p.get('status')} for p in products_all]} if pcfg_enabled else {'items': []})
        _wjson('customers.json', {'items': [{'id': c.get('id'), 'name': c.get('name'), 'slug': c.get('slug'), 'industry': c.get('industry'), 'region': c.get('region'), 'logo': c.get('logo'), 'case_title': c.get('case_title'), 'case_summary': c.get('case_summary'), 'testimonial': c.get('testimonial'), 'status': c.get('status')} for c in customers_all]})
        _wjson('faqs.json', {'items': [{'id': f.get('id'), 'question': f.get('question'), 'answer': f.get('answer'), 'category': f.get('category'), 'enabled': f.get('enabled')} for f in faqs]})
        _wjson('articles.json', {'items': [{'id': a.get('id'), 'title': a.get('title'), 'slug': a.get('slug'), 'excerpt': a.get('excerpt'), 'category': a.get('category'), 'cover_image': a.get('cover_image'), 'tags': a.get('tags'), 'published_at': a.get('published_at'), 'status': a.get('status')} for a in published]})
        _wjson('product-categories.json', {'items': [{'id': c.get('id'), 'name': c.get('name'), 'slug': c.get('slug'), 'description': c.get('description'), 'image': c.get('image')} for c in prod_cats_all]} if pcfg_enabled else {'items': []})
        for _p in products_all:
            try:
                _sn = 'product-' + urllib.parse.quote(str(_p.get('slug') or '')) + '.html'
                with open(os.path.join(snap_dir, _sn), 'w', encoding='utf-8') as fh:
                    fh.write(render_product_detail_snippet(_p, st))
            except Exception as _e:
                pass
    except Exception as e:
        print('static snapshot write failed:', e, file=sys.stderr)

    # site-config.json: public config for the runtime (socials list, contact, toggles) — used by containers that cannot proxy /api to Node
    try:
        socials = []
        for key, plat, label, grp in SOCIAL_DEFS:
            v = str(st.get(key) or '').strip()
            if v:
                socials.append({'platform': plat, 'label': label, 'value': v, 'group': grp})
        if str(st.get('social_xiaohongshu_id') or '').strip() and not any(x['platform'] == 'xiaohongshu' for x in socials):
            socials.append({'platform': 'xiaohongshu', 'label': '小红书', 'value': str(st['social_xiaohongshu_id']).strip(), 'group': '国内'})
        try:
            for e in json.loads(st.get('social_custom') or '[]'):
                if isinstance(e, dict) and (e.get('url') or e.get('value') or e.get('name')):
                    socials.append({'platform': str(e.get('platform') or e.get('name') or e.get('url') or 'custom'), 'label': str(e.get('name') or e.get('platform') or '自定义平台'), 'value': str(e.get('url') or e.get('value') or ''), 'group': '其他'})
        except Exception:
            pass
        pub = {
            'site_name': site_name, 'site_url': site_url, 'contact_email': st.get('contact_email') or '',
            'site_phone': st.get('site_phone') or '', 'site_phone2': st.get('site_phone2') or '',
            'whatsapp_enabled': st.get('whatsapp_enabled') == '1', 'whatsapp_number': st.get('whatsapp_number') or '',
            'cookie_notice_enabled': st.get('cookie_notice_enabled') == '1', 'cookie_notice_text': st.get('cookie_notice_text') or '',
            'socials': socials,
        }
        with open(os.path.join(site_root, 'site-config.json'), 'w', encoding='utf-8') as f:
            json.dump(pub, f, ensure_ascii=False, indent=2)
    except Exception as e:
        print('site-config.json write failed:', e, file=sys.stderr)

    # ads.txt copied from settings if present
    if st.get('ads_txt'):
        with open(os.path.join(site_root, 'ads.txt'), 'w', encoding='utf-8') as f:
            f.write(st['ads_txt'])

    con.commit()
    con.close()
    print(json.dumps({'ok': True, 'template': template_id, 'pages': len(out_htmls), 'articles': len(article_urls),
                      'products': len(product_urls), 'categories': len(prod_cats_all) if pcfg_enabled else 0,
                      'customers': len(customer_urls), 'faqs': len(faqs), 'staging': staging}))

# ----------------------------------------------------------------------------- preview
def preview_article(cfg, article_id):
    con = db_conn(cfg['dbPath'])
    st = {r['key']: r['value'] for r in con.execute('SELECT key,value FROM settings')}
    manifest = load_manifest(cfg, st)
    row = con.execute('SELECT * FROM articles WHERE id=?', (article_id,)).fetchone()
    if not row:
        print('article not found', file=sys.stderr)
        sys.exit(1)
    tpl_file = (manifest.get('articles') or {}).get('detail_template', '')
    tp = os.path.join(manifest['_src'], tpl_file)
    if not tpl_file or not os.path.exists(tp):
        print('detail template missing: ' + str(tpl_file), file=sys.stderr)
        sys.exit(1)
    tpl = open(tp, encoding='utf-8', errors='replace').read()
    site_url = (st.get('site_url') or cfg.get('siteUrl') or '').rstrip('/')
    h = render_article_detail(tpl, dict(row), st, manifest, site_url, preview=True)
    # make relative asset URLs resolve when the HTML is shown from the backend origin
    if site_url:
        h = re.sub(r'<head(\b[^>]*)>', lambda m: '<head' + m.group(1) + '><base href="' + site_url + '/">', h, count=1, flags=re.I)
    sys.stdout.reconfigure(encoding='utf-8')
    print(h)

def main():
    ap = argparse.ArgumentParser(description='Generic Template CMS v2 static builder')
    ap.add_argument('--config', default='', help='path to config.json (default: ./config.json or $CMS_CONFIG)')
    ap.add_argument('--preview-article', type=int, default=0, help='render one article to stdout (drafts allowed)')
    args, _ = ap.parse_known_args()
    cfg = load_config(args.config or None)
    if args.preview_article:
        preview_article(cfg, args.preview_article)
    else:
        build(cfg)

if __name__ == '__main__':
    main()
