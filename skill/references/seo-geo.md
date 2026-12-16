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
