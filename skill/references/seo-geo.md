# 阶段参考：集成完成后的 SEO / GEO 配置与体检

> 适用时机：前后台已经接通、站点能打开、九项验收通过之后，上线前后做。**本阶段只改“数据/配置”**（后台 SEO 与 GEO、官网外观、文章、FAQ、常见问题、全站脚本注入），不改模板 HTML、不改 `template.json` 槽位；要动结构 → 回到模板回归阶段。

## 0. 先向用户要 4 个信息（缺了只能写通用值）

1. 主营业务 / 核心产品词（3–8 个）；
2. 目标市场与语言（如 欧美 B2B、英语）；
3. 优先推的 2–3 个落地页（首页 / 某个服务页 / 联系页）；
4. 不能出现的词或必须体现的资质、地区、承诺。

## 1. 全站基础（后台「官网外观」）

- `site_name`、`site_description`、`site_phone`、`contact_email`、`site_address`、社媒链接、logo → 进入 Organization 结构化数据与 `llms.txt`
- 全站默认 `seo_title` / `seo_description` / `seo_keywords`（没有单页设置时兜底）
- 联系方式确保没有模板示例邮箱/电话残留

## 2. 逐页 SEO（后台「SEO 与 GEO」，数据表 `page_seo`）

页面清单来自 `templates/<id>/template.json` 的 `pages`。每页填：

| 字段 | 写法 | 注意 |
|---|---|---|
| `title` | 主关键词靠前 + 卖点 + 品牌名收尾，约 30–60 字符 | 每页不同，不堆词 |
| `description` | 一句话说清为谁解决什么 + 行动引导，约 80–160 字符 | 像给人看的广告语，不是关键词列表 |
| `og_image` | 分享封面图 URL | 留空用默认 |
| `noindex` | 只有不想被收录的页（隐私政策、谢谢页、测试页）才勾 | 重点页千万别勾 |

验收：`curl -s https://<域名>/<page> | grep -i '<title>\|description\|noindex\|canonical'`，canonical 必须是正式域名，不能是预览域名或 `http://`。

## 3. 内容层 GEO（让搜索引擎和 AI 都读懂、愿意引用）

- **FAQ 8–12 条**：真实客户问题（价格、交期、地区、认证、售后、定制），后台「常见问题」维护 → 首页 FAQ 区块 + FAQPage 结构化数据 + 同步客服知识库
- **文章**：每篇一个明确主题；`slug` 发布后不改；正文用 `h2/h3` 分段；图片带 `alt`；关键结论前置；文内自然回答相关问题
- **事实密度**：把“谁、做什么、在哪里、交付什么、凭什么”写清楚，AI 摘要才有信息可引
- **llms.txt**：构建自动生成，检查包含站点名、描述、页面、文章、FAQ
- **允许 AI 抓取**：`robots.txt` 不要误封主流 AI 爬虫；`staging_mode` 必须是 0

## 4. 上线开关与发布（最容易漏）

1. 确认 `staging_mode=0`（关闭测试屏蔽）
2. 点一次「一键发布」
3. 检查：`/robots.txt` 不再 Disallow；源码没有 `noindex,nofollow`；`/sitemap.xml` 里有首页、各页面、已发布文章，且没有勾了 noindex 的页面；`/llms.txt` 可访问
4. 需要提交的：Google Search Console / Bing 站长验证 + 提交 sitemap；IndexNow / 百度推送密钥填一次，之后发布自动推

## 5. 常用验证命令（在服务器或本地均可）

```bash
D=https://<域名>
curl -s $D/robots.txt | head -20
curl -s $D/sitemap.xml | grep -c '<loc>'
curl -s $D/llms.txt | head -30
curl -s $D/ | grep -oiE '<title>[^<]*|name="description" content="[^"]*|noindex|canonical" href="[^"]*"' | head
# 检查 JSON-LD 能否被解析
curl -s $D/ | python3 -c "import sys,re,json; [json.loads(x) for x in re.findall(r'<script type=\"application/ld\+json\">(.*?)</script>', sys.stdin.read(), re.S)]; print('json-ld ok')"
```

## 6. 上线后（持续项，不是一次性的）

- 看后台「访问统计」的来源渠道（自然搜索 / AI / 社媒 / 直接），每月复盘热门页
- 保持更新：每月 2–4 篇有价值文章 + FAQ 随客户问题增补
- 新页面发布后确认自动进 sitemap、canonical 正确
- 改标题/描述时只改数据，不要改模板 HTML；改版式属于模板回归

## 7. 不要做

- 关键词堆砌、批量生成垃圾页、每页标题复制粘贴
- 在 HTML 里硬写 meta/JSON-LD（构建时会被覆盖，且后台改不到）
- 上线了还留着 `staging_mode=1` 或页面 noindex
- 本阶段顺手改模板结构（改了就回到模板回归流程：更新说明书 → 校验 → 预检）

## 8. 检验标准（25 项评分，沿用旧后台 SEO 体检口径）

体检脚本：`skill/scripts/seo_geo_audit.py`（只用 Python 标准库，静态目录离线可跑；带 `--base-url` 才实测 HTTPS/耗时/速度）。

```bash
# 离线体检（推荐每次发布后 / 优化前后各跑一次）
python3 skill/scripts/seo_geo_audit.py --site-root /var/www/<域名> --instance /opt/generic-cms-<id>
# 带线上实测（HTTPS 跳转、首页耗时、三端速度）
python3 skill/scripts/seo_geo_audit.py --site-root /var/www/<域名> --instance /opt/generic-cms-<id> --base-url https://<域名>
# 机器可读（给 AI 做优化清单）
python3 skill/scripts/seo_geo_audit.py ... --json --out /tmp/seo-geo-audit.json
```
不传 `--base-url` 时，SEO 第 13–15 项（HTTPS/耗时/速度，共 22 分）会标「未在线检测」记 0 分；离线最高 78 分属正常。

### SEO（15 项，满分 100）

| # | 检查项 | 分值 | 判定标准 | 不达标怎么优化 |
|---|---|---|---|---|
| 1 | 标题规范 | 12 | 每个页面 `<title>` 10–60 字符 | 后台「SEO 与 GEO」逐页改 title（模板页改 template.json 的 title） |
| 2 | 描述规范 | 10 | `meta description` 30–160 字符，且各页不重复 | 后台逐页写 description |
| 3 | canonical | 7 | 每页有 `<link rel="canonical">` 且指向正式域名 | 检查 build.py 注入 / `site_url` 设置 |
| 4 | 唯一且完整 H1 | 7 | 每页恰好 1 个 H1 | 模板阶段修（多个 H1 的区块降级为 h2；缺 H1 补上） |
| 5 | 图片 alt | 7 | 全站 `<img>` 带 `alt` 的比例 | 文章图片补 alt；模板装饰图加空 alt="" |
| 6 | JSON-LD 可解析 | 7 | 所有 `application/ld+json` 能被 JSON.parse | 修数据里的引号/转义或构建器输出 |
| 7 | Open Graph | 6 | 每页有 og:title / og:description / og:image / og:url | 后台填分享封面、描述；模板页在 template.json 补 description |
| 8 | 站内无死链 | 4 | 站内 href 指向的本地文件都存在（死链越多扣越多，10 个归零） | 删/修模板里残留链接、示例页 |
| 9 | viewport | 4 | 每页有 `<meta name="viewport">` | 模板阶段统一补 head |
| 10 | sitemap 收录 | 4 | `sitemap.xml` URL 数 ≥ 页面数 | 发布一次；检查 noindex 误勾 |
| 11 | html lang | 4 | 每个页面 `<html lang="...">` 有值 | 模板阶段补 |
| 12 | SSR 正文 | 6 | 不跑 JS 时纯文本正文 ≥300 字/页 | 别把正文只放 JS 渲染；模板改静态输出 |
| 13 | 全站 HTTPS | 4 | http 访问 301/308 跳 https | 反代/Caddy/Cloudflare 配强制跳转 |
| 14 | 首页可达与耗时 | 5 | 首页 2xx/3xx，TTFB ≤800ms 满分，≤1500ms 4 分，≤3000ms 3 分 | 查反代缓存、源站性能；需 `--base-url` |
| 15 | 三端速度 | 13 | 用首页 HTML+首屏 CSS/JS/图大小估算桌面(30Mbps/RTT20)/平板(15/40)/手机(8/80) 得分取均值 | 压图（optimizer/WebP）、减 JS、给 script 加 defer |

### GEO（10 项，满分 100）

| # | 检查项 | 分值 | 判定标准 | 不达标怎么优化 |
|---|---|---|---|---|
| 1 | llms.txt 覆盖全部文章 | 20 | `llms.txt` 里出现每篇已发布文章 `post_<slug>.html` | 发布一次；检查 llms.txt 生成逻辑 |
| 2 | 首页 FAQ 结构化数据 | 15 | 首页 FAQ：≥5 条满分，3–4 条 12 分，1–2 条 6 分 | 后台「常见问题」补到 5–12 条并发布 |
| 3 | 实体结构化数据 | 10 | Organization + WebSite 齐全 6 分；再含 FAQPage 且文章都有 Article 得满分 | 填好「官网外观」站名/联系方式；发文章；检查 Article 输出 |
| 4 | JSON-LD 可解析 | 5 | 所有 JSON-LD 能解析 | 同上第 6 项 |
| 5 | 每页 H1 | 5 | 每页 1 个 H1 | 同 SEO 第 4 项 |
| 6 | 标题与描述（AI 摘要质量） | 10 | 标题与描述都合规的页面比例 | 同 SEO 第 1、2 项 |
| 7 | Markdown 镜像（.md） | 10 | 每个页面/文章同路径有对应 `.md` 文件（供 AI 直接读） | 当前通用构建器未生成 .md：需在 build.py 加 md 输出，或先接受扣分 |
| 8 | AI 爬虫可访问 | 10 | robots.txt 对 Googlebot / Bingbot / OAI-SearchBot / PerplexityBot / ClaudeBot 放行（GPTBot、Google-Extended 属训练类，屏蔽不扣分）；staging 开启时按 10 分计 | 去掉 robots 里的 `Disallow: /`；上线关 staging |
| 9 | 文章 GEO 属性完整 | 10 | 已发布/仅 AI 文章有 `geo_description`（每题 3 分扣关键词），比例≥满分 | 后台给文章补 GEO 描述与关键词（`articles.geo_description/keywords`） |
| 10 | 站长平台验证 | 5 | 配置 Google/Bing/百度/搜狗/头条任一验证（每个 2 分，封顶 5） | 上线后去站长平台验证，把验证码填进设置 |

### 达标线（建议）

- SEO ≥ 90 且 GEO ≥ 85 算达标；低于 75 不分阶段不交付。
- 必须先清零：JSON-LD 解析失败、站内死链、被 robots 屏蔽的搜索/AI 爬虫、canonical 指向非正式域名。
- 优化顺序：先把「扣分大且改数据就生效」的做掉（标题/描述、FAQ、文章 GEO 属性、站长验证）→ 再处理模板结构类（H1、viewport、lang、alt）→ 最后是速度与 .md 镜像（要改构建器/模板）。
- 每次优化前后各跑一次脚本，对比 `scores.seo` / `scores.geo` 与 `issues` 条数，写进交付说明。
