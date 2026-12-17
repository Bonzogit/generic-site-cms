---
name: generic-site-builder
description: 通用模板建站系统（GitHub Bonzogit/generic-site-cms）的模板集成与开站技能。仅在「前端已定稿、要把模板接后台 / 用模板库模板开新独立站 / 模板结构改版后回归说明书 / 部署排错通用系统」时使用：镜像模板、生成校验 template.json、预检构建、服务器克隆实例、接域名验收。只改文案/文章/FAQ/颜色不用它（去后台改）；前端结构没定稿前只用它镜像模板、不接后台。
---

# 通用模板建站 · 模板集成与开站

你（AI）要用三个东西完成一次「模板 → 可管理的独立站」：**GitHub 上的通用后台代码**、**用户的模板库**、**目标 Linux 服务器**。本技能把三者串成一条可重复的流水线，不依赖任何写死的域名、端口或旧会话记忆。

## 0. 先认识三块拼图

| 拼图 | 在哪 | 怎么用 |
|---|---|---|
| 后台代码 | GitHub `Bonzogit/generic-site-cms`（`app/` 后台+构建器+示例模板，`cs/` 智能客服） | `git clone` 当工作副本与部署源；prompt 里用户也可给别的仓库地址 |
| 模板库 | `skill/library.json` 的 `catalog_url` / `demo_url_pattern` | 目录页 `/templates/`，演示站 `/demo/<slug>/`；直连失败用 `origin`+`host_header` |
| 目标服务器 | 用户提示词里给的 SSH（`user@host`，需 sudo） | 已有实例由脚本自动发现；不要假设任何域名/端口 |

本技能脚本在 `skill/scripts/`：如果本技能是从 WorkBuddy 技能目录加载的，脚本就在技能目录的 `scripts/` 下；如果是在仓库里，则是 `repo/skill/scripts/`。**在任何情况下都先把仓库 `git clone` 到工作目录**（`app/`、`cs/` 是部署源，`skill/` 是脚本与文档），下文命令均以仓库根目录为当前目录执行。

- `fetch_template.py`：从模板库镜像演示站到 `app/templates/<id>/source/`
- `validate_template.py`：校验 `template.json` 与源码是否自洽
- `new_site.py`：在服务器上从仓库克隆出一个新站实例（自动分配端口、建库、起服务、生成 nginx、首次构建）
- `seo_geo_audit.py`：SEO/GEO 25 项体检评分（标题/描述/canonical/H1/alt/JSON-LD/OG/死链/sitemap/SSR/HTTPS/速度 + llms/FAQ/实体 schema/爬虫/GEO 属性/站长验证），供 SEO/GEO 阶段打分和出优化清单

## 0.5 什么时候用、什么时候不用（开工前先过这道门）

先回答三个问题，再决定用不用、从哪一步开始：
1. 前端定稿了吗？（页面结构、表单字段、页面文件名还会不会再改）
2. 改的是「骨架」还是「肉」？（版式/结构/字段=骨架；文案/文章/FAQ/颜色/SEO=肉）
3. 要做的是开新站、接新模板、改版回归，还是日常更新？

| 你现在的处境 | 用不用本技能 | 从哪开始 / 做什么 |
|---|---|---|
| 刚选好模板、下载了，还没改前端 | 只用「镜像」这一步 | 只跑 Step 2 的 fetch_template.py 把模板落到 source/，然后停，交给用户去纯静态改前端 |
| 前端已定稿，要接后台 / 开新站 | 用全流程 | 从 Step 3 开始：写 template.json → 校验 → 预检构建 → 建站 → 验收 |
| 前端定稿后又要小改（换图、改字、调色） | 用，但只做回归 | 改 source/ → 更新 template.json → validate → 预检构建 → 重建 |
| 集成完成、上线前后，要配 SEO/GEO、做收录体检 | 用「SEO/GEO 阶段」 | 先跑 `scripts/seo_geo_audit.py` 出基线分，只改后台数据/设置与内容，不改模板结构；标准与达标线见 `references/seo-geo.md` 第 8 节（提示词见 `references/prompts.md` 第 6、7 段） |
| 只改文章、FAQ、页面文案、主题色、SEO、联系方式 | 不用 | 登录后台对应菜单改，保存并发布 |
| 线上站排错、把站点换一套模板 | 用排错/换模板段落 | 先备份；换模板先走 Step 2–4，再改该实例 template_id 重新构建 |
| 模板库之外的全新设计稿 | 不直接用 | 先把设计稿做成静态 HTML/CSS 模板，再按 Step 3 写说明书 |

**阶段门（Gate）**：Step 2 镜像完成后、Step 3 开始前，必须确认一句话——「前端定稿了吗？结构还会不会再改？」
- 没定稿：**停**。只交付镜像好的 source/，明确告诉用户「模板已镜像，等你把前端改完定稿，再回来写 template.json 和建站」；不要提前生成说明书或建站。
- 已定稿：继续 Step 3。之后用户若再改前端结构，必须回到本技能重做 Step 3–4（更新说明书 + 校验 + 预检），不能只改前端就发布。

**不该用却用了的典型表现**：模板刚下载就急着写 template.json 建站；前端改版后说明书没跟着更新；用户只是想换张首页图、改篇文章也被拉来跑全流程。

## 1. 开工前只问用户这 5 件事（其余自己定）

1. 模板：模板库链接（如 `.../demo/xxx-website-template/`）或模板名/截图；模板库里没给链接就先取目录页按名字搜 `/demo/<slug>/`。
2. 新站短名 `id`（小写英文，如 `nova`）、站点名称。
3. 前台域名、后台域名（没有后台域名可留空，后台走前台域名的 `/` ？不，建议给一个，如 `cms4.主域名`）。
4. 服务器 SSH（如用户没给，问一次；不要猜）。
5. 仓库地址：默认 `https://github.com/Bonzogit/generic-site-cms`。

能自己判断的（主题色、站点描述、端口、目录）一律按脚本默认，不追问。

## 2. 标准流程（按顺序做，每步有验收点）

**Step 1 拿代码 + 读环境**
- 工作目录 `git clone <repo>`（已 clone 就 `git pull`），通读 `README.md` 与 `skill/references/template-integration.md`、`skill/references/deploy.md`。
- 先读 `skill/library.json`。模板库直连不通是常态，直接带 `--origin` + `--host`。

**Step 2 拉模板（验收：输出 `ok: true`、`pages>0`）** — 这一步可以单独使用：用户只是要把模板下载下来自己改前端时，做完这步就停，等前端定稿再来做 Step 3。
```bash
python3 skill/scripts/fetch_template.py \
  --url https://templates.nbshunyikeji.com/demo/<slug>/ \
  --out app/templates/<id>/source \
  --origin https://110.40.226.206 --host templates.nbshunyikeji.com
```
- 如果目录页里找不到 slug：`curl` 目录页 grep `template-card-link` 或让用户直接给演示链接。
- 模板自带 `/nb-*.js` 会被脚本自动剥掉；外部 CDN 资源落到 `source/_cdn/`。若 `failed_total>0`，看 `failed` 列表，把 404 的删掉/替换，直到 0。

**Step 3 写 `template.json`（模板说明书）** — 前提：通过 0.5 的阶段门，前端结构已定稿。
- 以 `app/templates/aeline/template.json` 为样例，读 `source/` 源码生成 `app/templates/<id>/template.json`，字段规则见 `references/template-integration.md`。
- 硬性要求：`id` 与目录名一致；`pages[].slots[].regex` 用 `(前缀)(旧内容)(后缀)` 三段式、只命中一次；`articles.list_page/detail_template/output_pattern` 指向真实存在的页面；`form.selector/fields` 对得上真实表单；`faq.page/insert_before` 锚点存在；`theme.map` 用模板 CSS 里真实存在的变量名；`widgets` 固定 `/ai-cs/cs-widget.js` 与 `/site-runtime.js`。
- 跑校验直到 `ok: true`：
```bash
python3 skill/scripts/validate_template.py --dir app/templates/<id>
```
- 校验只是静态检查。**必须**再做 Step 4 的真实构建，看页面有没有被槽位正则撑坏。

**Step 4 预检构建（在服务器上，不新建实例、不影响线上）**
把模板目录同步到服务器已有实例的模板目录（用 `scp -r` 或 `tar | ssh`），然后：
```bash
GENERIC_TEMPLATE=<id> GENERIC_SITE_ROOT=/tmp/preview-<id> \
  python3 /opt/generic-cms/build.py
```
- 检查 `/tmp/preview-<id>/index.html`、`blog.html`、`post_*.html`、联系页、FAQ：标题/样式/图片/表单是否正常，槽位替换是否撑破布局。
- 预览里的 canonical 还会指向旧站，这是正常的；不要用这个目录对外。失败就改 `template.json` 再构建，**不要跳过这步**。

**Step 5 推模板到仓库（让服务器能拉到）**
- 把 `app/templates/<id>/`（`template.json` + `source/`）提交到仓库并 push（用户给仓库地址和写权限；没权限就把模板目录单独 tar 给服务器 `--template-dir`，并提醒用户后续提交）。
- 这一步是「联通 GitHub」的关键：模板进仓库，任何 AI 下次 clone 就能直接建站。

**Step 6 在服务器上建站**
```bash
# 服务器上准备/更新仓库副本
sudo git clone https://github.com/Bonzogit/generic-site-cms /opt/generic-site-cms 2>/dev/null || sudo git -C /opt/generic-site-cms pull
# 先看计划（不会改任何东西）
sudo python3 /opt/generic-site-cms/skill/scripts/new_site.py --repo /opt/generic-site-cms \
  --id <id> --name "<站点名>" --domain <前台域名> --admin-domain <后台域名> \
  --template <id> --server-ip <服务器公网IP> --dry-run
# 确认端口/目录不冲突后正式执行（可把模板目录用 --template-dir 指向服务器上的临时目录）
sudo python3 /opt/generic-site-cms/skill/scripts/new_site.py ... 
```
- 脚本会顺延已有实例的端口、克隆代码与客服、复制数据库并清空业务数据、写入 `template_id/site_url/site_name/staging_mode=1`、生成 systemd 与 nginx、首次构建。输出 JSON 里 `build_ok` 必须为 `true`，`dns_records`、`caddy_snippet` 直接拿来做下一步。
- 全新服务器（`/opt/generic-cms*` 不存在）脚本会拒绝：按 `references/deploy.md` 的「全新服务器」先装第一套，再回来跑本步。

**Step 7 接域名**
- 把 `caddy_snippet` 追加进 Caddyfile 并重载（或建站时传 `--caddyfile <路径> --caddy-reload-cmd "<重载命令>"` 自动做）。
- DNS：在用户的 DNS 服务商按 `dns_records` 加 A 记录（指向服务器 IP；Cloudflare 选「仅 DNS」灰云，保持和现有站点一致）。
- 生效后用 `curl -sI https://<前台域名>/` 验证 200。

**Step 8 验收 + 交付**
- 按 `references/template-integration.md` 末尾「九项验收」逐条验；重点：表单能提交进后台询盘、FAQ 上首页、客服挂件能开、staging 开关生效与关闭、联系方式无示例残留。
- 交付话术：后台地址/账号（密码单独发）、建议改密、通知邮箱改真实、**上线前把 `staging_mode` 改 0 重新发布**、备份位置。

## 3. 红线

- 不碰老官网与别人已经上线的实例目录/服务/端口；新站永远是新增目录 + 新端口 + 新静态目录。
- 不编造事实：端口、路径、域名一律来自服务器探测或用户输入；模板里的示例邮箱/电话必须靠 `contact.replace` + 后台设置替换掉。
- 不跳过 Step 4 与 Step 8；`validate ok` 只代表 JSON 自洽，不代表页面没坏。
- 不在公开仓库里写任何真实密码/令牌（仓库里的测试脚本用环境变量读密码）。

## 4. 常用追加需求怎么处理

- **只改现有站内容**：不用本流程，登录对应后台（或用 `/etc/generic-sites/*.json` 找实例端口），改数据 → 点发布。只有动了模板结构/槽位才回来做 Step 3–4 回归。
- **换模板到已有站**：别直接覆盖线上模板。先按 Step 2–4 在仓库里加新模板并预检，再决定是新开一站还是改该实例 `settings.template_id` 后重建（先备份数据库与静态目录）。
- **模板库目录页改版**：用 `library.json` 的 `catalog_url` 取 HTML，找 `class="template-card-link"` 的 `href="/demo/..."` 与卡片名称；找不到就退回让用户给演示站链接。
