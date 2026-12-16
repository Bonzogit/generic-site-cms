# Generic Site CMS · 模板驱动的 B2B 独立站后台

一套「**后台内核 + 模板契约 + 静态构建器**」的建站系统：后台负责内容（文章 / FAQ / 页面文案 / SEO / 主题 / 询盘 / 客服 / 统计 / 备份），模板只管长相，`build.py` 把两者拼成可部署的静态站。换一套模板 = 多写一份 `template.json`，后台完全复用。

配套 **AI 技能**在 `skill/`，根目录 [`SKILL.md`](SKILL.md) 是给任何 AI 的通用作业说明。

## 目录

```
app/                     后台与构建器（部署时复制到实例目录，如 /opt/generic-cms-<id>）
  server.js              Express 后台：认证/角色/文章/FAQ/页面文案/SEO/询盘/统计/客服代理/发布
  build.py               静态站构建器：槽位替换、SEO/OG/JSON-LD、FAQ、文章页、sitemap/robots/llms.txt
  public/index.html      管理后台单页
  assets/site-runtime.js 前台运行时：统计归因、WhatsApp/Cookie 挂件、表单校验与提交
  optimizer.js           图片优化
  schema.sql             SQLite 表结构
  templates/aeline/      完整示例模板（template.json + 208 个源码文件，可直接构建）
  tests/test_generic.py  端到端测试（13 组 84 项）
cs/                      独立智能客服（Node + SQLite，前台挂件 /ai-cs/cs-widget.js）
skill/                   给 AI 的通用技能
  SKILL.md               作业流程与验收
  library.json           模板库连接配置（目录页 / demo 规则 / 源站 IP）
  references/            template-integration.md · deploy.md · prompts.md
  scripts/               fetch_template.py · validate_template.py · new_site.py
```

## 后台能力一览

- 角色：`admin`（全部）/ `editor`（内容与发布）/ `agent`（询盘与客服）
- 内容：文章（草稿 / 定时 / 发布 / 仅 AI 可见 / 按模板预览）、FAQ（增删改排序、批量导入、FAQPage 结构化数据、同步客服知识库）、页面文案（槽位）、每页 SEO（标题/描述/封面/noindex）
- 外观与设置：主题色（CSS 变量注入）、联系方式全站替换、WhatsApp/Cookie 挂件、通知（SMTP/自动回复）、全站脚本注入、站长验证、测试屏蔽 `staging_mode`
- 获客与数据：询盘管理（跟进记录、负责人、导出）、访问统计（UTM/搜索/AI/社媒归因）、操作日志、备份恢复、一键发布

## 什么时候用它（给 AI 的判断）

本技能只解决「**前端定稿之后**」的事：把定稿的静态模板接后台、开新站、结构改版后的回归。不是所有需求都跑全流程：

| 处境 | 用不用 | 做什么 |
|---|---|---|
| 刚选好模板、还没改前端 | 只用镜像 | `fetch_template.py` 拉下来就停，去改前端 |
| 前端定稿，要接后台 / 开新站 | 用全流程 | `template.json` → 校验 → 预检 → `new_site.py` → 验收 |
| 定稿后小改（图/字/版式） | 只做回归 | 改 source → 更新说明书 → 校验 → 预检 → 重建 |
| 改文章、FAQ、文案、颜色、SEO、联系方式 | 不用 | 直接登录后台改，保存并发布 |
| 模板库之外的全新设计稿 | 不直接用 | 先做成静态 HTML/CSS 模板，再写说明书 |

**顺序铁律：前端定稿 → 写说明书 → 校验 → 预检 → 建站。** 前端结构一改，说明书必须跟着回归。

## 快速开始（给 AI 用）

1. 读 [`SKILL.md`](SKILL.md) 与 `skill/references/template-integration.md`、`deploy.md`。
2. 镜像模板：`python3 skill/scripts/fetch_template.py --url <demo_url> --out app/templates/<id>/source [--origin ... --host ...]`
3. 参照 `app/templates/aeline/template.json` 生成 `app/templates/<id>/template.json`，然后 `validate_template.py --dir app/templates/<id>` 到 `ok=true`。
4. 服务器上建站：`sudo python3 skill/scripts/new_site.py --repo <仓库路径> --id <id> --domain <域名> --admin-domain <后台域名> --template <id>`（先 `--dry-run`）。
5. 配 DNS / 反代，按 `references/template-integration.md` 的九项验收走一遍。

给 AI 可直接复制的提示词见 `skill/references/prompts.md`。

## 手动部署摘要（首个实例）

```bash
git clone https://github.com/Bonzogit/generic-site-cms /opt/generic-site-cms
sudo cp -a /opt/generic-site-cms/app /opt/generic-cms
cd /opt/generic-cms && npm ci --omit=dev
# 初始化 data/cms.db（schema.sql + 管理员账号）后：
sudo python3 /opt/generic-cms/build.py
```
后台服务：`node server.js`（systemd 托管），前台静态目录默认 `/var/www/<域名>`，由 `settings.site_url` 与构建器默认值决定。完整说明与排错见 `skill/references/deploy.md`。

## 测试

```bash
# 在实例目录下，针对一套已启动的实例（会写入测试数据，别对着客户生产站跑）
GENERIC_ADMIN_PASSWORD='<后台管理员密码>' TEST_API_BASE=http://127.0.0.1:<cms_port>/api \
  TEST_SITE_BASE=https://<域名> python3 tests/test_generic.py
```

说明：测试套件默认站点里已有 3 篇基线文章、4 条基线 FAQ。全新空站跑测试时，约 13 条依赖基线的断言会失败（其余 70+ 项通过），先手动发 3 篇文章、加 4 条 FAQ 再跑即可全绿。

## 注意

- 仓库不含任何数据库、上传文件、令牌与真实密码；`data/` 与 `node_modules/` 被 `.gitignore` 忽略。
- `new_site.py` 每个新站都是独立目录 + 独立端口 + 独立数据库；不会触碰已有实例。
- 模板库是用户自有资源，连接方式集中在 `skill/library.json`，换库只改这个文件。
