#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""从「模板库」镜像一套静态模板到本地 source 目录（只用 Python 标准库）。

用法：
  python3 fetch_template.py --url https://模板库域名/demo/<模板slug>/ --out app/templates/<id>/source

模板库域名被 DNS 拦截 / 直连不通时，改走源站 IP（带 Host 头）：
  python3 fetch_template.py --url https://模板库域名/demo/<slug>/ --out <dir> \
      --origin https://<源站IP> --host 模板库域名

做三件事：
  1. 抓取演示站所有页面（html）以及 css/js/图片/字体等资源，保持相对路径可用；
  2. 把外链 CDN 资源（如 xxx.website-files.com）下载到 _cdn/<域名>/<路径> 并改写引用；
  3. 去掉模板库演示站注入的 /nb-*.js 脚本。

输出 JSON 摘要：pages / assets / failed / bytes / files。
"""
import argparse
import json
import os
import re
import ssl
import sys
import threading
import time
import urllib.parse
import urllib.request

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/131.0 Safari/537.36")
ASSET_EXT = {
    '.css', '.js', '.mjs', '.png', '.jpg', '.jpeg', '.webp', '.avif', '.svg', '.gif', '.ico',
    '.woff', '.woff2', '.ttf', '.otf', '.eot', '.mp4', '.webm', '.json', '.xml', '.txt', '.pdf',
}
NB_SCRIPT_RE = re.compile(
    r'<script\b[^>]*\bsrc=["\'][^"\']*?/nb-[^"\']+["\'][^>]*>\s*</script>\s*', re.I)
ATTR_RE = re.compile(r'(\b(?:href|src|poster|data-src)=)(["\'])([^"\']+)\2', re.I)
SRCSET_RE = re.compile(r'(\bsrcset=)(["\'])([^"\']+)\2', re.I)
CSS_URL_RE = re.compile(r'url\(\s*(["\']?)([^)"\']+)\1\s*\)', re.I)
CSS_IMPORT_RE = re.compile(r'(@import\s+(?:url\(\s*)?)(["\'])([^"\']+)\2', re.I)


class Fetcher:
    def __init__(self, url, origin=None, host=None, timeout=40):
        self.base = url if url.endswith('/') else url + '/'
        u = urllib.parse.urlparse(self.base)
        self.host = u.netloc
        self.prefix = u.path
        self.origin = origin.rstrip('/') if origin else None
        self.host_header = host
        self.ctx = ssl._create_unverified_context()
        self.timeout = timeout

    def get(self, url, retries=1):
        last = None
        for i in range(retries + 1):
            try:
                fetch_url, headers = url, {'User-Agent': UA, 'Accept': '*/*'}
                if self.origin:
                    o = urllib.parse.urlparse(self.origin)
                    u = urllib.parse.urlparse(url)
                    fetch_url = '%s://%s%s%s' % (o.scheme, o.netloc, u.path, ('?' + u.query) if u.query else '')
                    headers['Host'] = self.host_header or u.netloc
                req = urllib.request.Request(fetch_url, headers=headers)
                with urllib.request.urlopen(req, context=self.ctx, timeout=self.timeout) as r:
                    return r.read(), (r.headers.get('Content-Type') or '')
            except Exception as e:  # noqa
                last = e
                time.sleep(0.6 * (i + 1))
        raise last

    def local_for(self, abs_url):
        """绝对 URL -> (本地相对路径, 类型 same/cdn)；不属于可本地化范围返回 (None, None)。"""
        u = urllib.parse.urlparse(abs_url)
        path = u.path or '/'
        if u.netloc == self.host and path.startswith(self.prefix):
            rel = path[len(self.prefix):]
            if rel == '' or rel.endswith('/'):
                rel += 'index.html'
            return rel, 'same'
        if u.scheme in ('http', 'https'):
            rel = '_cdn/' + u.netloc + '/' + path.lstrip('/')
            return rel, 'cdn'
        return None, None


def process_template(fetcher, out_dir, max_pages=120, clean=True):
    os.makedirs(out_dir, exist_ok=True)
    if clean:
        for name in os.listdir(out_dir):
            p = os.path.join(out_dir, name)
            if os.path.isfile(p):
                os.remove(p)
            elif os.path.isdir(p) and name in ('_cdn', 'css', 'js', 'images'):
                import shutil
                shutil.rmtree(p)

    pages_q, assets_q = [fetcher.base], []
    seen_pages, seen_assets = set(), set()
    lock = threading.Lock()
    done_assets, failed, skipped, stats = set(), [], [], {'pages': 0, 'assets': 0, 'bytes': 0}

    def save(rel, data):
        fp = os.path.join(out_dir, rel.replace('/', os.sep))
        os.makedirs(os.path.dirname(fp), exist_ok=True)
        with open(fp, 'wb') as f:
            f.write(data)
        stats['bytes'] += len(data)

    def rel_from(from_rel, target_rel):
        base = os.path.dirname(from_rel)
        return os.path.relpath(target_rel, base or '.').replace(os.sep, '/')

    def consider(ref, page_abs, from_rel):
        """返回替换后的引用（相对当前文件），不需要本地化则返回 None。"""
        if not ref or ref.startswith(('#', 'data:', 'javascript:', 'mailto:', 'tel:', 'blob:')):
            return None
        abs_url = urllib.parse.urljoin(page_abs, ref)
        u = urllib.parse.urlparse(abs_url)
        if u.scheme not in ('http', 'https'):
            return None
        ext = os.path.splitext(u.path)[1].lower()
        local, kind = fetcher.local_for(abs_url)
        if not local:
            return None
        clean_url = abs_url.split('#')[0]
        if kind == 'same':
            if ext in ('.html', '.htm') or ext == '':
                with lock:
                    if clean_url not in seen_pages and len(seen_pages) + len(pages_q) < max_pages:
                        seen_pages.add(clean_url); pages_q.append(clean_url)
                return rel_from(from_rel, local)
            if ext in ASSET_EXT:
                with lock:
                    if local not in seen_assets:
                        seen_assets.add(local); assets_q.append((clean_url, local, 'asset'))
                return rel_from(from_rel, local)
            return None
        # cdn：只本地化明确的静态资源，避免把外部页面/字体站首页抓下来
        if ext in ASSET_EXT:
            with lock:
                if local not in seen_assets:
                    seen_assets.add(local); assets_q.append((clean_url, local, 'cdn'))
            return rel_from(from_rel, local)
        return None

    def rewrite_css(css_text, css_abs, css_rel):
        out = css_text
        for m in list(CSS_URL_RE.finditer(css_text)):
            ref = m.group(2).strip()
            new = consider(ref, css_abs, css_rel)
            if new:
                out = out.replace(m.group(0), 'url("%s")' % new)
        for m in list(CSS_IMPORT_RE.finditer(out)):
            ref = m.group(3).strip()
            new = consider(ref, css_abs, css_rel)
            if new:
                out = out.replace(m.group(0), m.group(1) + m.group(2) + new + m.group(2))
        return out

    def rewrite_html(html_text, page_abs, page_rel):
        t = NB_SCRIPT_RE.sub('', html_text)

        def rep_attr(m):
            ref = m.group(3).strip()
            new = consider(ref, page_abs, page_rel)
            return m.group(1) + m.group(2) + (new if new else m.group(3)) + m.group(2)
        t = ATTR_RE.sub(rep_attr, t)

        def rep_srcset(m):
            parts = []
            for part in m.group(3).split(','):
                seg = part.strip().split(' ')
                if not seg or not seg[0]:
                    continue
                new = consider(seg[0], page_abs, page_rel)
                if new:
                    seg[0] = new
                parts.append(' '.join(seg))
            return m.group(1) + m.group(2) + ', '.join(parts) + m.group(2)
        return SRCSET_RE.sub(rep_srcset, t)

    seen_pages.add(fetcher.base)
    while pages_q:
        purl = pages_q.pop(0)
        rel, _ = fetcher.local_for(purl)
        try:
            data, ctype = fetcher.get(purl)
        except Exception as e:  # noqa
            failed.append({'url': purl, 'error': str(e)[:100]})
            continue
        text = data.decode('utf-8', 'replace')
        if 'html' in ctype.lower() or rel.endswith('.html') or rel.endswith('.htm') or '.' not in os.path.basename(rel):
            text = rewrite_html(text, purl, rel)
            rel = rel if rel.endswith('.html') else rel + '.html'
        save(rel, text.encode('utf-8'))
        stats['pages'] += 1

    def fetch_one(item):
        aurl, rel, kind = item
        try:
            data, _ = fetcher.get(aurl, retries=1)
        except Exception as e:  # noqa
            return (rel, None, str(e)[:100], kind)
        if rel.lower().endswith('.css'):
            try:
                text = rewrite_css(data.decode('utf-8', 'replace'), aurl, rel)
                data = text.encode('utf-8')
            except Exception as e:  # noqa
                return (rel, data, 'css rewrite: ' + str(e)[:60], kind)
        return (rel, data, None, kind)

    from concurrent.futures import ThreadPoolExecutor
    while assets_q:
        batch = []
        with lock:
            while assets_q:
                it = assets_q.pop(0)
                if it[1] not in done_assets:
                    done_assets.add(it[1]); batch.append(it)
        if not batch:
            break
        with ThreadPoolExecutor(max_workers=8) as ex:
            for rel, data, err, kind in ex.map(fetch_one, batch):
                if err and data is None:
                    # 外部 CDN 上本来就 404 的占位图不算失败（模板源码里常见）
                    if kind == 'cdn' and '404' in err:
                        skipped.append({'url': rel, 'error': err})
                    else:
                        failed.append({'url': rel, 'error': err or 'download failed'})
                    continue
                if err:
                    failed.append({'url': rel, 'error': err})
                save(rel, data)
                stats['assets'] += 1

    files = 0
    total = 0
    for root, _, fns in os.walk(out_dir):
        for fn in fns:
            files += 1
            total += os.path.getsize(os.path.join(root, fn))
    return {
        'out': os.path.abspath(out_dir),
        'pages': stats['pages'], 'assets': stats['assets'], 'files': files,
        'bytes': total, 'failed': failed[:20], 'failed_total': len(failed), 'skipped': skipped[:20], 'skipped_total': len(skipped),
    }


def main():
    ap = argparse.ArgumentParser(description='镜像模板库演示站到本地 source 目录')
    ap.add_argument('--url', required=True, help='模板演示站地址，如 https://模板库/demo/<slug>/')
    ap.add_argument('--out', required=True, help='输出目录，如 app/templates/<id>/source')
    ap.add_argument('--origin', default='', help='可选：模板库源站地址（如 https://1.2.3.4），用于域名被拦截时')
    ap.add_argument('--host', default='', help='可选：--origin 时发送的 Host 头，默认取 --url 的域名')
    ap.add_argument('--max-pages', type=int, default=120)
    ap.add_argument('--no-clean', action='store_true', help='不清空输出目录已有文件')
    a = ap.parse_args()
    f = Fetcher(a.url, origin=a.origin or None, host=a.host or None)
    res = process_template(f, a.out, max_pages=a.max_pages, clean=not a.no_clean)
    res['ok'] = res['pages'] > 0 and res['failed_total'] == 0
    print(json.dumps(res, ensure_ascii=False))
    return 0 if res['pages'] > 0 else 1


if __name__ == '__main__':
    sys.exit(main())
