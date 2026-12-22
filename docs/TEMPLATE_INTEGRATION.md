# 模板接入规范（Template Contract v2）

本后台（Generic Template CMS v2）把「后台能力」和「前端模板」彻底分开：
后台只管内容、询盘、统计、发布；前端完全由 `app/templates/<template_id>/` 里的静态模板决定。
换一套模板 = 换一个模板目录 + 在后台把 `template_id` 指过去，代码零改动。

---

## 1. 目录结构

```
generic-site-cms-v2/
├─ app/
│  ├─ server.js           # Express 后台 + API（配置驱动，无任何站点硬编码）
│  ├─ config.js           # 配置加载：环境变量 > config.json > 默认值
│  ├─ config.example.json # 配置样例
│  ├─ build.py            # 静态站构建器（模板 + 数据库 → siteRoot 静态 HTML）
│  ├─ optimizer.js        # 文章 SEO/GEO 自动提炼（本地算法，无外部调用）
│  ├─ schema.sql          # SQLite 表结构（通用）
│  ├─ public/index.html   # 单页管理后台（品牌、功能开关均运行时读取）
│  ├─ assets/site-runtime.js # 注入前台的运行时：访问统计 + 询盘表单 + WhatsApp/Cookie
│  └─ templates/
│     └─ aeline/          # 官方示例模板（可直接跑通全流程）
│        ├─ template.json # 模板契约清单（唯一必须的元数据）
│        └─ source/       # 模板静态源文件（HTML/CSS/JS/图片）
├─ scripts/new_site.py    # 新建一个站点实例（生成 config.json / 目录 / systemd 单元）
├─ tests/test_v2.py       # 端到端自测（85 项断言，起真实服务 + 真发布）
└─ docs/
```

## 2. template.json 契约

所有字段都可省略，但建议至少提供 `id/name/pages/articles`。示例见 `app/templates/aeline/template.json`。

| 字段 | 说明 |
|---|---|
| `id` / `name` / `version` | 模板标识与展示名 |
| `source` | 模板源目录，默认 `source` |
| `pages[]` | 纳入后台「页面文案 / SEO」管理的页面 |
| `pages[].file` | 相对 `source/` 的输出路径，如 `index.html`、`about-us_about-us.html` |
| `pages[].label` | 后台下拉里显示的中文友好名 |
| `pages[].type` | 语义标记（`home/about/services/blog_list/contact/...`，供后续扩展） |
| `pages[].title` / `description` | 页面默认 SEO 标题/描述（种子进 `page_seo`，后台可改） |
| `pages[].slots[]` | 可编辑文案槽位：`{ slot, label, default, regex }` 或 `{ slot, label, default, tag }` |
| `slots[].regex` | 必须含 **3 个捕获组**：`(前缀)(原文)(后缀)`；前缀/后缀原样保留，中间替换为后台文案（已 HTML 转义，`\n`→`<br>`） |
| `slots[].tag` | 不写 regex 时可用标签简写，如 `h1` → `(<h1...>)(...)(</h1>)` |
| `faq` | `{ page, insert_before, heading, subheading }`：把 FAQ 折叠区块插到 `insert_before`（如 `<footer`）之前，并输出 `FAQPage` JSON-LD；仅在启用 FAQ 后注入内置 FAQ 样式 |
| `articles.list_page` | 文章列表页文件 |
| `articles.list_wrap` | 列表容器开标签字符串（如 `<div role="list" class="content-blog_wrap w-dyn-items">`）。构建器用平衡 `<div>` 匹配整块容器，把里面第一张卡片当模板循环渲染每篇已发布文章 |
| `articles.detail_template` | 文章详情页模板文件（如 `blog_xxx.html`）。只会作为详情模板使用，不会被原样输出 |
| `articles.output_pattern` | 详情输出命名，默认 `post_{slug}.html`（`{slug}` 自动 URL 编码） |
| `articles.date_format` | 日期显示格式（strftime），默认 `%B %d, %Y` |
| `articles.card_link` / `card_title` / `card_date` / `card_img_class` | 可选：卡片内链接/标题/日期/首图的正则或 class 覆盖（默认按常见 Webflow 结构：首 `href`、`<h3>...</h3>`、`class="text-base text-color-secondary"` 日期、`img.img`） |
| `articles.detail_body` / `detail_date` / `detail_img_class` | 可选：详情页正文容器 class（默认 `w-richtext`）、顶部日期标签正则、首图 class（默认 `img`） |
| `form` | `{ page, selector, fields:{name,email,phone,message} }`。`selector` 定位联系表单（如 `name="wf-form-Form"`），构建器给对应 `<form>` 加 `data-lead-form data-field-*`，运行时脚本据此收集并提交 `/api/inquiry` |
| `contact.replace[]` | `[["正则","替换串"], ...]`；替换串支持 `{email}` `{phone}` `{phone_digits}` 占位，来自后台「官网外观」设置。用于全站替换模板里原有的示例邮箱/电话 |
| `theme.map` | `{ settings键: css变量名 }`，如 `{"theme_primary":"--base--blue"}`；后台「官网外观」的主题色会内联成 `:root{...}` 注入所有页面 |
| `theme.defaults` | 可选：`{ settings键: 默认色值 }`，设置项为空时的回退 |
| `widgets` | `{ chat_script, runtime_script }`；`runtime_script` 默认 `/site-runtime.js`，每页 `</body>` 前注入；`chat_script`（如 `/ai-cs/cs-widget.js`）仅当后台配置了 `csBaseUrl`（启用智能客服）时才注入 |
| `static_pages[]` | 其余静态页：原样输出，仅做主题/联系方式/脚本注入，不纳入页面文案与 sitemap 管理（仍进 sitemap，除非 staging） |
| `products`（可选） | 仅当模板需要产品页时声明：`{ detail_template, output_pattern }`。声明后后台显示「产品管理」并生成产品详情页（模板占位符 `{{name}} {{slug}} {{category}} {{summary}} {{description}} {{description_html}} {{image}} {{pdf}} {{features}} {{specs}} {{seo_title}} {{seo_description}}`，带 Product JSON-LD） |
| `empty_list_text` | 列表为空时的占位文案，默认 `No articles yet.` |

### 构建器对每个页面做了什么

1. 清理 `siteRoot`（保留上传目录、`ads.txt`、IndexNow 验证文件），复制模板的 CSS/JS/图片等非 HTML 资源。
2. 播种 `page_copy`（每个 slot 的 default）和 `page_seo`（每页 title/description）。
3. 页面槽位替换 → 联系方式正则替换 → 标题/描述写入 `<title>` 与 `meta description` → `og:title/og:description`。
4. FAQ 区块 + `FAQPage` JSON-LD（FAQ 页）→ 列表页循环渲染文章卡片 → 联系页打表单钩子。
5. 统一注入：主题变量、`canonical`、`og:url`、`Organization`/`WebSite` JSON-LD、noindex（staging 或单页 noindex）、后台「全站脚本注入」、运行时脚本、智能客服挂件（启用时）。
6. 生成每篇文章详情页（h1、日期、正文、首图、canonical、og、`Article` JSON-LD）；草稿/定时未到不输出。
7. 生成 `sitemap.xml`、`robots.txt`（staging 时 `Disallow: /` 且 sitemap 为空）、`llms.txt`、`llms-full.txt`；有 `ads_txt` 设置时写出 `ads.txt`。

## 3. 从模板库（Next.js 静态导出站）做一个新模板

模板库里每个模板都是静态 HTML + `_cdn` 资源。步骤：

1. 把目标模板的 HTML 与静态资源下载到 `app/templates/<新id>/source/`（保留相对路径，`_cdn` 等目录原样拷贝）。
2. 用下面的提示词让 AI 生成 `template.json`（或人工照着第 2 节写）。
3. 在后台保存 `template_id`，检查「页面文案」「SEO 与 GEO」「FAQ」「文章」是否可用，点发布，核对第 4 节验收清单。

### 给 AI 的模板适配提示词（可直接复制）

```
你在为一个通用静态站后台编写 template.json 模板契约。后台代码不要改，只输出 template.json。
输入：一个静态模板目录 source/（HTML + 静态资源，可能是 Webflow 或 Next.js 导出的演示站）。

要求：
1. 读 source/ 下每个 HTML，挑出主站实际使用的页面（首页 index.html、关于、服务/产品、列表页、联系页），
   其余演示页面（旧版首页、样式指南、授权页、示例文章详情等）放进 static_pages 或直接不列。
2. 对每个 pages[] 页面写：
   - file（相对 source/ 路径）、label（中文友好名）、type、title/description（取页面 <title> 与 meta description）。
   - slots：找出首屏 <h1> 与首屏引导语（标题下方第一段说明文字）等可编辑文案，每个槽位给出
     regex，必须是三个捕获组 (前缀)(原文)(后缀)，且只匹配该处一次；原文默认值放 default。
     优先用结构稳定的正则（标签 + 属性），避免依赖易变的整段文字。
3. 找到带表单的联系页：form = { page, selector: 该 <form> 上稳定唯一的属性片段如 name="..." 或 id="..." 或 class="..." 的片段, fields: {name,email,phone,message} 填各输入框的 name 属性（没有的留空字符串） }。
4. 找博客/文章列表页：articles.list_page = 列表页文件；articles.list_wrap = 列表容器开标签（含 class 的原样字符串）；
   选一篇示例文章详情页作为 articles.detail_template；output_pattern 用 post_{slug}.html；
   写出详情页正文容器的 class（articles.detail_body）、顶部日期标签正则（articles.detail_date，三组：前缀 日期 后缀）、首图 class（articles.detail_img_class，默认 img）。
   如果列表页卡片结构不是默认 Webflow 结构（首 href / <h3> / class="text-base text-color-secondary" 日期 / img.img），
   补充 articles.card_link / card_title / card_date / card_img_class。
5. FAQ：如果模板有独立的 FAQ 区块或想把 FAQ 插在某页，faq = { page, insert_before: 页面里最靠近底部且唯一的标签如 "<footer", heading, subheading }；没有就省略。
6. 联系方式：在页面里找演示邮箱（正则）与演示电话（含国际区号格式），写进 contact.replace，
   替换串分别用 {email} / {phone}（原样带格式） {phone_digits}（纯数字）。
7. 主题色：找模板 CSS 变量（如 --base--blue 等）里可对应 品牌主色/背景色/正文色/强调色 的变量，写进 theme.map；没有就省略 theme。
8. widgets 固定写 { "chat_script": "/ai-cs/cs-widget.js", "runtime_script": "/site-runtime.js" }。
9. 不得写入具体站点域名到 id/name 以外的业务字段；不要改 HTML 源文件。
输出：仅输出合法 JSON（template.json 全文），并在 JSON 后另起一段用 5 行以内说明你选了哪些页面、哪些字段是推测的。
```

## 4. 验收清单（新模板接入后逐项过）

1. 后台上传/保存 `template_id` 后，「页面文案」出现该模板的页面与槽位（种子自动生成）。
2. 改 h1 与引导语 → 发布 → 前台对应页面只变了这两处，其余 DOM/样式未损。
3. 新增 2 条 FAQ → 发布 → 指定页面出现 FAQ 折叠区块，源码含 `FAQPage` JSON-LD；关闭某条后不再出现。
4. 新增已发布文章 → 列表页出现新卡片（链接/标题/日期/首图正确），详情页可访问，含 `Article` JSON-LD 与 canonical；草稿不出现。
5. 联系页表单提交 → 后台「询盘管理」出现记录；必填校验、蜜罐 `hp`、提交频率限制生效；WhatsApp/Cookie 浮层随设置开/关。
6. 「官网外观」改主题色/电话/邮箱 → 发布 → 全站主题变量、联系方式占位同步替换。
7. staging 开启时：所有页面带 `noindex,nofollow`、`robots.txt` 为 `Disallow: /`、`sitemap.xml` 无 URL；关闭后恢复。
8. 打开任意页源码：无 `nb-*.js` 等模板预览残留脚本；无 `[object Object]`；无模板自带的示例域名硬编码。
9. 文章「预览」按钮：后台直接看到用当前模板详情页渲染的草稿（带 noindex），图片/样式可加载。

## 5. 说明与边界

- **多语言**：v2 内核有意不内置多语言（上一版多语言模块与站点强绑定）。模板如需多语言，推荐做法是一套模板多份 `source/<lang>/` 或在模板构建器中扩展输出目录；不要往 `server.js` 里写语言分支。
- **智能客服**：完全可选。`csBaseUrl` 为空时后台隐藏入口、接口返回 503 说明、前台不注入挂件，不影响其它功能。
- **产品模块**：可选，由模板清单 `products` 声明。未声明时后台隐藏产品管理。
- **搜索收录监测**：需在 `config.json` 配 `accessLogPath`（nginx/json access log 文件或目录）；未配置时页面明确提示，不报错。
- **后台「后台主题」与前台主题互不影响**：`admin_*` 只作用于管理界面，`theme_*` 只进前台模板 CSS 变量。

## 5. 从模板库（templates.nbshunyikeji.com）拉一个模板并接入

模板库里的模板是 Next.js 静态导出的演示站（`/demo/<slug>/`）。拉取方式二选一：

**A. 已验证的静态导出（推荐，无需 Node 构建）**

用浏览器工具打开 `https://templates.nbshunyikeji.com/templates/`，在列表里点开目标模板的预览页
（`/demo/<slug>/`），把页面引用的 `css`、`js`、`_cdn` 等静态资源与 HTML 一起下载到
`app/templates/<新id>/source/`，保持原相对路径。拉取时注意：

- 单个 HTML 里所有的演示页链接（`/demo/<slug>/xxx`）在源站是相对 `<a href="xxx.html">`，保留原文件名即可；
- 模板本身带的 `nb-*.js`（预览工具条）属于演示站注入，`build.py` 的 `strip_old_scripts()` 会自动剔除，
  但如果你自行下载脚本，别带动 `nb-analytics` 之类的脚本；
- 演示站里带很多「v2/v3 布局、style-guide、licensing、示例文章、示例团队页」等变体页：
  只把正式页面（首页、关于、服务、定价、列表页、联系页）写进 `pages`，额外正式页写进 `static_pages`（见第 2 节），
  其余变体页既不放进 `pages` 也不放进 `static_pages`，构建器就不会输出它们（不会污染 sitemap）。

**B. 用 Node 重新导出（需要模板源码时）**

模板库只暴露静态产物，网页抓取即可拿到全部页面；如确有源码目录，用 Next.js 静态导出
（`next export` / `output: 'export'`）产出 `out/`，再把 `out/` 整体复制为 `source/`。

### 拉取后 4 步落地

1. 目录：`app/templates/<新id>/{template.json, source/}`；
2. 按第 2 节 / 第 4 节的提示词让 AI 生成 `template.json`；生成后人工核对：
   - `pages[].slots[].regex` 必须 3 个捕获组且只命中一次（用 `python -c` 在 source 页面里 `re.findall` 预检）；
   - `form.selector` 在联系页 HTML 里能找到唯一的 `<form ... 该片段 ...>`；
   - `articles.list_wrap` 与 `articles.detail_template` 能在 source 里找到；
3. 后台「网站设置 → 外观」把 `template_id` 指向 `<新id>` 并保存 → 打开「页面文案」应自动出现该模板的页面与槽位（种子自动生成）；
4. 点「一键发布」，按第 4 节验收清单逐项过。

> 小技巧：先跑 `python3 build.py --config config.json` 看输出 JSON 里的 `pages / articles / faqs / staging`，
> 若 `pages` 数量远大于模板页面数，说明 `static_pages` 里混进了演示变体页，按 A 里的规则精简。

---

## 6. B2B 通用能力（所有站点可按需启用，不用可删）

后台把 B2B 站常用的模块都做成了**通用数据表 + 后台增删改查**，模板只要在 `template.json` 里声明对应容器，构建/运行时就自动渲染；不启用 = 后台菜单自动隐藏、前台没有容器 = 无影响。

### 6.1 数据表与后台菜单

| 模块 | 后台菜单 | 表 | 说明 |
|---|---|---|---|
| 产品管理 | 内容管理 → 产品管理 | `products` | 名称/分类/子分类/品牌/型号/SKU/价格/MOQ/摘要/详情/主图/图库/PDF/视频/卖点/规格（`名称\|值` 每行）/应用/认证/定制/标签/关键词/推荐/排序/状态/SEO 三件套/GEO。支持搜索、分类与状态筛选、批量发布/草稿/推荐/删除、复制、上传主图与图库 |
| 产品分类 | 内容管理 → 产品分类 | `product_categories` | 增删改查；有产品的分类禁止删除；可生成分类聚合页 |
| 客户案例 | 内容管理 → 客户案例 | `customers` | 客户/Logo/行业/地区/联系人/合作起始/案例标题/摘要/正文/配图/证言；可生成案例列表与详情页 |
| 页面内容 | 内容管理 → 页面内容 | `page_custom` | 新增任意页面或**覆盖模板同名页面**（填相同文件名）；内置 7 种类型预设（空白/产品列表/分类/文章列表/客户案例/FAQ/联系），HTML 里放 `data-site-render` 即由数据库驱动 |
| 询盘管理 | 客户服务 → 询盘管理 | `inquiries` + `inquiry_notes` | 状态漏斗：新询盘/已读/已回复/已报价/已成交/已丢单/垃圾；优先级；负责人；下次跟进；丢单原因；产品询价字段（产品/数量/目的国家/预算/接受 MOQ/询盘类型）；跟进记录；CSV 导出含全部字段 |
| 官网外观 → 社媒 | 网站设置 → 官网外观 | `settings.social_*` / `social_custom` | 23 个预置平台（国内：微信/视频号/微博/小红书/抖音/B站/知乎/快手/头条；海外：FB/IG/LinkedIn/YouTube/X/TikTok/Pinterest/Threads/Reddit/VK/LINE/Telegram/Snapchat/WhatsApp Business）+ 任意自定义平台；留空不展示；`/api/site-config` 与 `/api/public/*` 与 `site-config.json` 都返回 `socials` 数组 |
| 站点集合（可复用给任何模块） | — | 全部表 | 任意已发布集合都可通过 `/api/render/<kind>`（给后台/WYSIWYG 用）与 `/api/public/<kind>`（给前台运行时用）渲染：`products / product-categories / categories / customers / faqs / articles`；`product-detail?slug=` 渲染单个产品详情 |

### 6.2 前台使用方式（两种，任选其一）

**A. 构建器注入（不用改模板 HTML）** — 在 `template.json` 里声明：

```json
"products": {
  "enabled": true,
  "list_page": "index.html",
  "list_wrap": "<div class=\"site-product-grid\" data-site-render=\"products\" data-site-src=\"products\" data-site-base=\"\"></div>",
  "insert_before": "<footer",
  "heading": "Our Products",
  "subheading": "…",
  "limit": 6,
  "detail_base": "pricing.html",
  "detail_anchor": "<main",
  "detail_body_placeholder": "<div data-product-detail>{{product_detail_html}}</div>",
  "output_pattern": "product-{slug}.html",
  "inquiry_page": "contact-us_contact-us.html"
},
"customers": {
  "list_page": "index.html",
  "list_wrap": "<div class=\"site-customer-grid\" data-site-render=\"customers\" data-site-src=\"customers\"></div>",
  "insert_before": "<footer",
  "heading": "Trusted by Global Customers",
  "subheading": "…",
  "output_pattern": "case-{slug}.html",
  "detail_template": "案例详情模板.html"
}
```

- `list_page` 的 HTML 里如果已经有 `data-site-render="products|customers"` 容器，就直接用你的容器；没有时按 `insert_before` 自动插入一个带样式（`site-blocks-css`）的板块（`insert_before` 建议写页面唯一的 `</main>` 之前的锚点，如 `</div></section>` 不便时用 `<footer`）。
- 产品详情页：`detail_base` 指定一个现有页面作为骨架，`detail_anchor`（`<main` 或某 `<div ...>` 的开标签片段）整段被替换为 `detail_body_placeholder`，其中 `{{product_detail_html}}` 会变成完整产品详情（图库、标签、卖点、规格表、认证、定制、描述、PDF/视频链接）。也支持 `detail_template` 指向单独的产品详情模板（可用 `{{name}} {{model}} {{specs_html}} {{features_html}} {{gallery_html}} …` 全部 token）。
- 分类聚合页：`products.category_template`（可选）+ `products.category_url_pattern`（默认 `product-category_{slug}.html`）。模板顶部放 `<div role="list" data-site-render="categories" data-site-src="categories"></div>` 或直接用 `<div data-site-render="products" data-site-src="products" data-site-cat="分类名"></div>` 固定某分类；`{{cat.name}} {{cat.slug}} {{cat.description}} {{cat.count}}` 也可用。
- 产品列表容器属性：`data-site-render="products"`、`data-site-src="products"`（或 `product-categories`）、`data-site-base`（详情链接前缀，默认 `''` → `product-<slug>.html`）、`data-site-limit`、`data-site-cat`、`data-site-recommend="1"`；客户/案例：`data-site-render="customers"`、`data-site-src="customers"`、`data-site-industry`。FAQ：`data-site-render="faqs"`；文章：`data-site-render="articles"`；社媒：`data-site-render="socials"` + `data-site-group="国内|海外"`。
- 产品卡片最小 HTML：`<a class="site-product-card" href="product-{{slug}}.html"><img src="{{image}}" alt="{{name}}"><h3>{{name}}</h3><div class="site-product-model">{{model}} · {{sku}}</div><p>{{summary}}</p><div class="site-product-moq">MOQ: {{moq}}</div></a>`（运行时渲染用 class：`site-product-card / site-product-model / site-product-moq`；`site-customer-card / site-customer-meta`）。

**B. 纯静态部署的最小配置**（前台不在 Node 同源时）：
- 站点后台域名不同：`config.json` 填 `siteApiBase`（如 `https://cms.example.com`），构建时在每页 `<head>` 注入 `window.__SITE_API`，运行时据此请求 `POST /api/inquiry`、`POST /api/track`、`GET /api/public/*`、`GET /api/site-config`、`GET /api/render/product-detail`。该域名需加入后台 `allowedOrigins` 或由后台 CORS 自动放行的 `siteUrl` 主机。
- 完全无 Node 的纯静态托管：构建产物 `siteRoot/html/*.json`（`products/products.json`…）与 `siteRoot/html/product-<slug>.html`、`siteRoot/site-config.json` 作为快照；运行时在 `/api/*` 失败时自动回退读取这些相对路径文件（容器里 `../` 跳一级即可），静态站仍可显示产品/案例/FAQ/文章/社媒；询盘提交就必须走 Node（`/api/inquiry`）。

### 6.3 `/api/public/*` 返回字段（供前端/AI 改版用）

- `GET /api/public/products?limit=&category=&recommend=1` → `{ ok, kind, total, items:[{id,name,slug,category,subcategory,brand,model,sku,price,moq,summary,description,image,gallery,pdf,video,features,specs,tags,applications,certifications,custom_options,recommend,sort,status,seo_title,seo_description}] }`（仅 `published`）
- `GET /api/public/product-categories` → `items:[{id,name,slug,description,image,sort}]`
- `GET /api/public/customers?limit=&category=(industry)` → `items:[{id,name,slug,industry,region,logo,website,cooperation_since,case_title,case_summary,case_body,case_image,testimonial,sort}]`
- `GET /api/public/faqs?category=&limit=` → `items:[{id,question,answer,category,sort}]`（仅 enabled）
- `GET /api/public/articles?category=&limit=` → `items:[{id,title,slug,excerpt,category,tags,cover_image,published_at,seo_description}]`
- `GET /api/render/products|product-categories|customers|faqs|articles|socials|product-detail?slug=` → `{ ok, kind, html, empty }`（服务端直出 HTML，给「页面内容」WYSIWYG 或后台预览用；不受 CORS 限制）。`kind=socials` 支持 `group=国内|海外`。
- `GET /api/site-config` → 含 `socials:[{platform,label,value,group}]`、`site_name/site_url/contact_email/site_phone/site_phone2/whatsapp_*/cookie_notice_*`
- 公开询盘 `POST /api/inquiry` 新增可传字段：`product_id, product_name, quantity, target_country, budget, moq_ok, inquiry_type`（`general|product|quotation|sample|partnership`），任意表单也可传（`site-runtime` 已自动从 `[name=...]` 读取）。

### 6.4 「不用某模块就删掉」清单

- 删除后台菜单：`public/index.html` 中 `NAV` 数组里对应条目（如 `['products','产品管理','▣']`、`['productcats',…]`、`['customers',…]`、`['pagesx',…]`）。
- 删除构建注入：`template.json` 里去掉 `products` / `customers` 段（或设 `"enabled": false`）。
- 删除数据表：`schema.sql` 里删 `products / product_categories / customers / page_custom`（`settings` 键可保留，空值不影响）。
- 删除前台运行时：`site-runtime.js` 第 4、5 节（`RENDER` / `runRenders` / `data-site-product`），只留 1 跟踪 + 2 浮层 + 3 表单。
