#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""通用模板建站系统 · 端到端测试套件（测试案例）
覆盖：模板契约 / 后台认证与角色 / 内容编辑→构建 / 页面文案 / SEO与noindex / 主题与联系方式 /
     代码注入 / FAQ CRUD与排序 / 文章 CRUD+预览+列表详情 / 询盘闭环 / 访问统计 /
     备份与审计 / 智能客服隔离克隆 / 模板可复用构建（第二站点目录）。
运行（在实例目录下）：GENERIC_ADMIN_PASSWORD=你的后台密码 python3 tests/test_generic.py
可用环境变量：GENERIC_ROOT / TEST_API_BASE / TEST_SITE_BASE / GENERIC_ADMIN_PASSWORD
"""
import os, re, json, time, sqlite3, subprocess, shutil, urllib.request, urllib.error, urllib.parse, sys

API = os.environ.get('TEST_API_BASE', 'http://127.0.0.1:18950/api')
SITE = os.environ.get('TEST_SITE_BASE', 'https://aeline.nbshunyikeji.com').rstrip('/')
ROOT = os.environ.get('GENERIC_ROOT', '/opt/generic-cms')
DB = os.environ.get('GENERIC_DB', ROOT + '/data/cms.db')
ADMIN = ('admin', os.environ.get('GENERIC_ADMIN_PASSWORD', ''))

passed, failed = [], []


def req(method, url, body=None, token=None, headers=None, timeout=120, raw=False, base=API):
    hdrs = {'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36'}
    if token:
        hdrs['Authorization'] = 'Bearer ' + token
    if headers:
        hdrs.update(headers)
    data = None
    if body is not None:
        if isinstance(body, (bytes, bytearray)):
            data = bytes(body)
            if 'Content-Type' not in (headers or {}):
                hdrs.pop('Content-Type', None)
        elif isinstance(body, str):
            data = body.encode('utf-8')
        else:
            data = json.dumps(body).encode('utf-8')
    r = urllib.request.Request(url if url.startswith('http') else base + url, data=data, method=method, headers=hdrs)
    try:
        resp = urllib.request.urlopen(r, timeout=timeout)
        b = resp.read()
        if raw:
            return resp.status, b.decode('utf-8', 'replace'), resp.headers
        try:
            j = json.loads(b) if b else {}
        except Exception:
            j = {'_raw': b[:300].decode('utf-8', 'replace')}
        return resp.status, j
    except urllib.error.HTTPError as e:
        b = e.read()
        try:
            j = json.loads(b) if b else {}
        except Exception:
            j = {'_raw': b[:300].decode('utf-8', 'replace')}
        return e.code, j


def site_get(path):
    sep = '&' if '?' in path else '?'
    url = SITE + path + (sep if path.endswith('.html') or path == '/' else '')
    if not path.startswith('/'):
        path = '/' + path
    url = SITE + path
    r = urllib.request.Request(url, headers={'User-Agent': 'GenericCMS-Test/1.0'})
    try:
        resp = urllib.request.urlopen(r, timeout=30)
        return resp.status, resp.read().decode('utf-8', 'replace')
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode('utf-8', 'replace')


def check(name, cond, detail=''):
    if cond:
        passed.append(name)
        print('  PASS ', name)
    else:
        failed.append((name, detail))
        print('  FAIL ', name, '-', detail)


def login(u, p):
    st, d = req('POST', '/login', {'username': u, 'password': p})
    return st, (d.get('token') if isinstance(d, dict) else None), d


def publish(tok):
    st, d = req('POST', '/publish', {}, token=tok, timeout=120)
    if not (st == 200 and d.get('ok')):
        raise RuntimeError('publish failed: %s %s' % (st, d))


def reset_baseline(tok):
    """确保测试结束后恢复基础状态"""
    req('PUT', '/settings', {'staging_mode': '0', 'theme_primary': '#2453ff', 'theme_bg': '#ffffff', 'theme_text': '#0a0a0f', 'theme_accent': '#d6fd70',
                             'contact_email': 'hello@jiewai.cn', 'whatsapp_enabled': '0', 'whatsapp_number': '', 'cookie_notice_enabled': '0', 'inject_head': '', 'inject_body': ''}, token=tok)
    publish(tok)


def main():
    print('== 1. 模板契约 ==============================================')
    manifest_path = ROOT + '/templates/aeline/template.json'
    manifest = json.load(open(manifest_path, encoding='utf-8'))
    check('template.json 可解析且含 id/name/pages', manifest.get('id') == 'aeline' and len(manifest.get('pages', [])) >= 5)
    src_dir = ROOT + '/templates/aeline/' + manifest.get('source', 'source')
    check('模板源目录存在', os.path.isdir(src_dir))
    check('manifest 页面源文件齐全', all(os.path.exists(os.path.join(src_dir, p['file'])) for p in manifest['pages']))
    check('文章详情模板存在', os.path.exists(os.path.join(src_dir, manifest['articles']['detail_template'])))
    check('表单 / FAQ / 主题 契约字段齐全', all(k in manifest for k in ('form', 'faq', 'theme', 'articles', 'contact')))
    check('每个可编辑页面均定义槽位与正则', all(p.get('slots') and all(s.get('regex') or s.get('tag') for s in p['slots']) for p in manifest['pages']))

    print('== 2. 后台认证与角色 ==========================================')
    st, _, _ = login('admin', 'wrong-pass')
    check('错误密码登录被拒', st == 401, st)
    st, tok, d = login(*ADMIN)
    check('管理员登录成功并返回 JWT', st == 200 and tok and d.get('user', {}).get('role') == 'admin', (st, d))
    st, me = req('GET', '/me', token=tok)
    check('/api/me 返回管理员信息', st == 200 and me.get('user', {}).get('username') == 'admin')
    # 创建临时 editor / agent
    for u in req('GET', '/users', token=tok)[1].get('items', []):
        if u['username'] in ('t_editor', 't_agent'):
            req('DELETE', '/users/' + str(u['id']), token=tok)
    st, ed = req('POST', '/users', {'username': 't_editor', 'password': 'TestPass123', 'display_name': '测试编辑', 'role': 'editor'}, token=tok)
    st2, ag = req('POST', '/users', {'username': 't_agent', 'password': 'TestPass123', 'display_name': '测试客服', 'role': 'agent'}, token=tok)
    check('管理员可创建 editor / agent 账号', st == 200 and st2 == 200, (st, ed, st2, ag))
    _, etok, _ = login('t_editor', 'TestPass123')
    _, atok, _ = login('t_agent', 'TestPass123')
    st, _ = req('GET', '/users', token=etok)
    check('editor 不能访问用户管理（403）', st == 403, st)
    st, _ = req('GET', '/page-copy', token=etok)
    check('editor 可访问页面文案', st == 200, st)
    st, _ = req('PUT', '/settings', {'inject_head': '<meta name="x" content="1">'}, token=etok)
    check('editor 不能改代码注入等敏感设置（403）', st == 403, st)
    st, _ = req('GET', '/articles', token=atok)
    check('agent 不能访问文章管理（403）', st == 403, st)
    st, _ = req('GET', '/inquiries', token=atok)
    check('agent 可访问询盘', st == 200, st)
    st, cs = req('GET', '/cs/admin/stats', token=atok)
    check('agent 可访问智能客服（代理克隆服务）', st == 200 and 'conversations' in (cs or {}), (st, cs))
    for u in req('GET', '/users', token=tok)[1].get('items', []):
        if u['username'] in ('t_editor', 't_agent'):
            req('DELETE', '/users/' + str(u['id']), token=tok)

    print('== 3. 站点构建与模板适配（复现现有站点核心能力） ====================')
    publish(tok)
    st, home = site_get('/')
    check('首页 200 且 title 来自 manifest', st == 200 and '<title>Aeline' in home, st)
    check('首页 h1 来自页面文案槽位', 'Building the future with AI and strategy' in home)
    check('主题 CSS 变量注入（--base--blue）', '--base--blue:#2453ff' in home)
    check('FAQ 区块插入首页（4 条）', home.count('class="site-faq-item"') == 4, home.count('class="site-faq-item"'))
    check('首页包含 FAQPage 与 Organization 结构化数据', '"@type": "FAQPage"' in home and '"@type": "Organization"' in home)
    check('首页注入统计/挂件运行时与智能客服脚本', '/site-runtime.js' in home and '/ai-cs/cs-widget.js' in home)
    check('模板站注入脚本已清除（无 nb-*.js）', '/nb-' not in home)
    check('首页 canonical + og', 'rel="canonical"' in home and 'og:title' in home)
    st, blog = site_get('/blog.html')
    check('博客列表页 200', st == 200)
    cards = re.findall(r'href="(post_[^"]+\.html)"', blog)
    check('博客列表渲染 3 篇已发布文章卡片', len(set(cards)) == 3, cards)
    pub_slugs = [a['slug'] for a in req('GET', '/articles', token=tok)[1]['items'] if a['status'] == 'published']
    check('博客卡片链接对应文章 slug', all(('post_' + s + '.html') in cards for s in pub_slugs if s in ('turning-data-into-strategy', '5-ways-ai-streamline-operations', 'global-b2b-market-entry')))
    st, about = site_get('/about-us_about-us.html')
    check('关于页 200 且槽位文案存在', st == 200 and 'Empowering businesses through strategy and AI' in about)
    st, contact = site_get('/contact-us_contact-us.html')
    check('联系页 200 且表单已适配 data-lead-form', st == 200 and 'data-lead-form' in contact and 'data-field-name="Name"' in contact)
    check('联系页联系方式已替换为后台配置', 'hello@jiewai.cn' in contact and 'Consulting@gmail.com' not in contact)
    st, pricing = site_get('/pricing.html')
    check('模板其他静态页保留可访问', st == 200)
    st, sm = site_get('/sitemap.xml')
    check('sitemap 包含首页/文章/联系页', st == 200 and '/blog.html' in sm and '/post_turning-data-into-strategy.html' in sm)
    st, rb = site_get('/robots.txt')
    check('robots 允许收录并指向 sitemap', st == 200 and 'Allow: /' in rb and 'Sitemap:' in rb)
    st, llms = site_get('/llms.txt')
    check('llms.txt 含站点名/页面/文章/FAQ', st == 200 and 'Aeline' in llms and 'Turning Data into Strategy' in llms and 'What services does Aeline provide' in llms)
    st, post = site_get('/post_turning-data-into-strategy.html')
    check('文章详情页按模板渲染（标题/正文/日期）', st == 200 and 'Turning Data into Strategy: The Power of Analytics' in post and 'Data only creates value' in post and 'September 22, 2025' not in post)
    check('文章详情含 Article 结构化数据与 canonical', '"@type": "Article"' in post and 'canonical' in post)
    check('首页图片资源可访问', site_get('/_cdn/cdn.prod.website-files.com/6929c116366a14507fc8424d/69a5007e9793bec9aef0bae6_card.avif')[0] == 200)

    print('== 4. 页面文案 & SEO 编辑闭环 =====================================')
    orig_copy = req('GET', '/page-copy', token=tok)[1]['items']
    # 修改首页 h1 并发布
    check('page-copy 已按 manifest 自动种子（5 页）', len(set(x['page_file'] for x in orig_copy)) >= 5, len(orig_copy))
    st, _ = req('PUT', '/page-copy', {'items': [{'page_file': 'index.html', 'slot': 'h1', 'content': 'Generic Template Engine <Test>'}]}, token=tok)
    check('保存页面文案成功', st == 200, st)
    publish(tok)
    _, home2 = site_get('/')
    check('页面文案修改已生效且 HTML 转义', 'Generic Template Engine &lt;Test&gt;' in home2, 'escaped h1 missing')
    # 恢复
    req('PUT', '/page-copy', {'items': [{'page_file': 'index.html', 'slot': 'h1', 'content': manifest['pages'][0]['slots'][0]['default']}]}, token=tok)
    # 页面 SEO
    orig_seo = {x['page_file']: x for x in req('GET', '/page-seo', token=tok)[1]['items']}
    st, _ = req('PUT', '/page-seo', {'items': [{'page_file': 'about-us_about-us.html', 'title': 'Custom About Title', 'description': 'Custom About Description', 'og_image': '', 'noindex': 1}]}, token=tok)
    check('保存页面 SEO 成功', st == 200, st)
    publish(tok)
    _, ab2 = site_get('/about-us_about-us.html')
    _, sm2 = site_get('/sitemap.xml')
    check('页面 SEO 标题/描述生效', '<title>Custom About Title</title>' in ab2 and 'Custom About Description' in ab2)
    check('noindex 页面输出 robots noindex 且移出 sitemap', 'content="noindex"' in ab2 and 'about-us_about-us.html' not in sm2)
    old = orig_seo.get('about-us_about-us.html', {})
    req('PUT', '/page-seo', {'items': [{'page_file': 'about-us_about-us.html', 'title': old.get('title') or 'About Aeline', 'description': old.get('description') or '', 'og_image': old.get('og_image') or '', 'noindex': 0}]}, token=tok)
    publish(tok)
    req('PUT', '/page-copy', {'items': [{'page_file': 'index.html', 'slot': 'h1', 'content': manifest['pages'][0]['slots'][0]['default']}]}, token=tok)

    print('== 5. 主题色 / 联系方式 / 挂件配置 / 代码注入 =======================')
    st, _ = req('PUT', '/settings', {'theme_primary': '#e11d48', 'contact_email': 'sales@aeline-demo.test', 'whatsapp_enabled': '1', 'whatsapp_number': '8613800000000',
                                     'cookie_notice_enabled': '1', 'cookie_notice_text': 'Test cookie notice', 'inject_body': '<script>window.__genericInjected = 1;</script>'}, token=tok)
    check('保存主题/联系方式/挂件/注入设置', st == 200, st)
    publish(tok)
    _, home3 = site_get('/')
    _, contact3 = site_get('/contact-us_contact-us.html')
    _, cfg = req('GET', '/site-config', base=SITE + '/api')
    check('主题主色写入前端 CSS 变量', '--base--blue:#e11d48' in home3)
    check('联系方式全站替换为后台新邮箱', 'sales@aeline-demo.test' in contact3)
    check('site-config 返回挂件与 Cookie 配置', cfg.get('whatsapp_enabled') is True and cfg.get('cookie_notice_enabled') is True and cfg.get('whatsapp_number') == '8613800000000')
    check('全站代码注入写入所有页面', 'window.__genericInjected = 1;' in home3 and 'window.__genericInjected = 1;' in contact3)
    reset_baseline(tok)
    _, home4 = site_get('/')
    check('恢复默认配置后主题色与注入已清除', '--base--blue:#2453ff' in home4 and '__genericInjected' not in home4)

    print('== 6. FAQ CRUD 与排序 ===========================================')
    faq_ids_before = [f['id'] for f in req('GET', '/faqs', token=tok)[1]['items']]
    st, nf = req('POST', '/faqs', {'question': 'TEST: Do you support multi-language sites?', 'answer': 'Yes, templates can be localized.', 'category': 'Test', 'sort': 99, 'enabled': 1}, token=tok)
    check('新增 FAQ 成功', st == 200, (st, nf))
    fq = [f for f in req('GET', '/faqs', token=tok)[1]['items'] if f['question'].startswith('TEST: Do you support')]
    fid = fq[0]['id'] if fq else None
    publish(tok)
    _, home5 = site_get('/')
    check('新增 FAQ 构建到首页与 FAQPage', 'TEST: Do you support multi-language sites?' in home5 and home5.count('class="site-faq-item"') == 5)
    # 置顶排序（reorder）
    all_ids = [f['id'] for f in req('GET', '/faqs', token=tok)[1]['items']]
    new_order = [fid] + [i for i in all_ids if i != fid]
    st, _ = req('POST', '/faqs/reorder', {'ids': new_order}, token=tok)
    check('FAQ 排序接口成功', st == 200, st)
    publish(tok)
    _, home6 = site_get('/')
    pos_test = home6.find('TEST: Do you support multi-language sites?')
    pos_orig = home6.find('What services does Aeline provide?')
    check('排序后新 FAQ 位于第一条', 0 <= pos_test < pos_orig, (pos_test, pos_orig))
    # 清理：删除测试 FAQ，恢复原顺序
    if fid:
        req('DELETE', '/faqs/' + str(fid), token=tok)
    req('POST', '/faqs/reorder', {'ids': faq_ids_before}, token=tok)
    publish(tok)
    _, home7 = site_get('/')
    check('删除测试 FAQ 后恢复 4 条', 'TEST: Do you support multi-language sites?' not in home7 and home7.count('class="site-faq-item"') == 4)

    print('== 7. 文章草稿 / 预览 / 发布 / 删除 =============================')
    st, na = req('POST', '/articles', {'title': 'TEST: Draft Article Title', 'slug': 'test-draft-article', 'category': 'Test', 'excerpt': 'Test excerpt', 'body': '<p>Draft body paragraph</p><h3>Sub heading</h3><p>More text.</p>', 'status': 'draft'}, token=tok)
    aid = na.get('id') if isinstance(na, dict) else None
    check('新建草稿文章成功', st == 200 and aid, (st, na))
    publish(tok)
    _, blog_d = site_get('/blog.html')
    check('草稿不出现在博客列表且无静态页', 'post_test-draft-article.html' not in blog_d and site_get('/post_test-draft-article.html')[0] != 200)
    st, prev, _ = req('GET', '/preview/article/%s?t=%s' % (aid, urllib.parse.quote(tok)), raw=True, base=API)
    check('草稿预览按模板详情页渲染', st == 200 and 'TEST: Draft Article Title' in prev and 'Draft body paragraph' in prev and 'noindex' in prev and 'w-richtext' in prev)
    req('PUT', '/articles/' + str(aid), {'status': 'published', 'published_at': '2026-12-16 10:00:00'}, token=tok)
    publish(tok)
    _, blog_p = site_get('/blog.html')
    check('发布后文章出现在博客列表', 'post_test-draft-article.html' in blog_p)
    st, ptest = site_get('/post_test-draft-article.html')
    check('发布后生成模板文章详情页', st == 200 and 'TEST: Draft Article Title' in ptest and 'Draft body paragraph' in ptest)
    _, l2 = site_get('/llms.txt')
    _, sm3 = site_get('/sitemap.xml')
    check('新文章进入 sitemap 与 llms.txt', 'post_test-draft-article.html' in sm3 and 'TEST: Draft Article Title' in l2)
    req('DELETE', '/articles/' + str(aid), token=tok)
    publish(tok)
    check('删除文章后静态页与列表卡片移除', site_get('/post_test-draft-article.html')[0] != 200 and 'post_test-draft-article.html' not in site_get('/blog.html')[1])

    print('== 8. 询盘闭环（前台提交 → 后台详情/跟进/导出/删除） ================= ===')
    t_phone = '+86 13800000000'
    st, r = req('POST', '/inquiry', '{"name":"模板测试用户","email":"template-test@example.com","message":"想了解模板建站与 AI 客服集成","company":"测试贸易公司","phone":"+86 13800000000"}', headers={'Content-Type': 'text/plain;charset=UTF-8'}, base=SITE + '/api')
    check('前台同源接口提交询盘成功（text/plain）', st == 200 and r.get('ok'), (st, r))
    st, r = req('POST', '/inquiry', {'name': '', 'email': '', 'message': ''}, base=SITE + '/api')
    check('空询盘被拒绝（400）', st == 400, st)
    st, r = req('POST', '/inquiry', {'name': 'only-phone', 'email': '', 'phone': '13800000000', 'message': 'phone only'}, base=SITE + '/api')
    check('仅手机/微信也可提交询盘', st == 200 and r.get('ok'), (st, r))
    inqs = req('GET', '/inquiries', token=tok)[1]['items']
    test_inq = [x for x in inqs if x['email'] == 'template-test@example.com']
    phone_inq = [x for x in inqs if x['name'] == 'only-phone']
    check('新询盘进入后台列表', len(test_inq) == 1 and len(phone_inq) == 1, (len(test_inq), len(phone_inq)))
    iid = test_inq[0]['id'] if test_inq else None
    if iid:
        st, det = req('GET', '/inquiries/' + str(iid), token=tok)
        d = det if isinstance(det, dict) else {}
        check('询盘详情返回完整信息', st == 200 and d.get('inquiry', {}).get('company') == '测试贸易公司' and d.get('inquiry', {}).get('phone') == '+86 13800000000', (st, list(d.keys())))
        st, nr = req('POST', '/inquiries/' + str(iid) + '/notes', {'content': '电话沟通：客户需要多语言模板站方案'}, token=tok)
        check('添加跟进记录成功', st == 200 and nr.get('ok'), (st, nr))
        req('PUT', '/inquiries/' + str(iid), {'status': 'replied', 'assigned_to': 'admin', 'next_follow_at': '2026-12-20 10:00:00'}, token=tok)
        d2 = req('GET', '/inquiries/' + str(iid), token=tok)[1]
        check('跟进状态/负责人/下次跟进时间保存', d2.get('inquiry', {}).get('status') == 'replied' and d2.get('inquiry', {}).get('assigned_to') == 'admin' and len(d2.get('notes', [])) >= 1)
        st, csv, _ = req('GET', '/inquiries/export', token=tok, raw=True)
        check('询盘导出 CSV 含测试记录', st == 200 and 'template-test@example.com' in csv, st)
    for x in test_inq + phone_inq:
        req('DELETE', '/inquiries/' + str(x['id']), token=tok)

    print('== 9. 访问统计（渠道归因） =======================================')
    for pth, ref in [('/', ''), ('/blog.html', 'https://www.google.com/'), ('/post_turning-data-into-strategy.html', 'https://chatgpt.com/')]:
        req('POST', '/track', {'path': pth, 'referrer': ref}, base=SITE + '/api')
    st, an = req('GET', '/analytics?days=7', token=tok)
    check('访问统计接口返回汇总/趋势/页面/渠道', st == 200 and 'channels' in an and 'pages' in an, (st, list(an.keys()) if isinstance(an, dict) else an))
    chans = {c.get('channel') for c in an.get('channels', [])}
    pages = {p.get('path') for p in an.get('pages', [])}
    check('统计记录页面与来源渠道（search/ai）', '/blog.html' in pages and ('search' in chans and 'ai' in chans), (pages, chans))

    print('== 10. 审计日志 / 备份 ===========================================')
    st, al = req('GET', '/audit-logs?limit=20', token=tok)
    check('操作日志记录了后台写操作', st == 200 and al.get('total', 0) > 0 and len(al.get('items', [])) > 0)
    st, bk = req('POST', '/backups/create', {}, token=tok)
    check('创建备份成功', st == 200 and bk.get('ok') and bk.get('name'), (st, bk))
    bname = bk.get('name') if isinstance(bk, dict) else None
    st, bl = req('GET', '/backups', token=tok)
    check('备份列表包含新备份', st == 200 and any(b['name'] == bname for b in bl.get('items', [])), bname)
    if bname:
        st, dbytes, _ = req('GET', '/backups/download/' + bname, token=tok, raw=True)
        # 二进制下载 raw 会按 utf8 解码，只校验返回 200 且不是空/HTML 错误
        check('备份文件可下载', st == 200 and len(dbytes) > 10000)

    print('== 11. 智能客服独立实例与挂件 ====================================')
    st, w = site_get('/ai-cs/cs-widget.js')
    check('官网挂件脚本可访问（隔离克隆实例）', st == 200 and 'JW_AI_CS' in w)
    st, cfg2 = req('GET', '/config', base=SITE + '/ai-cs/api')
    check('客服公开配置接口可用', st == 200 and 'siteName' in cfg2)
    st, csstats = req('GET', '/cs/admin/stats', token=tok)
    check('CMS 单点登录代理客服后台成功', st == 200 and csstats.get('kb', 0) >= 0)
    ok_embed = False
    try:
        r = urllib.request.urlopen(API.replace('/api', '') + '/ai-cs-admin?embed=1', timeout=20)
        html = r.read().decode('utf-8', 'replace')
        ok_embed = r.status == 200 and 'embed-mode' in html
    except Exception:
        pass
    check('客服嵌入页 HTML 含 embed 模式样式', ok_embed)

    print('== 12. 模板复用：同一通用内核构建第二个站点目录 =====================')
    tmp_root = '/tmp/generic-clone-site'
    tmp_db = '/tmp/generic-clone.db'
    shutil.rmtree(tmp_root, ignore_errors=True)
    _src = sqlite3.connect(DB); _dst = sqlite3.connect(tmp_db); _src.backup(_dst); _dst.close(); _src.close()
    env = dict(os.environ, GENERIC_SITE_ROOT=tmp_root, GENERIC_TEMPLATE='aeline', GENERIC_DB=tmp_db)
    p = subprocess.run(['/usr/bin/python3', ROOT + '/build.py'], env=env, capture_output=True, text=True, timeout=120)
    okclone = p.returncode == 0 and json.loads(p.stdout.strip().splitlines()[-1]).get('ok') if p.returncode == 0 else False
    check('使用同一模板/内核构建到独立站点目录成功', okclone, p.stdout[-200:] + p.stderr[-200:])
    check('第二站点目录产出首页/博客/文章详情', os.path.exists(tmp_root + '/index.html') and os.path.exists(tmp_root + '/blog.html') and os.path.exists(tmp_root + '/post_turning-data-into-strategy.html'))
    clone_home = open(tmp_root + '/index.html', encoding='utf-8').read() if os.path.exists(tmp_root + '/index.html') else ''
    check('第二站点同样完成 FAQ/主题/脚本注入', 'site-faq-item' in clone_home and '--base--blue' in clone_home and '/site-runtime.js' in clone_home)
    shutil.rmtree(tmp_root, ignore_errors=True)
    try: os.remove(tmp_db)
    except Exception: pass

    print('== 13. 测试阶段屏蔽开关（staging） ================================')
    req('PUT', '/settings', {'staging_mode': '1'}, token=tok)
    publish(tok)
    _, hs = site_get('/')
    _, rs = site_get('/robots.txt')
    check('staging 开启：全站 noindex,nofollow + robots 全站 Disallow', 'content="noindex,nofollow"' in hs and 'Disallow: /' in rs)
    req('PUT', '/settings', {'staging_mode': '0'}, token=tok)
    publish(tok)
    _, hs2 = site_get('/')
    _, rs2 = site_get('/robots.txt')
    check('staging 关闭：恢复可收录', 'noindex,nofollow' not in hs2 and 'Allow: /' in rs2)

    print('\n================ 测试结果 ================')
    print('PASSED: %d   FAILED: %d' % (len(passed), len(failed)))
    if failed:
        for n, det in failed:
            print('FAILED:', n, '->', str(det)[:300])
        sys.exit(1)
    print('ALL TESTS PASSED ✅')


if __name__ == '__main__':
    main()
