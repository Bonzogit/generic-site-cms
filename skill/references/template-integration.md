# 模板集成参考：从模板库到可用模板

## 1. 模板库结构（来自 skill/library.json）

- 目录页：`https://templates.nbshunyikeji.com/templates/`，每张卡片形如
  `<a class="template-card-link" href="/demo/<slug>/"> ... 名称 ... </a>`。
- 演示站：`https://templates.nbshunyikeji.com/demo/<slug>/`，是导出的静态站：
  `index.html`、`about-us_*.html`、`services*.html`、`blog.html`、`blog_<标题>.html`、`contact-us_*.html`、`css/`、`js/`、`_cdn/<外部域名>/...`。
- 演示站会注入 `/nb-*.js`（去水印/鉴权脚本），镜像时由 `fetch_template.py` 剥掉。
- 域名被拦截或直连超时时走源站：`--origin https://110.40.226.206 --host templates.nbshunyikeji.com`（参数取自 `library.json`）。

## 2. 镜像模板

```bash
python3 skill/scripts/fetch_template.py --url <demo_url> --out app/templates/<id>/source \
  [--origin <origin> --host <host_header>]
```
验收：`ok=true`，`pages>=5`、`failed_total=0`；`source/` 下能看到 `index.html`、`css/`、`_cdn/`，页面里搜不到 `nb-` 脚本。

补图/补 logo：若模板缺图，按页面里的文件名补到 `_cdn/` 对应路径，或替换为本地可用图片；不要留外链死图。

## 3. 写 `template.json`（模板契约）

以 `app/templates/aeline/template.json` 为唯一样例。字段：

| 字段 | 含义 | 注意 |
|---|---|---|
| `id` / `name` / `version` | 模板标识、显示名 | `id` 必须等于目录名 |
| `site_url` | 默认站点地址 | 构建时会优先用数据库里的 `site_url` |
| `source` | 源码子目录 | 固定 `"source"` |
| `pages` | 页面与槽位清单 | 每项 `file/label/type/title/description/slots[]`；`slots[]` 含 `slot/label/default/regex` |
| `faq` | FAQ 插入方式 | `page/insert_before/heading/subheading` |
| `articles` | 文章列表与详情 | `list_page/detail_template/output_pattern/date_format`，`output_pattern` 必须含 `{slug}` |
| `form` | 联系表单映射 | `page/selector/fields{name,email,phone,message}`，页面里没有手机号字段就写 `""` |
| `contact` | 模板示例联系方式替换 | `replace: [[正则, 占位符], ...]`，占位符用 `{email}` `{phone}` `{phone_digits}` |
| `theme` | 主题变量映射 | `map: {theme_primary,theme_bg,theme_text,theme_accent}` → 模板 CSS 中真实存在的 `--变量` |
| `widgets` | 全局脚本 | `chat_script:"/ai-cs/cs-widget.js"`、`runtime_script:"/site-runtime.js"` |
| `static_pages` | 不进后台逐页编辑的页面 | 文件清单 |

### 槽位正则怎么写
三段式：`(<h1\b[^>]*>)([\s\S]*?)(</h1>)`，第 2 组是会被替换的内容。要求：
- 只匹配第一次出现、只框住文字本身，不要把父容器或相邻结构框进去；
- 引导语这类没有语义标签的文字，用「唯一锚点属性/class + 标签名」定位，如 aeline 用 `<div[^>]*hero-text=""[^>]*>([\s\S]*?)</div>`；
- 拿不准的页面先不放进 `pages`（放 `static_pages`），宁少勿错。

### 选页面的小技巧
- 首页 `index.html`；关于/服务/定价/联系页按文件名里最有代表性的那个（不要选带 `-2/-3` 的变体）；
- 文章详情样板挑一篇正文结构完整的 `blog_*.html`，列表页是 `blog.html`；
- 没有博客的模板：`articles.list_page` 也必须有，可指向首页并把卡片选择器留空（构建器对空列表容忍）；同时提醒用户该模板没有博客页，文章只能通过后台预览查看。

## 4. 静态校验

```bash
python3 skill/scripts/validate_template.py --dir app/templates/<id>
```
- 报错必须清零；警告（正则多次命中、主题变量找不到、表单缺字段）逐条判断：能修就修，确实不适用就在交付说明里写明原因。

## 5. 预检构建（必做）

在服务器上，借用已有实例的模板目录临时渲染：
```bash
# 把本地 app/templates/<id> 同步到 /opt/generic-cms/templates/<id> 后：
GENERIC_TEMPLATE=<id> GENERIC_SITE_ROOT=/tmp/preview-<id> python3 /opt/generic-cms/build.py
```
检查清单：首页首屏、至少 2 个内页、博客列表与文章详情、联系页表单、FAQ 区块；文字替换后布局不塌、图片都在、没有 JS 报错。

## 6. 新站九项验收

| # | 项 | 方法 | 通过标准 |
|---|---|---|---|
| 1 | 首页/内页 | 浏览器或 `curl -sI https://<域名>/` | 200，样式与图片正常 |
| 2 | 页面文案 | 后台改主标题 → 保存发布 | 前台对应位置变化，版式正常 |
| 3 | 文章 | 发布一篇测试文章 → 点卡片进详情 | 列表有卡片，详情标题/日期/正文正确 |
| 4 | FAQ | 新增问答/调序 → 发布 | 首页 FAQ 区块更新，源码有 FAQPage |
| 5 | 表单 | 联系页提交测试询盘 | 后台询盘管理收到，字段正确 |
| 6 | 主题/联系信息 | 改主色、邮箱、电话 → 发布 | 配色生效，无示例邮箱/电话残留 |
| 7 | 客服 | 点右下角发一句话 | 后台智能客服有该会话 |
| 8 | 统计 | 访问几个页面 → 后台访问统计 | 有当日访问与来源 |
| 9 | 屏蔽开关 | `staging_mode=1` 看源码，再改 0 发布 | 1 时有 noindex/robots 禁止；0 时消失 |

## 7. 数据库里与站点相关的设置（新站初始化时写）

| key | 示例 | 说明 |
|---|---|---|
| `template_id` | `nova` | 用哪套模板 |
| `site_url` | `https://nova.example.com` | 规范网址，写入 canonical/sitemap |
| `site_name` | `Nova 出海咨询` | 站名，写入 llms.txt 等 |
| `staging_mode` | `1` | 1=测试屏蔽，上线改 0 |
| `theme_primary` 等 | `#2453ff` | 后台「官网外观」可改，写入 `/css/theme.css` |
