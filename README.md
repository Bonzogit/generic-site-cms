# Generic Template CMS v2

配置驱动的通用模板建站后台：一套 Node + SQLite 后台，前端由 `templates/<id>/` 的静态模板 + `template.json` 契约决定；改内容、录询盘、看统计、发布静态站，全程不写站点硬编码。

- 后台：Express + better-sqlite3 + JWT，单页管理界面
- 构建：`build.py`（纯标准库）把模板 + 数据库内容渲染成完整静态站
- 前台增强：`assets/site-runtime.js` 负责访问统计、询盘表单、WhatsApp/Cookie 浮层
- 模板契约：见 [docs/TEMPLATE_INTEGRATION.md](docs/TEMPLATE_INTEGRATION.md)
- 把选好的前端接后台（给 AI 的对接提示词与操作手册）：见 [docs/ONBOARDING_PROMPT.md](docs/ONBOARDING_PROMPT.md)
- 部署与全部配置项：见 [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)

## 快速开始

```bash
cd app
npm install --omit=dev
cp config.example.json config.json   # 修改 jwtSecret / internalSecret（>=32 位随机串）
# Linux/macOS:
CMS_CONFIG=$PWD/config.json ADMIN_PASSWORD='强密码' node server.js
# Windows（Git Bash）:
CMS_CONFIG="$(pwd -W)/config.json" ADMIN_PASSWORD='强密码' node server.js
```

打开 `http://127.0.0.1:18900`，登录后在「用户与账号」「官网外观」等页面配置即可；新库默认自带示例模板 `aeline`，可在「外观/设置」里把 `template_id` 指向 `app/templates/` 下任一模板目录。

## 功能一览

- 账号与权限：`admin`（全部）/ `editor`（文章、页面文案、FAQ、媒体）/ `agent`（智能客服、询盘），登录失败 5 次锁 15 分钟，全部写操作记审计日志
- 内容：文章（草稿/已发布/定时/仅 AI 可见、自动 slug、SEO/GEO 自动提炼、预览）、FAQ（排序/批量导入）、页面文案槽位；**B2B 产品管理**（名称/分类/子分类/品牌/型号/SKU/价格/MOQ/图库/PDF/视频/卖点/规格参数/应用/认证/定制/标签/推荐/排序/状态/SEO，搜索筛选 + 批量操作 + 复制 + 图片上传）、**产品分类**、**客户案例**、**页面内容**（任意页面/覆盖模板页，7 种类型预设）、**询盘漏斗**（新询盘/已读/已回复/已报价/已成交/已丢单 + 优先级 + 负责人 + 跟进时间 + 丢单原因 + 产品询价字段 + 跟进记录）、**国内外 23+ 社媒平台 + 自定义平台**
- 获客：公开询盘接口（蜜罐 + 时间戳防重放 + 频率限制）、CSV 导出、跟进备注与下次跟进时间、邮件通知/自动回复（SMTP）、邮件订阅
- 统计：JS 埋点采集访问（来源渠道/搜索/AI/社媒识别）、仪表盘、近 N 天报表、热页与询盘转化
- SEO：页面 SEO 字段、`sitemap.xml`、`robots.txt`、`llms.txt` / `llms-full.txt`、IndexNow、百度推送、AI 爬虫可达性自检、可选 access log 抓取监测
- 发布：一键重建静态站（`build.py` 或自定义 `buildCommand`），可选 `publishHook` 做同步/清缓存；定时文章自动上线
- 可选模块：智能客服（`cs/`，独立 Node 服务，**无 AI、纯本地知识库检索**，后台 `csBaseUrl` 配置后启用；未配置时后台与前台都自动隐藏/关闭）、产品页（模板 `products`）、多语言（本期不内置）

## 发布方式：改完自动生效的静动态分离方案

本后台分两条通道：

1. **前台静态站**（`siteRoot`）：由 `build.py` 生成 HTML/CSS/JS。文章（已发布/定时到期）、页面文案槽位、页面 SEO、FAQ、主题色、联系方式、sitemap/robots/llms.txt、`site-runtime.js` 注入 —— 这些**都在发布时写入静态文件**。文章有 `scheduled` 状态（`publish_at` 到点自动转已发布并重建），定时任务每 60 秒检查一次。
2. **实时接口**（反代到后台 Node 服务）：`/api/track`、`/api/inquiry`、`/api/subscribe`、`/api/site-config`、`/site-runtime.js`、`/cms-uploads/*` —— 这些**不走静态文件，由后台实时响应**，所以访客提交询盘/订阅/统计不需重新发布。

反代规则（Nginx 示例，Caddy 同理）：

```nginx
server {
  server_name example.com www.example.com;
  root /var/www/example.com;          # = config.json 的 siteRoot

  # 实时接口先于静态
  location ~ ^/(api/(track|inquiry|subscribe|site-config)|site-runtime\.js$|cms-uploads/) {
    proxy_pass http://127.0.0.1:18900;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  }
  # 后台管理（建议单独子域或限制 IP）
  location /admin/ {
    proxy_pass http://127.0.0.1:18900/;
  }
  location / { try_files $uri $uri/ /index.html; }
}
```

**修改后何时生效一览**

| 后台改了什么 | 立即生效（不需发布） | 需点「一键发布」 |
|---|---|---|
| 页面上记录访问统计、提交询盘、订阅 | ✅ 实时接口写入 DB | — |
| 改网站名称/电话/邮箱/WhatsApp/Cookie 提示（前台浮层与表单） | ✅ `/api/site-config` 实时读 | 静态页里的联系方式仍要发布才更新（由 `contact.replace` 替换进去） |
| 改文章、页面文案、FAQ、SEO、主题色、全站脚本注入、staging | — | ✅ 写入静态文件 |
| 上传图片 | ✅ 立即可由 `/cms-uploads/xx` 访问 | ✅ 旧静态页引用需发布 |
| 开/关智能客服、站点配置、账号/权限、备份 | 后台即时 | — |

> 想把「改文章/文案」也做到不发布即生效，就把前台改成读取页面 JSON（模板里写占位符，构建器输出 `.json`，运行时拉取）—— 这是 v3 方向，当前 v2 选择「静态构建 + 实时捕获」兼顾 SEO 与速度。

## 智能客服（`cs/`，无 AI 版）

`cs/` 是独立运行的客服服务（Express + better-sqlite3 + 自带管理后台 + 官网挂件脚本），**不调用任何 AI 接口**：
回复来自本地知识库检索（FAQ / 文章 / 后台手工录入），高置信直接回答、中置信给候选澄清、低置信兜底转人工，未命中的问题会在后台记录待补充。
`ai-core.js` 里虽然保留了外部模型调用代码，但 `config.json` 的 `aiEnabled` 默认为 `false`，不改成 `true` 就不会触发。

```bash
cd cs
npm install --omit=dev
# 首次启动前写 cs/data/config.json（字段说明见 docs/DEPLOYMENT.md「智能客服服务」）
node server.js
```

最小 `cs/data/config.json`：

```json
{
  "port": 18911,
  "host": "127.0.0.1",
  "adminPassword": "改成强密码",
  "siteName": "站点名 · 智能客服",
  "contactEmail": "sales@example.com",
  "cmsApiBase": "http://127.0.0.1:18950",
  "cmsJwtSecret": "与 CMS config.json 的 jwtSecret 相同",
  "cmsInternalSecret": "与 CMS config.json 的 internalSecret 相同",
  "cmsDbPath": "/opt/generic-cms-v2/data/cms.db"
}
```

然后在站点 `config.json` 里填 `csBaseUrl`（如 `http://127.0.0.1:18911`）、`csAdminFile`（`cs/public/index.html` 的绝对路径）、`csStatsDb`（`cs/data/cs.db` 的绝对路径），重启 CMS 即可：
后台出现「客户服务 → 智能客服」，发布时 FAQ 与已发布文章自动同步进知识库；前台页面通过 `template.json` 的 `widgets.chat_script`（`/ai-cs/cs-widget.js`）注入挂件，`/ai-cs/*` 反代到客服端口（去掉 `/ai-cs` 前缀）。

## 自测

```bash
python tests/test_v2.py          # 85 项端到端断言：真实起服务 + 登录 + CRUD + 发布 + 预览 + 询盘 + 统计 + 上传 + 备份 + 静态源码卫生检查
python tests/test_v2.py --keep   # 保留临时站点目录便于人工检查
```

## 目录

```
app/          # 可直接运行的后台服务与构建器
scripts/      # new_site.py：一键生成新站点的 config/目录/systemd 单元
tests/        # 端到端自测
docs/         # 模板契约、部署文档
```

## 仓库结构

```
app/       # 后台服务 + 静态构建器 + 单页管理界面 + 示例模板（aeline）
docs/      # TEMPLATE_INTEGRATION.md（模板契约 v2 / B2B 模块 / 删除清单）、ONBOARDING_PROMPT.md（AI 对接提示词）、DEPLOYMENT.md（配置项与部署）
scripts/   # new_site.py：生成新站点 config.json + 目录 + systemd 单元
tests/     # test_v2.py：端到端自测（112 项断言）
skill/     # 模板集成与开站技能脚本（fetch_template / validate_template / new_site / seo_geo_audit）
cs/        # 可选智能客服服务（独立 Node 服务，无 AI，本地知识库检索；后台 `csBaseUrl` 配置后启用）
SKILL.md   # 给 AI 的开站技能说明
```

> 本仓库 v2 基于 `jiwai-cms2` 通用化重写：去掉全部站点硬编码，新增 B2B 产品/分类/客户案例/页面内容/社媒 23+ 平台/询盘漏斗/任意页面管理与动态集合渲染；模板库接入与「不用就删」清单见 `docs/TEMPLATE_INTEGRATION.md` 第 6 节。
