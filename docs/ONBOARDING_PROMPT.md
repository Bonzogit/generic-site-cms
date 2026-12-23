# 把已定稿的前端（含拼接模板）接上通用后台（AI 对接提示词与操作手册）

你是 AI，要帮用户把「已经定稿的前端」接进 **Generic Template CMS v2** 后台。
后台代码**不要改**（`app/server.js`、`app/build.py` 等），只做：拿成品前端 → 写 `template.json` → 本地起一个站点实例 → 发布 → 按验收清单逐项过。

> 重要：用户的前端很可能是**拼接出来的**——选一个底座模板，再把别的模板的区块换进来，不一定是模板库里某个现成模板的原样拷贝。
> 因此输入源以**用户已拼好的成品前端**为准，不要擅自去模板库重新下载某个模板覆盖它，也不要按底座模板的现成 `template.json` 照抄。

---

## 0. 先问清楚（缺信息就问，不要猜）

| 要素 | 说明 | 默认 |
|---|---|---|
| 成品前端在哪 | 本地目录绝对路径，或可访问的线上 URL；**必须确认是否就是最终成品，不要从模板库另拉一套** | 无，必须问 |
| 新站点 id | 小写英文，如 `acme` | 从品牌名取 |
| 站点名称 / 网址 | 如 `Acme` / `https://www.example.com` | 先占位，后改 |
| 端口、部署方式 | 仅本地看，还是部署到服务器（SSH） | 本地：`http://127.0.0.1:19010` |
| 是否要产品页/商城页 | 成品有 `product_*` / `shop_*` / `category_*` 或产品区块时就必须接 | 自动识别 |
| 联系信息 | 邮箱、电话、地址、WhatsApp、社媒 | 先用占位，后台再改 |

---

## 1. 工作目录与约束

- 仓库：`https://github.com/Bonzogit/generic-site-cms`（main 分支是 v2）
- 模板契约与字段说明：`docs/TEMPLATE_INTEGRATION.md` 第 2 节 + 第 6 节（B2B 产品/分类/客户/页面内容/社媒/询盘/`data-site-render`）
- 模板源放 `app/templates/<id>/source/`；只新增/修改 `app/templates/<id>/`、站点 `config.json`、站点数据目录，**不改 `app/server.js` / `app/build.py`**（除非发现 bug，那就明确告诉用户）。
- **不重拼、不美化、不改成品 HTML 结构**：拼接区块的排版、class、JS 交互是用户定稿的结果，只做后台对接所需的最小钩子注入（由 `build.py` 完成）。
- 不把具体站点域名写进模板业务字段（id/name 之外）；发现残留的模板演示域名/演示邮箱电话，在报告里列出来，替换规则写进 `template.json` 的 `contact.replace`。

---

## 2. 步骤（按顺序执行，每步给出结果）

### Step 1 拿到成品前端（原样落盘）
- 本地目录：整目录复制到 `app/templates/<id>/source/`，**保留相对路径与全部静态资源**（CSS/JS/图片/字体/`_cdn` 等）；不要只复制 HTML。
- 线上 URL：把该成品站的所有页面与相对资源抓下来到 `app/templates/<id>/source/`，保留目录结构；抓不全就说明原因让用户给源码包。
- 清理底座模板残留：删除 `<script src="/nb-*.js">` 等模板库预览脚本与统计脚本；`build.py` 也会自动剥离 `nb-*.js`，但源文件干净更好。
- 列出页面清单（HTML 文件与 `<title>`），由用户确认哪些是正式页；**不要自作主张按模板库规则删"演示变体页"**，因为拼接站里可能有用户特意保留的布局变体。
- 检查拼接带来的资源问题：多来源 CSS/JS 的相对路径是否都指向存在的文件、是否有重复的 CSS 变量定义或 JS 全局冲突；有问题只报告，不擅自改成品样式。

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

写法要点（详见 `docs/TEMPLATE_INTEGRATION.md` 第 2、6 节）——**拼接站尤其要逐条按成品 HTML 实测，不要照抄底座模板或别处的示例值**：
- `slots[].regex` 必须 **3 个捕获组** `(前缀)(原文)(后缀)` 且全页**只命中一次**；原文放 `default`；能用 `tag` 简写就用 `tag`。拼接区块可能把 h1/引导语换成了别的 class，先 `grep` 成品 HTML 再定。
- `form.selector` 选成品里真正用于询盘的 `<form>` 上稳定唯一的 `name=` / `id=` 片段；如果拼进了多个表单（订阅、搜索、询盘），**不要选错**；`fields` 写输入框真实 `name`（没有的留空串）。
- `articles.list_wrap` 是列表容器**开标签原文**；`detail_template` 选一篇示例文章页（不会原样输出）；卡片结构非 Webflow 默认时补 `card_link/card_title/card_date/card_img_class`。
- 联系方式 `contact.replace`：正则 → `{email}` / `{phone}` / `{phone_digits}`；拼接区块里可能有多处示例邮箱/电话，正则要能覆盖全部。
- 主题色：在成品最终合并的 CSS 里找实际控制主色的变量（可能来自底座，也可能来自换进来的区块）填 `theme.map`；多套变量冲突时优先当前生效的那一个，没有就省略。
- 产品/商城模板：`products` 段必填 `list_page/list_wrap/insert_before/detail_base/detail_anchor/output_pattern`，有 `category_*` 再补 `category_template` 与 `category_url_pattern`；首页没有现成产品容器就用 `data-site-render="products"` 注入板块。
- 成品里需要补样式时，写进 `app/templates/<id>/custom.css` 并在 `template.json` 里 `"custom_css": "custom.css"`（构建时自动注入每页 `<head>`），不改原始 HTML/CSS。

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
2. 改 h1 → 发布 → 前台只变这一处；**拼接进来的各区块样式与原有 JS 交互不丢、不错位**。
3. 新增 2 条 FAQ → 发布 → 指定页出现 FAQ 折叠区 + `FAQPage` JSON-LD。
4. 新增已发布文章 → 列表页出新卡片、详情页可访问、含 `Article` JSON-LD 与 canonical；草稿不出现。
5. 联系页提交 → 后台「询盘管理」出现记录（且不是点到订阅/搜索表单）。
6. 改主题色/电话/邮箱 → 发布 → 全站生效，拼接区块内的示例联系方式也被替换干净。
7. 产品（模板有商城时）：新建产品带图 → 发布 → 列表出现卡片、详情页可访问、含 `Product` JSON-LD；停用产品不出页面。
8. `sitemap.xml` / `robots.txt` / `llms.txt` 正常；源码无 `nb-*.js` 残留、无 `[object Object]`、无模板演示域名硬编码。

### Step 5 回复格式
简短报告：模板 id、页面/文章/产品/分类/FAQ 数量、验收每项 PASS/FAIL、遗留问题（缺字段、拼接区块资源/冲突、需用户补的图/文案）、下一步建议。不要贴大段代码。

---

## 3. 常见问题自动处理
- 槽位替换不中：先在成品 HTML 里 `grep` 验证正则能命中且只有 1 处；不行就改用更稳的标签锚点，或输出前 200 字让人工确认。
- 联系表单找不到 / 有多个：把 `form.page/selector` 空着并在报告里列各 `<form>` 所在文件与 `name/id`，让用户确认哪个接询盘。
- 成品没有 blog / FAQ：`articles` / `faq` 整段省略，不要为了凑功能往成品里塞页面。
- 成品带商城商城页名不同（`shop_shop-all.html`、`category_*.html`、`product_*.html`）：`list_page` 填商店列表页，`detail_base` 填任一产品页（或 `pricing.html`）；`detail_anchor` 用该页 `<main` 或主要 `<div class="...">` 开标签；`output_pattern` 用成品原有 `product-{slug}.html` 保持一致。
- 页面用了自定义渲染容器：在 HTML 里放 `<div data-site-render="products|customers|faqs|articles|categories|socials" data-site-src="products" data-site-limit="6" data-site-cat="" data-site-recommend="1">`，运行时自动拉 `/api/public/*` 渲染（详见文档 6.2）。
- 纯静态部署（前台与后台不同域）：在站点 `config.json` 填 `siteApiBase` 指向后台域名（如 `https://cms.example.com`），构建时自动注入 `window.__SITE_API`，询盘/统计/动态渲染会走后台接口；后台 `allowedOrigins` 或 `siteUrl` 主机自动放行。
