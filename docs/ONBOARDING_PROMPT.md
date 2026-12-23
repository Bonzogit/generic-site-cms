# 把模板库选好的前端接上通用后台（AI 对接提示词与操作手册）

你是 AI，要帮用户把「已经定稿的前端」接进 **Generic Template CMS v2** 后台。
后台代码**不要改**（`app/server.js`、`app/build.py` 等），只做：拉模板 → 写 `template.json` → 本地起一个站点实例 → 发布 → 按验收清单逐项过。

---

## 0. 先问清楚（缺信息就问，不要猜）

| 要素 | 说明 | 默认 |
|---|---|---|
| 模板 slug / 地址 | 从 `https://templates.nbshunyikeji.com/templates/` 选的模板；如 `https://templates.nbshunyikeji.com/demo/<slug>/` | 无，必须问 |
| 新站点 id | 小写英文，如 `acme` | 从品牌名取 |
| 站点名称 / 网址 | 如 `Acme` / `https://www.example.com` | 先占位，后改 |
| 端口、部署方式 | 仅本地看，还是部署到服务器（SSH） | 本地：`http://127.0.0.1:19010` |
| 是否要产品页/商城页 | 模板有 `product_*` / `shop_*` / `category_*` 就必须接 | 自动识别 |
| 联系信息 | 邮箱、电话、地址、WhatsApp、社媒 | 先用占位，后台再改 |

---

## 1. 工作目录与约束

- 仓库：`https://github.com/Bonzogit/generic-site-cms`（main 分支是 v2）
- 模板契约与字段说明：`docs/TEMPLATE_INTEGRATION.md` 第 2 节 + 第 6 节（B2B 产品/分类/客户/页面内容/社媒/询盘/`data-site-render`）
- 模板源放 `app/templates/<id>/source/`；只新增/修改 `app/templates/<id>/`、站点 `config.json`、站点数据目录，**不改 `app/server.js` / `app/build.py`**（除非发现 bug，那就明确告诉用户）。
- 不要写入具体站点域名到模板业务字段（id/name 之外），不要改 HTML 源文件结构。

---

## 2. 步骤（按顺序执行，每步给出结果）

### Step 1 拉模板
把模板全部页面与静态资源下载到 `app/templates/<id>/source/`，保留相对路径；去掉演示站注入的 `nb-*.js` 预览脚本与统计脚本。
- 如果模板库限流/失败：用 `skill/scripts/fetch_template.py`（支持 `--origin` 走源站 IP）；仍不行就说明原因让用户给 zip。
- 页面清单（列出 HTML 文件与 `<title>`），挑出：首页、关于、服务/产品、列表页、联系页；**演示变体页**（v2/v3 布局、style-guide、licensing、示例文章、示例团队页）不进 `pages`。

### Step 2 写 `app/templates/<id>/template.json`
最少必须：`id`、`name`、`pages[]`。建议都齐：

```json
{
  "id": "<id>", "name": "<模板名>", "source": "source",
  "pages": [
    { "file": "index.html", "label": "首页", "type": "home", "title": "...", "description": "...",
      "slots": [
        { "slot": "h1", "label": "首屏主标题", "default": "...", "tag": "h1" },
        { "slot": "lead", "label": "首屏引导语", "default": "...", "regex": "(<p class=\"lead\">)([\\s\\S]*?)(</p>)" }
      ] }
  ],
  "static_pages": [ { "file": "pricing.html" } ],
  "faq": { "page": "index.html", "insert_before": "<footer", "heading": "FAQ", "subheading": "" },
  "articles": { "list_page": "blog.html", "list_wrap": "<div role=\"list\" class=\"...\">", "detail_template": "blog_xxx.html",
                "output_pattern": "post_{slug}.html", "detail_body": "w-richtext", "detail_date": "(<div[^>]*class=\"tag\"[^>]*><div class=\"dot-square\"></div><div>)([\\s\\S]*?)(</div></div>)", "detail_img_class": "img" },
  "form": { "page": "contact.html", "selector": "name=\"wf-form-Form\"", "fields": { "name": "Name", "email": "Address", "phone": "", "message": "Message" } },
  "contact": { "replace": [ ["[\\w.+-]+@[\\w-]+\\.[\\w.]+", "{email}"], ["\\+?\\d[\\d\\s().-]{7,}", "{phone}"] ] },
  "theme": { "map": { "theme_primary": "--base--blue" }, "defaults": { "theme_primary": "#0a5cfc" } },
  "widgets": { "chat_script": "/ai-cs/cs-widget.js", "runtime_script": "/site-runtime.js" },
  "products": { "enabled": true, "list_page": "index.html",
                "list_wrap": "<div class=\"site-product-grid\" data-site-render=\"products\" data-site-src=\"products\" data-site-base=\"\"></div>",
                "insert_before": "<footer", "heading": "Our Products", "subheading": "",
                "detail_base": "pricing.html", "detail_anchor": "<main",
                "detail_body_placeholder": "<div data-product-detail>{{product_detail_html}}</div>",
                "output_pattern": "product-{slug}.html", "inquiry_page": "contact.html" },
  "customers": { "list_page": "index.html", "list_wrap": "<div class=\"site-customer-grid\" data-site-render=\"customers\" data-site-src=\"customers\"></div>",
                 "insert_before": "<footer", "heading": "Trusted by", "output_pattern": "" },
  "custom_css": "custom.css"
}
```

写法要点（详见 `docs/TEMPLATE_INTEGRATION.md` 第 2、6 节）：
- `slots[].regex` 必须 **3 个捕获组** `(前缀)(原文)(后缀)` 且全页**只命中一次**；原文放 `default`；能用 `tag` 简写就用 `tag`。
- `form.selector` 选表单上稳定唯一的 `name=` / `id=` 片段；`fields` 写输入框真实 `name`（没有的留空串）。
- `articles.list_wrap` 是列表容器**开标签原文**；`detail_template` 选一篇示例文章页（不会原样输出）；卡片结构非 Webflow 默认时补 `card_link/card_title/card_date/card_img_class`。
- 联系方式 `contact.replace`：正则 → `{email}` / `{phone}` / `{phone_digits}`。
- 主题色：找模板 CSS 变量填 `theme.map`；没有就省略。
- 产品/商城模板：`products` 段必填 `list_page/list_wrap/insert_before/detail_base/detail_anchor/output_pattern`，有 `category_*` 再补 `category_template` 与 `category_url_pattern`；首页没有现成产品容器就用 `data-site-render="products"` 注入板块。
- 模板里有特定 class 需要样式时，写进 `app/templates/<id>/custom.css` 并在 `template.json` 里 `"custom_css": "custom.css"`（构建时自动注入每页 `<head>`）。

### Step 3 本地起站点实例
```bash
# 在仓库根目录执行
# 1) 依赖
cd app && npm install --omit=dev && cd ..

# 2) 生成站点目录（config.json + data/ + 可选 systemd 单元）
python3 scripts/new_site.py --id <站点id> --port 19010 --site-url https://www.example.com --out ./sites

# 3) 启动（Windows Git Bash 把 config 路径写成 "$(pwd -W)/..."）
cd app && CMS_CONFIG=/abs/path/sites/<站点id>/config.json ADMIN_PASSWORD='强密码' node server.js
```
进后台（`http://127.0.0.1:19010`）→ 「网站设置 → 官网外观」填站名/URL/联系方式/主题色/社媒 → 「页面文案」改 h1 等槽位 → 「产品/分类/客户/文章/FAQ」录内容 → 点顶栏「发布」。

或者直接命令行构建一次做预检（先看 JSON 输出里 `pages/articles/products/categories/faqs` 数字是否合理）：
```bash
python3 app/build.py --config /abs/path/sites/<站点id>/config.json
```

### Step 4 验收（逐项打勾，输出结果）
1. 后台上传/保存 `template_id` 后，「页面文案」出现该模板页面与槽位。
2. 改 h1 → 发布 → 前台只变这一处。
3. 新增 2 条 FAQ → 发布 → 指定页出现 FAQ 折叠区 + `FAQPage` JSON-LD。
4. 新增已发布文章 → 列表页出新卡片、详情页可访问、含 `Article` JSON-LD 与 canonical；草稿不出现。
5. 联系页提交 → 后台「询盘管理」出现记录。
6. 改主题色/电话/邮箱 → 发布 → 全站生效。
7. 产品（模板有商城时）：新建产品带图 → 发布 → 列表出现卡片、详情页可访问、含 `Product` JSON-LD；停用产品不出页面。
8. `sitemap.xml` / `robots.txt` / `llms.txt` 正常；源码无 `nb-*.js` 残留、无 `[object Object]`。

### Step 5 回复格式
简短报告：模板 id、页面/文章/产品/分类/FAQ 数量、验收每项 PASS/FAIL、遗留问题（缺字段、需用户补的图/文案）、下一步建议。不要贴大段代码。

---

## 3. 常见问题自动处理
- 槽位替换不中：先在 source HTML 里 `grep` 验证正则能命中且只有 1 处；不行就改用更稳的标签锚点，或输出前 200 字让人工确认。
- 联系表单找不到：把 `form.page/selector` 空着并在报告里标出需要确认的联系页文件。
- 模板没有 blog / FAQ：`articles` / `faq` 整段省略。
- 模板带商城商城页名不同（`shop_shop-all.html`、`category_*.html`、`product_*.html`）：`list_page` 填商店列表页，`detail_base` 填任一产品页（或 `pricing.html`）；`detail_anchor` 用该页 `<main` 或主要 `<div class="...">` 开标签；`output_pattern` 用模板原有 `product-{slug}.html` 保持一致。
- 页面用了自定义渲染容器：在 HTML 里放 `<div data-site-render="products|customers|faqs|articles|categories|socials" data-site-src="products" data-site-limit="6" data-site-cat="" data-site-recommend="1">`，运行时自动拉 `/api/public/*` 渲染（详见文档 6.2）。
- 纯静态部署（前台与后台不同域）：在站点 `config.json` 填 `siteApiBase` 指向后台域名（如 `https://cms.example.com`），构建时自动注入 `window.__SITE_API`，询盘/统计/动态渲染会走后台接口；后台 `allowedOrigins` 或 `siteUrl` 主机自动放行。
