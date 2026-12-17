#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""SEO / GEO 体检脚本（通用建站系统，标准来自旧后台 /api/seo/audit 的 25 项评分）。

用法（在服务器或本地均可，只需标准库）：
  python3 skill/scripts/seo_geo_audit.py \
      --site-root /var/www/nova.example.com \
      --instance /opt/generic-cms-nova \
      --base-url https://nova.example.com \
      --json

参数：
  --site-root  静态站输出目录（必填，构建后的 *.html / robots.txt / sitemap.xml / llms.txt）
  --instance   实例目录（可选，用来读 data/cms.db 的设置/文章 GEO 字段，以及 template.json）
  --base-url   前台地址（可选，给了才能测 HTTPS 跳转、首页可达耗时、三端速度；不传则这三项记 0 分并标注未测）
  --json       只输出 JSON（默认打印中文报告）
  --out        额外把 JSON 存到文件

评分模型（满分 100 + 100，与旧系统一致）：
  SEO（15 项）：标题 12 / 描述 10 / canonical 7 / H1 7 / 图片 alt 7 / JSON-LD 7 /
    OG 6 / 死链 4 / viewport 4 / sitemap 4 / lang 4 / SSR 正文 6 / HTTPS 4 / 可达耗时 5 / 三端速度 13
  GEO（10 项）：llms 覆盖文章 20 / 首页 FAQ 15 / 实体 schema 10 / JSON-LD 可解析 5 /
    H1 5 / 标题描述质量 10 / Markdown 镜像 10 / AI 爬虫 10 / 文章 GEO 属性 10 / 站长验证 5
"""
import argparse
import datetime
import json
import os
import re
import sqlite3
import sys
import time
import urllib.request
import urllib.parse
import urllib.error

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"
BOTS = [("Googlebot", True), ("Bingbot", True), ("OAI-SearchBot", True), ("GPTBot", False),
        ("PerplexityBot", True), ("ClaudeBot", True), ("Google-Extended", False)]


def clamp(v):
    return max(0, min(100, round(v)))


def strip_entities(s):
    return (s or "").replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">").strip()


def plain_text(h):
    t = re.sub(r"<script\b[\s\S]*?</script>", " ", h, flags=re.I)
    t = re.sub(r"<style\b[\s\S]*?</style>", " ", t, flags=re.I)
    t = re.sub(r"<svg\b[\s\S]*?</svg>", " ", t, flags=re.I)
    t = re.sub(r"<noscript\b[\s\S]*?</noscript>", " ", t, flags=re.I)
    t = re.sub(r"<!--[\s\S]*?-->", " ", t)
    t = re.sub(r"<[^>]+>", " ", t)
    t = re.sub(r"&[a-z#0-9]+;", " ", t, flags=re.I)
    return re.sub(r"\s+", " ", t).strip()


def _perf_score(est_ms, js_kb, blocking_js):
    if est_ms <= 1000:
        score = 100
    elif est_ms <= 2000:
        score = 100 - (est_ms - 1000) / 1000 * 15
    elif est_ms <= 3500:
        score = 85 - (est_ms - 2000) / 1500 * 25
    elif est_ms <= 5000:
        score = 60 - (est_ms - 3500) / 1500 * 25
    else:
        score = max(10, 35 - (est_ms - 5000) / 1000 * 6)
    if js_kb > 800:
        score -= 8
    if blocking_js > 6:
        score -= 5
    return max(5, min(100, round(score)))


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def http_get(url, timeout=15, follow=True):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "*/*"})
    opener = urllib.request.build_opener() if follow else urllib.request.build_opener(NoRedirect)
    t0 = time.time()
    try:
        with opener.open(req, timeout=timeout) as r:
            body = r.read()
            return {"ok": True, "status": r.status, "ms": int((time.time() - t0) * 1000),
                    "body": body, "headers": dict(r.headers)}
    except urllib.error.HTTPError as e:
        # 3xx/4xx/5xx 也带着响应头和 Location，供 HTTPS 跳转判断使用
        try:
            hdrs = dict(e.headers or {})
        except Exception:
            hdrs = {}
        return {"ok": False, "status": e.code, "ms": int((time.time() - t0) * 1000),
                "body": b"", "headers": hdrs, "error": str(e)[:120]}
    except Exception as e:  # noqa
        code = getattr(e, "code", 0) or 0
        return {"ok": False, "status": code, "ms": int((time.time() - t0) * 1000), "error": str(e)[:120]}


def robots_blocked(robots_txt):
    groups = []
    cur = None
    for raw in robots_txt.splitlines():
        line = re.sub(r"#.*$", "", raw).strip()
        if not line or ":" not in line:
            continue
        k, v = [x.strip() for x in line.split(":", 1)]
        k = k.lower()
        if k == "user-agent":
            if cur is None or cur["rules"]:
                cur = {"agents": [], "rules": []}
                groups.append(cur)
            cur["agents"].append(v.lower())
        elif cur is not None and k in ("allow", "disallow"):
            cur["rules"].append((k, v))

    def blocked(bot):
        specific = [g for g in groups if bot.lower() in g["agents"]]
        use = specific if specific else [g for g in groups if "*" in g["agents"]]
        res = False
        for g in use:
            for typ, path in g["rules"]:
                if path in ("/", "/*"):
                    res = (typ == "disallow")
        return res
    return blocked


def load_db(instance):
    dbp = os.path.join(instance, "data", "cms.db") if instance else ""
    if not dbp or not os.path.isfile(dbp):
        return None
    try:
        con = sqlite3.connect("file:%s?mode=ro" % dbp, uri=True)
        con.row_factory = sqlite3.Row
        return con
    except Exception:
        return None


def audit(site_root, instance="", base_url=""):
    issues = []
    site_root = os.path.abspath(site_root)
    db = load_db(instance) if instance else None
    settings = {}
    if db is not None:
        try:
            settings = {r["key"]: r["value"] for r in db.execute("SELECT key,value FROM settings")}
        except Exception:
            settings = {}

    all_files = []
    for root, dirs, fns in os.walk(site_root):
        dirs[:] = [d for d in dirs if d not in ("cms-uploads", "node_modules", "_cdn", "css", "js", "images", "assets")]
        for fn in fns:
            if fn.lower().endswith(".html"):
                all_files.append(os.path.join(root, fn))
    all_files.sort()
    rel_of = lambda p: os.path.relpath(p, site_root).replace(os.sep, "/")
    article_files = [p for p in all_files if os.path.basename(p).startswith("post_")]
    page_files = [p for p in all_files if not os.path.basename(p).startswith("post_")]
    if not page_files:
        raise SystemExit("site-root 下没有找到 html 页面：%s" % site_root)

    img_no_alt = img_total = ok_pages = 0
    canonical_missing = ld_bad = h1_missing = h1_issues = og_missing = 0
    viewport_missing = lang_missing = ssr_short = 0
    ssr_min_len = 999999
    schema_types = {k: 0 for k in ("Organization", "WebSite", "FAQPage", "Article", "Service", "Brand", "ContactPoint")}
    title_map, desc_map = {}, {}

    def check_ld(h, rel):
        bad = 0
        for m in re.finditer(r'<script[^>]*application/ld\+json[^>]*>([\s\S]*?)</script>', h, re.I):
            try:
                json.loads(m.group(1).strip())
            except Exception:
                bad += 1
                issues.append({"file": rel, "type": "jsonld", "detail": "JSON-LD 解析失败"})
        for t in schema_types:
            if re.search(r'"@type"\s*:\s*"%s"' % t, h):
                schema_types[t] += 1
        return bad

    for fp in page_files:
        rel = rel_of(fp)
        try:
            h = open(fp, encoding="utf-8", errors="replace").read()
        except Exception:
            continue
        tm = re.search(r"<title>([\s\S]*?)</title>", h, re.I)
        title = strip_entities(tm.group(1)) if tm else ""
        dm = re.search(r'<meta[^>]*name=["\']description["\'][^>]*>', h, re.I)
        dcm = re.search(r'content=["\']([^"\']*)["\']', dm.group(0), re.I) if dm else None
        desc = dcm.group(1) if dcm else ""
        if title:
            title_map.setdefault(title, []).append(rel)
        if desc:
            desc_map.setdefault(desc, []).append(rel)
        if not title or len(title) < 10 or len(title) > 60:
            issues.append({"file": rel, "type": "title", "detail": (str(len(title)) + " 字符") if title else "缺失"})
        if not desc or len(desc) < 30 or len(desc) > 160:
            issues.append({"file": rel, "type": "description", "detail": (str(len(desc)) + " 字符") if desc else "缺失"})
        if not re.search(r'<link[^>]*rel=["\']canonical["\']', h, re.I):
            canonical_missing += 1
            issues.append({"file": rel, "type": "canonical", "detail": "缺少 canonical"})
        ld_bad += check_ld(h, rel)
        h1s = re.findall(r"<h1\b", h, re.I)
        if not h1s:
            h1_missing += 1
            issues.append({"file": rel, "type": "h1", "detail": "缺少 H1"})
        elif len(h1s) > 1:
            h1_issues += 1
            issues.append({"file": rel, "type": "h1", "detail": "存在 %d 个 H1（建议仅 1 个）" % len(h1s)})
        og_ok = all(re.search(r'(?:property|name)=["\']%s["\']' % k, h, re.I) for k in
                    ("og:title", "og:description", "og:image", "og:url"))
        if not og_ok:
            og_missing += 1
            issues.append({"file": rel, "type": "og", "detail": "Open Graph / 分享卡标签不完整"})
        if not re.search(r'<meta[^>]*name=["\']viewport["\']', h, re.I):
            viewport_missing += 1
            issues.append({"file": rel, "type": "viewport", "detail": "缺少移动端 viewport"})
        if not re.search(r'<html\b[^>]*\blang=["\'][^"\']+["\']', h, re.I):
            lang_missing += 1
            issues.append({"file": rel, "type": "lang", "detail": "缺少页面语言声明 <html lang>"})
        ssr_len = len(plain_text(h))
        ssr_min_len = min(ssr_min_len, ssr_len)
        if ssr_len < 300:
            ssr_short += 1
            issues.append({"file": rel, "type": "ssr", "detail": "不运行 JS 时 HTML 可读正文仅 %d 字（建议 ≥300）" % ssr_len})
        imgs = re.findall(r"<img\b[^>]*>", h, re.I)
        img_total += len(imgs)
        for im in imgs:
            if not re.search(r'\balt=["\']', im, re.I):
                img_no_alt += 1
        if title and desc and 10 <= len(title) <= 60 and 30 <= len(desc) <= 160:
            ok_pages += 1

    # 文章页
    article_schema_missing = 0
    for fp in article_files:
        rel = rel_of(fp)
        h = open(fp, encoding="utf-8", errors="replace").read()
        before = ld_bad
        ld_bad += check_ld(h, rel)
        if ld_bad == before and not re.search(r'"@type"\s*:\s*"(Article|BlogPosting|NewsArticle)"', h):
            article_schema_missing += 1
            issues.append({"file": rel, "type": "schema", "detail": "缺少 Article 结构化数据"})

    for k, v in title_map.items():
        if len(v) > 1:
            issues.append({"file": v[0], "type": "dup-title", "detail": "重复标题：" + "、".join(v)})
    for k, v in desc_map.items():
        if len(v) > 1:
            issues.append({"file": v[0], "type": "dup-desc", "detail": "重复描述：" + "、".join(v)})

    # 死链
    broken_count = 0
    broken_list = []
    seen_links = set()
    for fp in page_files + article_files:
        h = open(fp, encoding="utf-8", errors="replace").read()
        h = re.sub(r"<base\b[^>]*>", "", h, flags=re.I)
        d = os.path.dirname(fp)
        for m in re.finditer(r'\bhref=["\']([^"\']+)["\']', h, re.I):
            u = m.group(1).strip()
            if not u or u.startswith("#") or re.match(r"^(https?:|mailto:|tel:|javascript:|data:|//)", u, re.I):
                continue
            u = u.split("#")[0].split("?")[0]
            if not u:
                continue
            # 文件系统里是空格等原字符，href 里是 %20 这类编码，比较前先解码
            up = urllib.parse.unquote(u)
            if up.startswith("/"):
                target = os.path.join(site_root, up.lstrip("/"))
            else:
                target = os.path.normpath(os.path.join(d, up))
            if not os.path.abspath(target).startswith(site_root + os.sep):
                continue
            if up.endswith("/"):
                target = os.path.join(target, "index.html")
            if not os.path.exists(target):
                key = u + "|" + rel_of(fp)
                if key not in seen_links:
                    seen_links.add(key)
                    broken_count += 1
                    if len(broken_list) < 20:
                        broken_list.append({"file": rel_of(fp), "href": u})
    if broken_count:
        issues.append({"file": (broken_list[0]["file"] if broken_list else ""), "type": "broken-link",
                       "detail": "%d 个站内死链，例如：%s" % (broken_count, "、".join(b["href"] for b in broken_list[:3]))})

    page_count = len(page_files)
    # sitemap / llms
    sitemap_urls = 0
    try:
        sitemap_urls = len(re.findall(r"<loc>", open(os.path.join(site_root, "sitemap.xml"), encoding="utf-8", errors="replace").read()))
    except Exception:
        pass
    llms_missing = []
    try:
        lls = open(os.path.join(site_root, "llms.txt"), encoding="utf-8", errors="replace").read()
        for fp in article_files:
            if os.path.basename(fp) not in lls:
                llms_missing.append(os.path.basename(fp))
        pub_total = len(article_files)
    except Exception:
        lls = ""
        pub_total = len(article_files)
        llms_missing = [os.path.basename(f) for f in article_files]

    # FAQ 数量（首页 details 数量 或 FAQPage Question 数）
    faq_count = 0
    try:
        ih = open(os.path.join(site_root, "index.html"), encoding="utf-8", errors="replace").read()
        faq_count = max(len(re.findall(r'<details\b[^>]*class=["\'][^"\']*faq', ih, re.I)),
                        len(re.findall(r'"@type"\s*:\s*"Question"', ih)))
    except Exception:
        ih = ""

    # Markdown 镜像
    md_total = 0
    md_missing = 0
    for fp in page_files + article_files:
        md_total += 1
        if not os.path.isfile(re.sub(r"\.html$", ".md", fp, flags=re.I)):
            md_missing += 1

    # 文章 GEO 属性
    art_total = art_geo = keyword_missing = 0
    if db is not None:
        try:
            row = db.execute("SELECT COUNT(*) t, SUM(CASE WHEN COALESCE(geo_description,'')<>'' THEN 1 ELSE 0 END) f "
                             "FROM articles WHERE status IN ('published','ai_only')").fetchone()
            art_total, art_geo = row["t"] or 0, row["f"] or 0
            keyword_missing = db.execute("SELECT COUNT(*) n FROM articles WHERE status IN ('published','ai_only') "
                                         "AND COALESCE(keywords,'')=''").fetchone()["n"] or 0
        except Exception:
            pass
    else:
        art_total = len(article_files)
        for fp in article_files:
            h = open(fp, encoding="utf-8", errors="replace").read()
            dm = re.search(r'<meta[^>]*name=["\']description["\'][^>]*content=["\']([^"\']+)["\']', h, re.I)
            if dm and len(dm.group(1)) >= 30:
                art_geo += 1

    # 站长验证
    verify_names = []
    vmap = [("google_verify", "Google"), ("bing_verify", "Bing"), ("baidu_verify", "百度"),
            ("sogou_verify", "搜狗"), ("bytedance_verify", "头条")]
    for k, label in vmap:
        if str(settings.get(k) or "").strip():
            verify_names.append(label)
    if not verify_names and ih:
        meta_map = [("google-site-verification", "Google"), ("msvalidate.01", "Bing"),
                    ("baidu-site-verification", "百度"), ("sogou_site_verification", "搜狗"),
                    ("bytedance-verification-code", "头条")]
        for name, label in meta_map:
            if re.search(r'<meta[^>]*name=["\']%s["\']' % re.escape(name), ih, re.I):
                verify_names.append(label)
    verify_count = len(verify_names)

    # staging / robots / 爬虫
    staging_raw = settings.get("staging_mode")
    staging = str(staging_raw if staging_raw is not None else "1").strip() == "1"
    robots_txt = ""
    try:
        robots_txt = open(os.path.join(site_root, "robots.txt"), encoding="utf-8", errors="replace").read()
    except Exception:
        pass
    blocked_fn = robots_blocked(robots_txt)
    bots_info = [{"bot": b, "critical": c, "blocked": blocked_fn(b)} for b, c in BOTS]
    blocked_critical = [b["bot"] for b in bots_info if b["critical"] and b["blocked"]]
    blocked_training = [b["bot"] for b in bots_info if not b["critical"] and b["blocked"]]
    bots_all_ok = not blocked_critical
    if not bots_all_ok and not staging:
        issues.append({"file": "robots.txt", "type": "bots", "detail": "robots.txt 屏蔽了搜索/AI 爬虫：" + "、".join(blocked_critical)})

    # 线上检测（可选）
    online = {"tested": False}
    reach = {"ok": False, "status": 0, "ms": 0}
    https_ok = False
    speed_score = 0
    speed_detail = "未在线检测（加 --base-url）"
    https_detail = "未在线检测（加 --base-url）"
    reach_detail = "未在线检测（加 --base-url）"
    if base_url:
        bu = base_url.rstrip("/")
        online["tested"] = True
        r = http_get(bu + "/")
        reach = {"ok": r["ok"] and 200 <= r.get("status", 0) < 400, "status": r.get("status", 0), "ms": r.get("ms", 0)}
        if reach["ok"] and reach["ms"]:
            # 首页 TTFB 近似 = 首页请求耗时，再测首屏资源大小估算三端
            html = r["body"].decode("utf-8", "replace")
            reqs = []
            for m in re.finditer(r'<link\b[^>]*>', html, re.I):
                tag = m.group(0)
                if re.search(r'rel=["\']?stylesheet', tag, re.I):
                    hm = re.search(r'href=["\']([^"\']+)', tag, re.I)
                    if hm:
                        reqs.append((hm.group(1), "css"))
            blocking_js = 0
            for m in re.finditer(r"<script\b[^>]*>", html, re.I):
                tag = m.group(0)
                sm = re.search(r'\bsrc=["\']([^"\']+)', tag, re.I)
                if sm:
                    if not re.search(r"\b(defer|async)\b", tag, re.I):
                        blocking_js += 1
                    reqs.append((sm.group(1), "js"))
            for m in re.finditer(r"<img\b[^>]*>", html, re.I):
                tag = m.group(0)
                if re.search(r'loading=["\']?lazy', tag, re.I):
                    continue
                sm = re.search(r'\bsrc=["\']([^"\']+)', tag, re.I)
                if sm:
                    reqs.append((sm.group(1), "img"))
            tot_kb = len(r["body"]) / 1024.0
            js_kb = css_kb = img_kb = 0.0
            seen = set()
            same_host = urllib.parse.urlparse(bu).netloc
            for ref, typ in reqs[:80]:
                u = urllib.parse.urljoin(bu + "/", ref)
                pu = urllib.parse.urlparse(u)
                if pu.netloc != same_host or u in seen:
                    continue
                seen.add(u)
                rr = http_get(u, timeout=10)
                if not rr["ok"]:
                    continue
                kb = len(rr["body"]) / 1024.0
                if typ == "css":
                    css_kb += kb
                elif typ == "js":
                    js_kb += kb
                else:
                    img_kb += kb
            tot_kb += css_kb + js_kb + img_kb
            reqn = 1 + len(seen)

            def item(ttfb, mbps, rtt):
                transfer = tot_kb * 1024 * 8 / (mbps * 1e6) * 1000
                overhead = reqn * (rtt * 0.12) + blocking_js * 40
                est = int(ttfb + rtt + transfer + overhead)
                return {"score": _perf_score(est, js_kb, blocking_js), "estMs": est, "ttfbMs": int(ttfb)}
            items = [item(reach["ms"], 30, 20), item(reach["ms"], 15, 40), item(reach["ms"], 8, 80)]
            speed_score = round(sum(i["score"] for i in items) / 3 / 100 * 13)
            speed_detail = "桌面 %d / 平板 %d / 手机 %d · 资源 %dKB · 请求 %d · JS %dKB（本地近似估算，非真实节点）" % (
                items[0]["score"], items[1]["score"], items[2]["score"], round(tot_kb), reqn, round(js_kb))
        else:
            issues.append({"file": "index.html", "type": "reach", "detail": "首页访问异常" + (
                "（HTTP %s）" % reach["status"] if reach["status"] else "")})
        # http -> https
        pH = urllib.parse.urlparse(bu)
        http_url = "http://" + pH.netloc + "/"
        hr = http_get(http_url, timeout=10, follow=False)
        hs = hr.get("status", 0)
        loc = (hr.get("headers") or {}).get("Location") or (hr.get("headers") or {}).get("location") or ""
        https_ok = reach["ok"] and (hs == 0 or (300 <= hs < 400 and loc.lower().startswith("https://")))
        if https_ok:
            https_detail = "HTTPS 正常" + (" · HTTP 301 跳转" if 300 <= hs < 400 else "")
        else:
            https_detail = "未强制 HTTPS（http 返回 %s）" % hs if hs else "未强制 HTTPS"
            issues.append({"file": "index.html", "type": "https", "detail": https_detail if hs else "未强制 HTTPS"})

    # ===== 评分 =====
    schema_core_ok = 1 if (schema_types["Organization"] > 0 and schema_types["WebSite"] > 0) else 0
    schema_all_ok = 1 if (schema_core_ok and schema_types["FAQPage"] > 0 and article_schema_missing == 0) else (0.6 if schema_core_ok else 0)
    reach_score = 0 if not reach["ok"] else (5 if reach["ms"] <= 800 else 4 if reach["ms"] <= 1500 else 3 if reach["ms"] <= 3000 else 1)
    if reach["ok"]:
        reach_detail = "HTTP %s · %dms" % (reach["status"], reach["ms"])
    elif base_url:
        reach_detail = "首页不可达"
    if not https_ok and not base_url:
        https_detail = "未在线检测（加 --base-url）"

    seo_parts = [
        {"label": "标题规范（10-60 字符）", "max": 12, "score": clamp(12 * (page_count - len([i for i in issues if i["type"] == "title"])) / page_count),
         "detail": "%d/%d 页合规" % (page_count - len([i for i in issues if i["type"] == "title"]), page_count)},
        {"label": "描述规范（30-160 字符）", "max": 10, "score": clamp(10 * (page_count - len([i for i in issues if i["type"] == "description"])) / page_count),
         "detail": "%d/%d 页合规" % (page_count - len([i for i in issues if i["type"] == "description"]), page_count)},
        {"label": "canonical 规范链接", "max": 7, "score": clamp(7 * (page_count - canonical_missing) / page_count),
         "detail": ("%d 页缺失" % canonical_missing) if canonical_missing else "全部齐全"},
        {"label": "唯一且完整的 H1", "max": 7, "score": clamp(7 * (page_count - h1_missing - h1_issues) / page_count),
         "detail": ("%d 页异常" % (h1_missing + h1_issues)) if (h1_missing + h1_issues) else "全部齐全"},
        {"label": "图片 alt 属性", "max": 7, "score": clamp(7 * ((img_total - img_no_alt) / img_total if img_total else 1)),
         "detail": ("%d/%d 张有 alt" % (img_total - img_no_alt, img_total)) if img_total else "无图片"},
        {"label": "JSON-LD 结构化数据", "max": 7, "score": 0 if ld_bad else 7, "detail": ("%d 处异常" % ld_bad) if ld_bad else "解析正常"},
        {"label": "Open Graph / 分享卡", "max": 6, "score": clamp(6 * (page_count - og_missing) / page_count),
         "detail": ("%d 页不完整" % og_missing) if og_missing else "全部齐全"},
        {"label": "站内链接无死链", "max": 4, "score": (clamp(4 * max(0, 1 - broken_count / 10)) if broken_count else 4),
         "detail": ("%d 个死链" % broken_count) if broken_count else "全部可访问"},
        {"label": "移动端 viewport 适配", "max": 4, "score": clamp(4 * (page_count - viewport_missing) / page_count),
         "detail": ("%d 页缺失" % viewport_missing) if viewport_missing else "全部齐全"},
        {"label": "sitemap 收录完整", "max": 4, "score": (4 if sitemap_urls >= page_count else clamp(4 * sitemap_urls / page_count)),
         "detail": "%d 个 URL（页面 %d）" % (sitemap_urls, page_count)},
        {"label": "页面语言声明（html lang）", "max": 4, "score": clamp(4 * (page_count - lang_missing) / page_count),
         "detail": ("%d 页缺失" % lang_missing) if lang_missing else "全部已声明"},
        {"label": "不靠 JS 也能读到正文（SSR）", "max": 6, "score": clamp(6 * (page_count - ssr_short) / page_count),
         "detail": ("%d 页正文过少" % ssr_short) if ssr_short else ("原始 HTML 正文最少 %d 字" % ssr_min_len)},
        {"label": "全站 HTTPS（http→https 跳转）", "max": 4, "score": 4 if https_ok else 0, "detail": https_detail},
        {"label": "首页可访问与响应耗时", "max": 5, "score": reach_score, "detail": reach_detail},
        {"label": "三端打开速度（桌面/平板/手机）", "max": 13, "score": speed_score, "detail": speed_detail},
    ]
    geo_parts = [
        {"label": "llms.txt 覆盖全部文章", "max": 20,
         "score": clamp(20 * ((pub_total - len(llms_missing)) / pub_total if pub_total else 1)),
         "detail": ("缺 %d 篇" % len(llms_missing)) if llms_missing else ("全部收录" if pub_total else "暂无文章")},
        {"label": "首页 FAQ 结构化数据", "max": 15,
         "score": 15 if faq_count >= 5 else 12 if faq_count >= 3 else 6 if faq_count > 0 else 0,
         "detail": "%d 条问答" % faq_count},
        {"label": "实体结构化数据", "max": 10, "score": clamp(10 * schema_all_ok),
         "detail": "Organization/WebSite/FAQPage/Article " + ("齐全" if schema_all_ok == 1 else ("部分缺失" if schema_core_ok else "缺失"))},
        {"label": "JSON-LD 可解析", "max": 5, "score": 0 if ld_bad else 5, "detail": ("%d 处异常" % ld_bad) if ld_bad else "正常"},
        {"label": "每页 H1 语义标题", "max": 5, "score": clamp(5 * (page_count - h1_missing - h1_issues) / page_count),
         "detail": ("%d 页异常" % (h1_missing + h1_issues)) if (h1_missing + h1_issues) else "全部齐全"},
        {"label": "标题与描述（AI 摘要质量）", "max": 10,
         "score": clamp(10 * (page_count - max(len([i for i in issues if i["type"] == "title"]), len([i for i in issues if i["type"] == "description"]))) / page_count),
         "detail": "%d/%d 页合规" % (page_count - max(len([i for i in issues if i["type"] == "title"]), len([i for i in issues if i["type"] == "description"])), page_count)},
        {"label": "Markdown 镜像（.md）", "max": 10,
         "score": clamp(10 * (md_total - md_missing) / md_total) if md_total else 10,
         "detail": ("%d/%d 页齐全" % (md_total - md_missing, md_total)) if md_total else "无页面"},
        {"label": "AI 爬虫可访问（robots 7 个 UA）", "max": 10,
         "score": 10 if (staging or bots_all_ok) else clamp(10 * (1 - len(blocked_critical) / 5)),
         "detail": ("测试阶段：robots.txt 全站 Disallow（正式上线关闭测试后自动恢复放行）" if staging
                    else ("7 个 UA 全部放行" + ("（训练类 %s 已屏蔽，不扣分）" % "/".join(blocked_training) if blocked_training else "")
                          if bots_all_ok else "被屏蔽：" + "、".join(blocked_critical)))},
        {"label": "文章 GEO 属性完整", "max": 10,
         "score": clamp((10 - (3 if keyword_missing else 0)) * art_geo / art_total) if art_total else 10,
         "detail": ("%d/%d 篇有 GEO 描述" % (art_geo, art_total) + ("，%d 篇缺关键词" % keyword_missing if keyword_missing else "")) if art_total else "暂无文章"},
        {"label": "站长平台验证", "max": 5, "score": min(5, verify_count * 2),
         "detail": ("测试阶段暂不验证，正式域名上线后再配置" if staging
                    else ("已配置：" + "/".join(verify_names) if verify_count else "未配置（Google/Bing 建议验证）"))},
    ]

    def sec(parts):
        return {"score": clamp(sum(p["score"] for p in parts)), "parts": parts}
    return {
        "site_root": site_root, "base_url": base_url, "generated_at": datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "pages": len(page_files), "articles": len(article_files), "staging": staging,
        "online_tested": online["tested"],
        "seo": sec(seo_parts), "geo": sec(geo_parts),
        "scores": {"seo": clamp(sum(p["score"] for p in seo_parts)), "geo": clamp(sum(p["score"] for p in geo_parts))},
        "issues": issues,
        "raw": {
            "title_issues": len([i for i in issues if i["type"] == "title"]),
            "desc_issues": len([i for i in issues if i["type"] == "description"]),
            "canonical_missing": canonical_missing, "h1_missing": h1_missing, "h1_issues": h1_issues,
            "img_total": img_total, "img_no_alt": img_no_alt, "ld_bad": ld_bad, "og_missing": og_missing,
            "viewport_missing": viewport_missing, "lang_missing": lang_missing, "ssr_short": ssr_short, "ssr_min_len": ssr_min_len,
            "broken_links": broken_count, "sitemap_urls": sitemap_urls, "llms_missing": llms_missing,
            "faq_count": faq_count, "md_missing": md_missing, "md_total": md_total,
            "art_total": art_total, "art_geo": art_geo, "keyword_missing": keyword_missing,
            "verify_names": verify_names, "schema_types": schema_types,
            "bots": bots_info, "blocked_critical": blocked_critical, "blocked_training": blocked_training,
            "reach": reach, "https_ok": https_ok,
        },
    }


def print_report(res):
    print("=" * 64)
    print("SEO / GEO 体检报告  %s" % res["generated_at"])
    print("站点目录：%s" % res["site_root"])
    print("页面 %d 个（不含文章）· 文章 %d 篇 · 测试屏蔽 staging=%s · 线上实测=%s" % (
        res["pages"], res["articles"], "开" if res["staging"] else "关", "是" if res["online_tested"] else "否"))
    for key, title in (("seo", "SEO 体检"), ("geo", "GEO 体检")):
        s = res[key]
        print("\n--- %s：%d / 100 ---" % (title, s["score"]))
        for p in s["parts"]:
            pct = p["score"] / p["max"] if p["max"] else 0
            mark = "OK " if pct >= 0.99 else ("!! " if pct < 0.6 else "~  ")
            print("  %s %-28s %3d/%-3d  %s" % (mark, p["label"], p["score"], p["max"], p["detail"]))
    print("\n共 %d 条问题/待优化项：" % len(res["issues"]))
    for i in res["issues"][:40]:
        print("  - [%s] %s: %s" % (i["type"], i["file"] or "全站", i["detail"]))
    if len(res["issues"]) > 40:
        print("  ... 其余 %d 条见 --json 输出" % (len(res["issues"]) - 40))
    print("=" * 64)


def main():
    ap = argparse.ArgumentParser(description="SEO/GEO 体检（25 项评分）")
    ap.add_argument("--site-root", required=True)
    ap.add_argument("--instance", default="")
    ap.add_argument("--base-url", default="")
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--out", default="")
    a = ap.parse_args()
    res = audit(a.site_root, a.instance, a.base_url)
    if a.out:
        json.dump(res, open(a.out, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    if a.json:
        print(json.dumps(res, ensure_ascii=False, indent=1))
    else:
        print_report(res)
    return 0


if __name__ == "__main__":
    sys.exit(main())
