#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""校验一套模板的 template.json 与 source 文件是否自洽（只用标准库）。

用法：
  python3 validate_template.py --dir app/templates/aeline
  python3 validate_template.py --dir app/templates/nova --source source

检查项：
  - 必填字段齐不齐（id/name/pages/faq/articles/form/contact/theme/widgets）
  - 槽位正则能不能编译、在对应页面里是否恰好命中一次（命中 0 次=报错，多次=警告）
  - 文章列表页 / 详情样板页 / FAQ 页 / 表单页 / 静态页文件是否存在
  - 表单 selector 在页面源码里找不找得到；FAQ 插入锚点存不存在
  - 主题变量名在 CSS 里存不存在；联系方式替换正则是否合法
输出 JSON：{"ok": true/false, "errors": [...], "warnings": [...], "stats": {...}}
"""
import argparse
import json
import os
import re
import sys

REQUIRED = ['id', 'name', 'pages', 'faq', 'articles', 'form', 'contact', 'theme', 'widgets']


def validate(tdir, source_name='source'):
    errors, warnings, stats = [], [], {}
    mpath = os.path.join(tdir, 'template.json')
    if not os.path.isfile(mpath):
        return {'ok': False, 'errors': ['缺少 template.json: ' + mpath], 'warnings': [], 'stats': {}}
    try:
        m = json.load(open(mpath, encoding='utf-8'))
    except Exception as e:  # noqa
        return {'ok': False, 'errors': ['template.json 不是合法 JSON: ' + str(e)], 'warnings': [], 'stats': {}}
    src = os.path.join(tdir, m.get('source') or source_name)

    for k in REQUIRED:
        if k not in m:
            errors.append('缺少必填字段: ' + k)
    if not os.path.isdir(src):
        errors.append('缺少模板源码目录: ' + src)
        return {'ok': False, 'errors': errors, 'warnings': warnings, 'stats': stats}

    cache = {}

    def read(fn):
        if fn not in cache:
            p = os.path.join(src, fn)
            cache[fn] = open(p, encoding='utf-8', errors='replace').read() if os.path.isfile(p) else None
        return cache[fn]

    # pages / slots
    pages = m.get('pages') or []
    stats['pages'] = len(pages)
    stats['slots'] = 0
    if not pages:
        errors.append('pages 为空：至少要有首页')
    for pg in pages:
        fn = pg.get('file', '')
        html = read(fn)
        if html is None:
            errors.append('pages 里的文件不存在: ' + fn)
            continue
        for sl in pg.get('slots') or []:
            stats['slots'] += 1
            rx = sl.get('regex')
            name = '%s#%s' % (fn, sl.get('slot', '?'))
            if not rx:
                errors.append('槽位缺少 regex: ' + name)
                continue
            try:
                pat = re.compile(rx, re.I)
            except re.error as e:
                errors.append('正则编不过 %s: %s' % (name, e))
                continue
            n = len(pat.findall(html))
            if n == 0:
                errors.append('槽位正则在页面里没命中: ' + name)
            elif n > 1:
                warnings.append('槽位正则命中 %d 次（建议只命中 1 次）: %s' % (n, name))

    # articles
    art = m.get('articles') or {}
    for k in ('list_page', 'detail_template', 'output_pattern'):
        if not art.get(k):
            errors.append('articles.%s 未填写' % k)
    if art.get('list_page') and read(art['list_page']) is None:
        errors.append('文章列表页不存在: ' + art['list_page'])
    if art.get('detail_template') and read(art['detail_template']) is None:
        errors.append('文章详情样板页不存在: ' + art['detail_template'])
    if art.get('output_pattern') and '{slug}' not in art['output_pattern']:
        errors.append('articles.output_pattern 必须包含 {slug}')

    # form
    form = m.get('form') or {}
    fhtml = read(form.get('page', ''))
    if fhtml is None:
        errors.append('表单所在页面不存在: ' + str(form.get('page')))
    else:
        sel = form.get('selector') or ''
        if not sel:
            errors.append('form.selector 未填写')
        else:
            try:
                if sel not in fhtml and not re.search(sel, fhtml):
                    errors.append('form.selector 在页面里找不到: ' + sel)
            except re.error:
                if sel not in fhtml:
                    errors.append('form.selector 在页面里找不到: ' + sel)
    fields = form.get('fields') or {}
    for k in ('name', 'email', 'message'):
        if not fields.get(k):
            warnings.append('form.fields.%s 为空（如果模板确实没有这个字段可忽略）' % k)

    # faq
    faq = m.get('faq') or {}
    qhtml = read(faq.get('page', ''))
    if qhtml is None:
        errors.append('FAQ 页面不存在: ' + str(faq.get('page')))
    elif faq.get('insert_before') and faq['insert_before'] not in qhtml:
        errors.append('FAQ 插入锚点不在页面里: ' + str(faq.get('insert_before')))

    # contact
    for rule in (m.get('contact') or {}).get('replace') or []:
        if not isinstance(rule, (list, tuple)) or len(rule) != 2:
            errors.append('contact.replace 每一项必须是 [查找, 替换]: %r' % (rule,))
            continue
        try:
            re.compile(rule[0])
        except re.error as e:
            errors.append('contact.replace 正则不合法 %r: %s' % (rule[0], e))

    # theme
    css_text = ''
    for root, _, fns in os.walk(src):
        for fn in fns:
            if fn.lower().endswith('.css'):
                css_text += open(os.path.join(root, fn), encoding='utf-8', errors='replace').read()
    for k, v in (m.get('theme') or {}).get('map', {}).items():
        if not v:
            continue
        if v not in css_text:
            warnings.append('theme.map.%s 指向的 CSS 变量 %s 在样式文件里没找到（可能颜色不会生效）' % (k, v))

    # widgets
    w = m.get('widgets') or {}
    for k in ('chat_script', 'runtime_script'):
        if not w.get(k):
            errors.append('widgets.%s 未填写' % k)

    # static pages
    missing_static = [f for f in (m.get('static_pages') or []) if read(f) is None]
    if missing_static:
        warnings.append('static_pages 里有不存在的文件: ' + ', '.join(missing_static))

    stats['files_in_source'] = sum(len(fns) for _, _, fns in os.walk(src))
    return {'ok': not errors, 'errors': errors, 'warnings': warnings, 'stats': stats}


def main():
    ap = argparse.ArgumentParser(description='校验模板说明书 template.json')
    ap.add_argument('--dir', required=True, help='模板目录（里面有 template.json 和 source/）')
    ap.add_argument('--source', default='source')
    a = ap.parse_args()
    res = validate(a.dir, a.source)
    print(json.dumps(res, ensure_ascii=False, indent=1))
    return 0 if res['ok'] else 1


if __name__ == '__main__':
    sys.exit(main())
