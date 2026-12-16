#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""通用模板构建器
用法:
  python3 build.py                # 读取数据库内容，按模板清单渲染整站到 site_root
  python3 build.py --preview-article 12   # 按模板文章详情页渲染单篇文章到 stdout（草稿也可）
模板契约：templates/<template_id>/template.json
"""
import os, re, sys, json, html as H, shutil, sqlite3, datetime, urllib.parse

ROOT = os.environ.get('GENERIC_ROOT', '/opt/generic-cms')
DB_PATH = os.environ.get('GENERIC_DB', ROOT + '/data/cms.db')
DEFAULT_SITE_ROOT = os.environ.get('GENERIC_SITE_ROOT', '/var/www/aeline.nbshunyikeji.com')
DEFAULT_SITE_URL = os.environ.get('GENERIC_SITE_URL', 'https://aeline.nbshunyikeji.com')
ASSETS = ROOT + '/assets'
SKIP_SCRIPT_RE = re.compile(r'\s*<script[^>]*src="/nb-[^"]*"[^>]*>\s*</script>', re.I)
INLINE_NB_RE = re.compile(r'\s*<script[^>]*src="/nb-[^"]*\.js[^"]*"[^>]*>\s*</script>', re.I)


def db_conn():
    con = sqlite3.connect(DB_PATH)
    con.row_factory = sqlite3.Row
    return con


def esc(s):
    return H.escape(str(s or ''))


def esc_attr(s):
    return H.escape(str(s or ''), quote=True)


def strip_old_scripts(h):
    h = SKIP_SCRIPT_RE.sub('', h)
    h = INLINE_NB_RE.sub('', h)
    return h


def find_balanced_div(h, start):
    """start 指向 '<div' 起始，返回包含完整 </div> 的结束下标（exclusive）"""
    if not h.startswith('<div', start):
        i = h.find('<div', start)
        if i < 0:
            return -1
        start = i
    depth = 0
    for m in re.finditer(r'<div\b|</div\s*>', h[start:], re.I):
        tok = m.group(0).lower()
        if tok.startswith('</'):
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


def get_meta_desc(h):
    m = re.search(r'<meta\s+name=["\']description["\']\s+content=["\']([^"\']*)["\']\s*/?>', h, re.I)
    if m:
        return m.group(1)
    m = re.search(r'<meta\s+content=["\']([^"\']*)["\']\s+name=["\']description["\']\s*/?>', h, re.I)
    return m.group(1) if m else ''


def set_meta_desc(h, desc):
    new = '<meta content="' + esc_attr(desc) + '" name="description"/>'
    if re.search(r'<meta\b[^>]*name=["\']description["\'][^>]*>', h, re.I):
        return re.sub(r'<meta\b[^>]*name=["\']description["\'][^>]*>', new, h, count=1, flags=re.I)
    return h.replace('</head>', new + '\n</head>', 1)


def inject_before_head_end(h, extra):
    if '</head>' in h:
        return h.replace('</head>', extra + '\n</head>', 1)
    return extra + h


def apply_slots(h, page, db, con):
    for sl in page.get('slots', []):
        row = con.execute('SELECT content FROM page_copy WHERE page_file=? AND slot=?', (page['file'], sl['slot'])).fetchone()
        if row is not None:
            content = row['content']
        else:
            content = sl.get('default', '')
            con.execute('INSERT OR IGNORE INTO page_copy(page_file,slot,label,content) VALUES(?,?,?,?)', (page['file'], sl['slot'], sl.get('label', sl['slot']), content))
        pat = sl.get('regex')
        if not pat:
            if sl.get('tag'):
                pat = r'(<' + sl['tag'] + r'\b[^>]*>)([\s\S]*?)(</' + sl['tag'] + r'>)'
            else:
                continue
        try:
            rx = re.compile(pat)
            m = rx.search(h)
            if m and m.lastindex and m.lastindex >= 3:
                val = esc(content).replace('\n', '<br>')
                h = h[:m.start()] + m.group(1) + val + m.group(3) + h[m.end():]
        except Exception as e:
            print('slot replace error', page['file'], sl['slot'], e)
    return h


def build_faq_block(faqs, cfg, esc_fn=esc):
    items = []
    for f in faqs:
        items.append(
            '<details class="site-faq-item"><summary>' + esc_fn(f['question']) +
            '<span class="site-faq-ico">+</span></summary><div class="site-faq-a">' + esc_fn(f['answer']).replace('\n', '<br>') + '</div></details>'
        )
    if not items:
        return ''
    return ('\n<section class="section_faq site-faq" id="site-faq"><div class="padding-global"><div class="container-large">'
            '<div class="site-faq-head"><div class="tag"><div class="dot-square"></div><div>FAQ</div></div>'
            '<h2>' + esc_fn(cfg.get('heading', 'Frequently asked questions')) + '</h2>'
            '<p>' + esc_fn(cfg.get('subheading', '')) + '</p></div>'
            '<div class="site-faq-list">' + ''.join(items) + '</div></div></div></section>\n')


FAQ_CSS = '''
.pos-faq, .site-faq{padding:5rem 0;background:#f6f6f4}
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


def contact_replacements(manifest, st):
    email = st.get('contact_email') or 'hello@example.com'
    phone = st.get('site_phone') or ''
    digits = re.sub(r'[^\d+]', '', phone) or phone
    out = []
    for item in manifest.get('contact', {}).get('replace', []):
        pat, repl = item
        val = repl.replace('{email}', email).replace('{phone}', phone).replace('{phone_digits}', digits)
        out.append((pat, val))
    return out


def apply_contact_info(h, reps):
    for pat, val in reps:
        h = re.sub(pat, lambda m, v=val: v, h)
    return h


def find_card_snippet(list_inner):
    i = list_inner.find('<div role="listitem"')
    if i < 0:
        i = list_inner.find('<div class="w-dyn-item"')
    if i < 0:
        i = list_inner.find('<div')
    if i < 0:
        return ''
    end = find_balanced_div(list_inner, i)
    return list_inner[i:end] if end > i else ''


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


def render_card(snippet, article, site_url):
    title = esc(article['title'])
    url = 'post_' + urllib.parse.quote(str(article['slug'])) + '.html'
    date = fmt_date(article.get('published_at') or article.get('created_at'))
    cover = article.get('cover_image') or ''
    out = snippet
    # 链接
    out = re.sub(r'href="[^"]*"', 'href="' + url + '"', out, count=1)
    # 日期
    out = re.sub(r'(<div class="text-base text-color-secondary">)[\s\S]*?(</div>)', r'\1' + date + r'\2', out, count=1)
    # 标题
    out = re.sub(r'<h3>[\s\S]*?</h3>', '<h3>' + title + '</h3>', out, count=1)
    # 首图
    im = re.search(r'<img\b[^>]*>', out, re.I)
    if im and cover:
        out = out[:im.start()] + '<img src="' + esc_attr(cover) + '" loading="lazy" alt="' + esc_attr(article['title']) + '" class="img"/>' + out[im.end():]
    return out


def body_to_html(body):
    s = str(body or '').strip()
    if not s:
        return ''
    if re.search(r'<(p|h[1-6]|ul|ol|div|blockquote)\b', s, re.I):
        return s
    parts = [p.strip() for p in re.split(r'\n\s*\n|\n', s) if p.strip()]
    return ''.join('<p>' + esc(p).replace('\n', '<br>') + '</p>' for p in parts)


def render_article_detail(tpl, article, st, manifest, base_href='', preview=False):
    site_url = (st.get('site_url') or manifest.get('site_url') or DEFAULT_SITE_URL).rstrip('/')
    title = article['title'] or 'Untitled'
    seo_title = article.get('seo_title') or (title + ' | Aeline')
    desc = article.get('seo_description') or article.get('excerpt') or article.get('geo_description') or ''
    h = tpl
    h = strip_old_scripts(h)
    h = set_title(h, seo_title)
    h = set_meta_desc(h, desc)
    # h1
    h = re.sub(r'(<h1\b[^>]*>)([\s\S]*?)(</h1>)', lambda m: m.group(1) + esc(title) + m.group(3), h, count=1)
    # 日期标签（详情页 hero tag）
    date_txt = fmt_date(article.get('published_at') or article.get('created_at'))
    h = re.sub(r'(<div[^>]*class="tag"[^>]*><div class="dot-square"></div><div>)([\s\S]*?)(</div></div>)', lambda m: m.group(1) + date_txt + m.group(3), h, count=1)
    # 正文 rich text
    rx = re.search(r'<div class="w-richtext">', h)
    if rx:
        end = find_balanced_div(h, rx.start())
        if end > rx.start():
            inner = body_to_html(article.get('body'))
            h = h[:rx.start()] + '<div class="w-richtext">' + inner + '</div>' + h[end:]
    # 首图
    cover = article.get('cover_image') or ''
    if cover:
        def repl_img(m):
            tag = m.group(0)
            if 'navbar_logo' in tag or 'footer_logo' in tag:
                return tag
            if re.search(r'class="[^"]*\bimg\b', tag):
                tag = re.sub(r'src="[^"]*"', 'src="' + esc_attr(cover) + '"', tag, count=1)
                tag = re.sub(r'srcset="[^"]*"', '', tag)
                tag = re.sub(r'\s+sizes="[^"]*"', '', tag)
                return tag
            return tag
        h = re.sub(r'<img\b[^>]*>', repl_img, h)
    # base href for preview
    if base_href:
        h = h.replace('<head>', '<head>\n<base href="' + base_href + '">', 1)
    # canonical / og / jsonld
    canon = site_url + '/post_' + urllib.parse.quote(str(article['slug'])) + '.html'
    head_extra = ''
    head_extra += '<link rel="canonical" href="' + esc_attr(canon) + '"/>\n'
    head_extra += '<meta property="og:type" content="article"/>\n<meta property="og:title" content="' + esc_attr(seo_title) + '"/>\n<meta property="og:description" content="' + esc_attr(desc) + '"/>\n<meta property="og:url" content="' + esc_attr(canon) + '"/>\n'
    if cover:
        head_extra += '<meta property="og:image" content="' + esc_attr(cover) + '"/>\n'
    ld = {
        '@context': 'https://schema.org', '@type': 'Article', 'headline': title,
        'description': desc, 'datePublished': str(article.get('published_at') or article.get('created_at') or ''),
        'dateModified': str(article.get('updated_at') or article.get('published_at') or ''),
        'author': {'@type': 'Organization', 'name': st.get('site_name') or manifest.get('name', 'Aeline')},
        'publisher': {'@type': 'Organization', 'name': st.get('site_name') or manifest.get('name', 'Aeline')},
        'mainEntityOfPage': canon
    }
    if cover:
        ld['image'] = cover
    head_extra += '<script type="application/ld+json">' + json.dumps(ld, ensure_ascii=False) + '</script>\n'
    if preview:
        head_extra += '<meta name="robots" content="noindex,nofollow"/>\n'
    h = inject_before_head_end(h, head_extra)
    return h


def build():
    con = db_conn()
    st = {r['key']: r['value'] for r in con.execute('SELECT key,value FROM settings')}
    template_id = os.environ.get('GENERIC_TEMPLATE') or st.get('template_id') or 'aeline'
    tdir = os.path.join(ROOT, 'templates', template_id)
    manifest = json.load(open(os.path.join(tdir, 'template.json'), encoding='utf-8'))
    src = os.path.join(tdir, manifest.get('source', 'source'))
    site_root = (os.environ.get('GENERIC_SITE_ROOT') or st.get('site_root') or manifest.get('site_root') or DEFAULT_SITE_ROOT).rstrip('/')
    site_url = (st.get('site_url') or manifest.get('site_url') or DEFAULT_SITE_URL).rstrip('/')
    os.makedirs(site_root, exist_ok=True)

    # 清理旧静态文件（保留 cms-uploads）
    for name in os.listdir(site_root):
        if name == 'cms-uploads':
            continue
        p = os.path.join(site_root, name)
        if os.path.isdir(p):
            shutil.rmtree(p)
        else:
            os.remove(p)

    # 复制静态资源目录与非 html 文件
    for name in os.listdir(src):
        sp = os.path.join(src, name)
        dp = os.path.join(site_root, name)
        if os.path.isdir(sp):
            shutil.copytree(sp, dp, dirs_exist_ok=True)
        elif not name.lower().endswith(('.html', '.htm')):
            shutil.copy2(sp, dp)
    # 运行时脚本
    os.makedirs(os.path.join(site_root, 'js'), exist_ok=True)
    shutil.copy2(os.path.join(ASSETS, 'site-runtime.js'), os.path.join(site_root, 'site-runtime.js'))

    # 页面 SEO 种子 + 读取
    seo_rows = {}
    for pg in manifest.get('pages', []):
        row = con.execute('SELECT * FROM page_seo WHERE page_file=?', (pg['file'],)).fetchone()
        if not row:
            con.execute('INSERT OR IGNORE INTO page_seo(page_file,title,description,og_image,noindex) VALUES(?,?,?,?,0)',
                        (pg['file'], pg.get('title', ''), pg.get('description', ''), ''))
            row = con.execute('SELECT * FROM page_seo WHERE page_file=?', (pg['file'],)).fetchone()
        if row:
            seo_rows[pg['file']] = dict(row)
        # 页面文案槽位种子
        for sl in pg.get('slots', []):
            con.execute('INSERT OR IGNORE INTO page_copy(page_file,slot,label,content) VALUES(?,?,?,?)',
                        (pg['file'], sl['slot'], sl.get('label', sl['slot']), sl.get('default', '')))
    con.commit()

    faqs = [dict(r) for r in con.execute('SELECT * FROM faqs WHERE COALESCE(enabled,1)=1 ORDER BY sort, id')]
    articles_all = [dict(r) for r in con.execute('SELECT * FROM articles ORDER BY COALESCE(published_at, created_at) DESC, id DESC')]
    published = [a for a in articles_all if a.get('status') == 'published' and not a.get('hidden_from_humans')]
    # 首页列表展示所有 published；ai_only 不进列表

    theme = {
        'theme_primary': st.get('theme_primary') or '#2453ff',
        'theme_bg': st.get('theme_bg') or '#ffffff',
        'theme_text': st.get('theme_text') or '#0a0a0f',
        'theme_accent': st.get('theme_accent') or '#d6fd70',
    }
    css_vars = []
    for sk, cssvar in manifest.get('theme', {}).get('map', {}).items():
        css_vars.append(cssvar + ':' + theme.get(sk, '') + ';')
    theme_css = '<style id="site-theme">:root{' + ''.join(css_vars) + '}</style>\n<style id="site-faq-css">' + FAQ_CSS + '</style>\n'

    reps = contact_replacements(manifest, st)
    pages_by_file = {p['file']: p for p in manifest.get('pages', [])}
    staging = str(st.get('staging_mode', '0')).strip() == '1'
    site_name = st.get('site_name') or manifest.get('name', 'Aeline')
    site_desc = st.get('site_description') or manifest.get('description', '')
    article_manifest = manifest.get('articles', {})
    detail_template_file = article_manifest.get('detail_template', '')
    detail_tpl = ''
    if detail_template_file:
        detail_tpl = open(os.path.join(src, detail_template_file), encoding='utf-8', errors='replace').read()

    def base_inject(h, canonical, page_seo=None, is_article=False, article=None):
        nonlocal staging
        h = strip_old_scripts(h)
        h = apply_contact_info(h, reps)
        h = inject_before_head_end(h, theme_css)
        head_extra = ''
        if canonical:
            head_extra += '<link rel="canonical" href="' + esc_attr(canonical) + '"/>\n'
            head_extra += '<meta property="og:url" content="' + esc_attr(canonical) + '"/>\n'
        org = {
            '@context': 'https://schema.org', '@type': 'Organization',
            'name': site_name, 'url': site_url + '/',
            'email': st.get('contact_email') or '', 'telephone': st.get('site_phone') or ''
        }
        website = {'@context': 'https://schema.org', '@type': 'WebSite', 'name': site_name, 'url': site_url + '/'}
        if not is_article:
            head_extra += '<script type="application/ld+json">' + json.dumps(org, ensure_ascii=False) + '</script>\n'
            head_extra += '<script type="application/ld+json">' + json.dumps(website, ensure_ascii=False) + '</script>\n'
        h = inject_before_head_end(h, head_extra)
        # noindex
        if not is_article:
            noindex = staging or bool(page_seo and int(page_seo.get('noindex') or 0))
            if noindex:
                h = re.sub(r'<meta[^>]*name=["\']robots["\'][^>]*>\s*', '', h, flags=re.I)
                h = h.replace('</head>', '<meta name="robots" content="' + ('noindex,nofollow' if staging else 'noindex') + '"/>\n</head>', 1)
        # 代码注入
        if st.get('inject_head'):
            h = h.replace('</head>', st.get('inject_head') + '\n</head>', 1)
        body_extra = ''
        if st.get('inject_body'):
            body_extra += st.get('inject_body') + '\n'
        ws = manifest.get('widgets', {})
        if ws.get('chat_script'):
            body_extra += '<script src="' + ws['chat_script'] + '" defer></script>\n'
        if ws.get('runtime_script'):
            body_extra += '<script src="' + ws['runtime_script'] + '?v=2" defer></script>\n'
        if body_extra:
            h = h.replace('</body>', body_extra + '</body>', 1)
        return h

    out_htmls = []  # (rel_path, noindex?, in_sitemap?)

    # 1) manifest 页面
    contact_form_cfg = manifest.get('form', {})
    for pg in manifest.get('pages', []):
        fn = pg['file']
        sp = os.path.join(src, fn)
        if not os.path.exists(sp):
            print('missing template page', fn)
            continue
        h = open(sp, encoding='utf-8', errors='replace').read()
        h = strip_old_scripts(h)
        h = apply_slots(h, pg, None, con)
        h = apply_contact_info(h, reps)
        seo = seo_rows.get(fn, {})
        title = seo.get('title') or pg.get('title') or site_name
        desc = seo.get('description') or pg.get('description') or site_desc
        h = set_title(h, title)
        h = set_meta_desc(h, desc)
        # og title/desc
        h = inject_before_head_end(h, '<meta property="og:title" content="' + esc_attr(title) + '"/>\n<meta property="og:description" content="' + esc_attr(desc) + '"/>\n')
        # FAQ 区块
        faq_cfg = manifest.get('faq', {})
        if faq_cfg.get('page') == fn and faqs:
            fb = build_faq_block(faqs, faq_cfg)
            anchor = faq_cfg.get('insert_before', '<footer')
            idx = h.rfind(anchor)
            if idx > 0:
                h = h[:idx] + fb + h[idx:]
            else:
                h = h.replace('</body>', fb + '</body>', 1)
            ld_faq = {
                '@context': 'https://schema.org', '@type': 'FAQPage',
                'mainEntity': [{'@type': 'Question', 'name': f['question'], 'acceptedAnswer': {'@type': 'Answer', 'text': f['answer']}} for f in faqs]
            }
            h = inject_before_head_end(h, '<script type="application/ld+json">' + json.dumps(ld_faq, ensure_ascii=False) + '</script>\n')
        # 文章列表页动态卡片
        if article_manifest.get('list_page') == fn:
            start_pat = '<div role="list" class="content-blog_wrap w-dyn-items">'
            si = h.find(start_pat)
            if si >= 0:
                end = find_balanced_div(h, si)
                inner = h[si:end]
                snippet = find_card_snippet(inner.replace(start_pat, '<div>', 1))
                cards = ''.join(render_card(snippet, a, site_url) for a in published) if snippet else ''
                if not cards:
                    cards = '<div class="w-dyn-item" style="padding:20px;color:#585858">No articles yet.</div>'
                open_tag = start_pat
                h = h[:si] + open_tag + cards + '</div>' + h[end:]
        # 联系页表单适配
        if contact_form_cfg.get('page') == fn:
            sel = contact_form_cfg.get('selector', 'form')
            fi = h.find(sel)
            if fi >= 0:
                tag_start = h.rfind('<form', 0, fi + len(sel))
                if tag_start >= 0:
                    tag_end = h.find('>', tag_start)
                    tag = h[tag_start:tag_end]
                    if 'data-lead-form' not in tag:
                        fields = contact_form_cfg.get('fields', {})
                        attrs = ' data-lead-form data-field-name="' + esc_attr(fields.get('name', 'name')) + '" data-field-email="' + esc_attr(fields.get('email', 'email')) + '" data-field-phone="' + esc_attr(fields.get('phone', '')) + '" data-field-message="' + esc_attr(fields.get('message', 'message')) + '"'
                        h = h[:tag_end] + attrs + h[tag_end:]
        canon = site_url + '/' + fn
        h = base_inject(h, canon, seo)
        out_htmls.append((fn, bool(staging or int(seo.get('noindex') or 0)), True))
        open(os.path.join(site_root, fn), 'w', encoding='utf-8').write(h)

    # 2) 模板其余静态页（保留导航/更多页面可用，仅统一注入）
    for fn in manifest.get('static_pages', []):
        sp = os.path.join(src, fn)
        if not os.path.exists(sp):
            continue
        h = open(sp, encoding='utf-8', errors='replace').read()
        h = strip_old_scripts(h)
        h = apply_contact_info(h, reps)
        h = base_inject(h, site_url + '/' + fn, None)
        open(os.path.join(site_root, fn), 'w', encoding='utf-8').write(h)
        out_htmls.append((fn, staging, True))

    # 3) 文章详情页
    article_urls = []
    if detail_tpl:
        pattern = article_manifest.get('output_pattern', 'post_{slug}.html')
        for a in published:
            out_name = pattern.replace('{slug}', urllib.parse.quote(str(a['slug'])))
            h = render_article_detail(detail_tpl, a, st, manifest)
            h = base_inject(h, site_url + '/' + out_name, None, is_article=True, article=a)
            open(os.path.join(site_root, out_name), 'w', encoding='utf-8').write(h)
            out_htmls.append((out_name, staging or int(a.get('in_sitemap') if a.get('in_sitemap') is not None else 1) == 0, bool(int(a.get('in_sitemap') if a.get('in_sitemap') is not None else 1))))
            article_urls.append((a, site_url + '/' + out_name))
        # 模板自带的示例博客详情页不输出（避免与后台文章混淆）

    # 4) sitemap / robots / llms
    urls = []
    for fn, noindex, in_sm in out_htmls:
        if noindex or not in_sm:
            continue
        urls.append(site_url + '/' + ('' if fn == 'index.html' else fn))
    sitemap = '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' + \
              ''.join('<url><loc>' + urllib.parse.quote(u, safe=':/') + '</loc></url>\n' for u in urls) + '</urlset>\n'
    open(os.path.join(site_root, 'sitemap.xml'), 'w', encoding='utf-8').write(sitemap)
    if staging:
        robots = 'User-agent: *\nDisallow: /\n'
    else:
        robots = 'User-agent: *\nAllow: /\n\nSitemap: ' + site_url + '/sitemap.xml\n'
    open(os.path.join(site_root, 'robots.txt'), 'w', encoding='utf-8').write(robots)
    llms = '# ' + site_name + '\n\n> ' + (site_desc or '') + '\n\n## Pages\n'
    for pg in manifest.get('pages', []):
        llms += '- [' + pg.get('label', pg['file']).split(' (')[0] + '](' + site_url + '/' + pg['file'] + ')\n'
    llms += '\n## Articles\n'
    for a, u in article_urls:
        llms += '- [' + a['title'] + '](' + u + '): ' + (a.get('excerpt') or a.get('seo_description') or '').replace('\n', ' ') + '\n'
    llms += '\n## FAQ\n'
    for f in faqs:
        llms += '### ' + f['question'] + '\n' + f['answer'] + '\n\n'
    open(os.path.join(site_root, 'llms.txt'), 'w', encoding='utf-8').write(llms)

    con.commit()
    con.close()
    print(json.dumps({'ok': True, 'template': template_id, 'pages': len(out_htmls), 'articles': len(article_urls), 'faqs': len(faqs), 'staging': staging}))


def preview_article(article_id):
    con = db_conn()
    st = {r['key']: r['value'] for r in con.execute('SELECT key,value FROM settings')}
    template_id = os.environ.get('GENERIC_TEMPLATE') or st.get('template_id') or 'aeline'
    tdir = os.path.join(ROOT, 'templates', template_id)
    manifest = json.load(open(os.path.join(tdir, 'template.json'), encoding='utf-8'))
    src = os.path.join(tdir, manifest.get('source', 'source'))
    row = con.execute('SELECT * FROM articles WHERE id=?', (article_id,)).fetchone()
    if not row:
        print('article not found', file=sys.stderr)
        sys.exit(1)
    a = dict(row)
    tpl_file = manifest.get('articles', {}).get('detail_template', '')
    tpl = open(os.path.join(src, tpl_file), encoding='utf-8', errors='replace').read()
    site_url = (st.get('site_url') or manifest.get('site_url') or DEFAULT_SITE_URL).rstrip('/')
    h = render_article_detail(tpl, a, st, manifest, base_href=site_url + '/', preview=True)
    print(h)


if __name__ == '__main__':
    if len(sys.argv) >= 3 and sys.argv[1] == '--preview-article':
        preview_article(int(sys.argv[2]))
    else:
        build()
