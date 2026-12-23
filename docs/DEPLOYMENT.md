# 部署与配置（Generic Template CMS v2）

## 1. 运行要求

- Node.js ≥ 18（本机验证 Node 22，服务器 Node 20 均可）
- Python ≥ 3.9（仅构建静态站用，纯标准库，无第三方依赖）
- 无需任何数据库服务：SQLite 文件即数据（better-sqlite3）

```bash
cd app
npm install --omit=dev        # 依赖：express / better-sqlite3 / bcryptjs / jsonwebtoken / multer / nodemailer
```

## 2. 配置优先级

**环境变量 > config.json（或 `CMS_CONFIG` 指定的文件）> 内置默认值。**

所有路径写相对路径时相对于 `app/` 目录解析（与 `config.js` 的 `ROOT` 一致）。
`config.json` 默认在 `app/config.json`；多站点部署时推荐每个站点一份配置，用环境变量 `CMS_CONFIG` 指向。

| config.json | 环境变量 | 默认 | 说明 |
|---|---|---|---|
| `port` | `PORT` | `18900` | 监听端口 |
| `host` | `HOST` | `0.0.0.0` | 监听地址（生产建议 `127.0.0.1` + 反代） |
| `dbPath` | `DB_PATH` | `data/cms.db` | SQLite 数据库 |
| `siteRoot` | `SITE_ROOT` | `site/` | 静态站输出目录（前台站点根目录） |
| `templatesDir` | `TEMPLATES_DIR` | `templates/` | 模板目录（含各模板子目录） |
| `uploadDir` | `UPLOAD_DIR` | `data/uploads/` | 上传原文件目录 |
| `uploadUrlPath` | `UPLOAD_URL_PATH` | `/cms-uploads` | 上传文件在前台的 URL 路径（构建时复制到 `siteRoot` 对应目录） |
| `backupDir` | `BACKUP_DIR` | `data/backups/` | 数据库备份目录（保留 20 份，20 小时无备份自动补一份） |
| `pythonBin` | `PYTHON_BIN` | `python3`（Win 默认 `python`） | 构建/预览用 Python |
| `buildCommand` | `BUILD_COMMAND` | 空 | 为空则执行内置 `build.py`；非空则 shell 执行自定义构建命令 |
| `publishHook` | `PUBLISH_HOOK` | 空 | 每次发布成功后执行的 shell 命令（rsync、CDN purge 等），失败只告警不影响发布结果 |
| `csBaseUrl` | `CS_BASE_URL` | 空 | 智能客服服务地址；为空则智能客服模块整体关闭 |
| `csAdminUrl` / `csAdminFile` | `CS_ADMIN_URL` / `CS_ADMIN_FILE` | 空 | 智能客服管理地址（重定向）或本地 SPA 文件（直接回发） |
| `csStatsDb` | `CS_STATS_DB` | 空 | 智能客服 SQLite（只读，用于仪表盘计数）；为空时仪表盘不显示客服卡片 |
| `jwtSecret` | `JWT_SECRET` | 无 | 后台登录 JWT 密钥，**必填且 ≥ 32 字符**，否则启动报错退出 |
| `internalSecret` | `CMS_INTERNAL_SECRET` | 空 | `/api/internal/cs-lead` 内部接口共享密钥（`x-cms-internal` 头） |
| `trustProxy` | `TRUST_PROXY` | 本机 + 172.23.x.x | `1`/`true` 信任代理；`0`/`false` 不信任；不填则默认信任回环与 docker 网桥网段 |
| `allowedOrigins` | `ALLOWED_ORIGINS` | `[]` | 额外 CORS 白名单（自动包含 `siteUrl`、`adminUrl` 及 www 互换） |
| `accessLogPath` | `ACCESS_LOG_PATH` | 空 | nginx/json access log 文件或目录（「收录与抓取监测」用） |
| `siteUrl` | `SITE_URL` | 空 | 默认站点网址（仅当数据库 `settings.site_url` 为空时兜底） |
| `adminUrl` | `ADMIN_URL` | 空 | 后台对外地址（仅用于 CORS 白名单） |
| `siteApiBase` | `SITE_API_BASE` | 空 | 纯静态部署时前台站点调用后台接口的地址（如 `https://cms.example.com`）；构建时注入 `window.__SITE_API`。留空则按同源 `/api` 调用（反代需把 `/api` 转给后台） |
| `serveSite` | `SERVE_SITE` | `false` | 仅本地/同机预览用：为 `true` 时在 `/preview/` 下直接托管 `siteRoot` 静态站（后台 `/` 不受影响；生产请保持 `false`，由反代托管静态站） |

首次启动（`users` 表为空）会自动创建管理员 `admin`：
- 设置了 `ADMIN_PASSWORD` 环境变量则用该密码；
- 否则生成 12 位随机密码并只在启动日志打印一次：`[init] 已创建默认管理员账号：admin / xxxx`。
登录后请立即在「用户与账号」里改密码。

## 3. 单站点最快启动

```bash
cd app
cp config.example.json config.json
# 修改 jwtSecret / internalSecret 为随机串（>=32 位），可执行：openssl rand -hex 32
npm install --omit=dev
ADMIN_PASSWORD='你的强密码' node server.js
# 浏览器打开 http://127.0.0.1:18900
```

进后台后建议顺序：
1. 「网站设置 → 官网外观」：填站点名称、描述、联系方式、主题色；
2. 「网站设置 → SEO 与 GEO」：填每页标题/描述（自动带模板默认值）；
3. 「页面文案」：改各页槽位；「常见问题」：录 FAQ；「文章」：写文章；
4. 点「一键发布」生成静态站到 `siteRoot`。

> `staging_mode`、`inject_head`、`inject_body`、各类 `*_verify`、`indexnow_key`、`baidu_push_token` 等运维敏感设置不允许通过普通 `PUT /api/settings` 修改（接口返回 403）。需要改 staging 等请直接操作数据库或部署脚本：
> `sqlite3 data/cms.db "UPDATE settings SET value='0' WHERE key='staging_mode'"`

## 4. 多站点（一套代码、每站独立数据/端口）

```bash
python3 scripts/new_site.py --id acme --port 18910 --site-url https://www.acme.example.com \
  --out /srv/generic-cms --site-root /var/www/acme.example.com --log-path /var/log/nginx --systemd
```

脚本生成 `/srv/generic-cms/acme/config.json`（含随机密钥，权限 600）、`data/` 目录，并把 systemd 模板单元写到该目录：
`cp /srv/generic-cms/acme/generic-cms@.service /etc/systemd/system/` → `systemctl enable --now generic-cms@acme`。
新增站点只需再跑一次脚本并 reload。

## 5. 反向代理

前台站点（`siteRoot`）与后台 API 必须同源才能让 `/api/track`、`/api/inquiry` 直接工作。两种常见拓扑：

### 拓扑 A：后台与前台同域（简单）

```nginx
server {
  listen 443 ssl http2;
  server_name www.example.com;
  root /srv/generic-cms/acme/site;     # = config.siteRoot
  index index.html;

  location /api/ { proxy_pass http://127.0.0.1:18910; proxy_set_header Host $host; proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for; proxy_set_header X-Forwarded-Proto $scheme; }
  location /ai-cs/uploads/ { proxy_pass http://127.0.0.1:18910; }
  location / { try_files $uri $uri.html $uri/ =404; }
  access_log /var/log/nginx/acme.access.log;
}
```

后台直接访问 `https://www.example.com/`（`public/index.html` 由 Express 提供，静态文件 location 找不到时会落到 `/`？注意上面 `location /` 只服务静态文件，后台 SPA 需单独域名或 `location = /admin` 等；推荐拓扑 B）。

### 拓扑 B：后台独立域名（推荐，接近现有生产用法）

```nginx
# 后台
server {
  listen 443 ssl http2;
  server_name cms.example.com;
  location / { proxy_pass http://127.0.0.1:18910; proxy_set_header Host $host; proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for; proxy_set_header X-Forwarded-Proto $scheme; }
}

# 前台
server {
  listen 443 ssl http2;
  server_name www.example.com;
  root /srv/generic-cms/acme/site;
  index index.html;
  location /api/ { proxy_pass http://127.0.0.1:18910; proxy_set_header Host $host; proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for; proxy_set_header X-Forwarded-Proto $scheme; }
  location /ai-cs/ { proxy_pass http://127.0.0.1:18911/; }  # 仅启用智能客服时：反代到客服服务端口，尾斜杠去掉 /ai-cs 前缀
  location / { try_files $uri $uri.html $uri/ =404; }
  access_log /var/log/nginx/acme.access.log;
}
```

- 后台 `settings.site_url` 填 `https://www.example.com`；`config.adminUrl` 可填 `https://cms.example.com`。
- 上传的图片在 `siteRoot/cms-uploads/` 下，前台 `/cms-uploads/...` 直接由 nginx 静态服务；构建会自动把 `uploadDir` 里有记录的文件保留/复制回来（删除媒体时会同步删 `siteRoot` 下副本）。
- 发布后需要清 CDN 缓存时，把命令写进 `publishHook`（如 `curl -s -X POST ...`），后台每次发布成功后自动执行。

## 5.1 智能客服服务（`cs/`，无 AI）

`cs/` 是独立 Node 服务（Express + better-sqlite3，自带管理后台与挂件），**纯本地知识库检索，不调用任何 AI**（`aiEnabled` 默认 `false`，不要改成 `true`）。
知识库来源：后台「知识库」手工录入 + CMS 发布时自动同步的 FAQ 与已发布文章；未命中的问题会记录在后台待补充。

```bash
cd cs && npm install --omit=dev
node server.js        # 读取 cs/data/config.json，首次启动无此文件会写入默认值（需先补密钥，见下）
```

`cs/data/config.json` 字段：

| 字段 | 必填 | 说明 |
|---|---|---|
| `port` / `host` | 否 | 默认 `8795` / `127.0.0.1`；本机联调保持 `127.0.0.1`，Docker/反代环境可改 `0.0.0.0` 或网桥地址 |
| `adminPassword` | 是 | 客服管理后台密码（首次启动会生成随机密码写入） |
| `siteName` / `contactEmail` | 是 | 挂件默认标题与兜底话术里的联系邮箱（也可在客服后台「设置」里改） |
| `cmsApiBase` | 是 | 站点 CMS 地址，如 `http://127.0.0.1:18950` |
| `cmsJwtSecret` / `cmsInternalSecret` | 是 | 必须与站点 CMS `config.json` 的 `jwtSecret` / `internalSecret` 一致；缺失会拒绝启动 |
| `cmsDbPath` | 是 | 站点 CMS 的 SQLite 路径（如 `/opt/generic-cms-v2/data/cms.db`），发布时同步文章用 |
| `aiEnabled` / `aiProxyUrl` / `aiProxyToken` / `aiApiUrl` / `aiApiKey` / `aiApiModel` | 否 | 默认关闭；保留给需要时启用外部模型，纯知识库模式无需填写 |

CMS 侧在站点 `config.json` 填：`csBaseUrl`（如 `http://127.0.0.1:18911`）、`csAdminFile`（`cs/public/index.html` 绝对路径）、`csStatsDb`（`cs/data/cs.db` 绝对路径），重启 CMS。
前台挂件：`template.json` 写 `"widgets": { "chat_script": "/ai-cs/cs-widget.js", "runtime_script": "/site-runtime.js" }`，构建时自动注入每页 `</body>` 前；`/ai-cs/*` 反代到客服服务端口（去掉 `/ai-cs` 前缀）。
挂件外观（标题/副标题/品牌首字/主色/位置/欢迎语/快捷问题）在客服后台配置，保存即生效。

## 6. 备份与恢复

- 后台「备份恢复」可立即备份 / 下载 / 恢复（恢复后进程自动退出，由 systemd `Restart=always` 或进程管理器拉起即生效）；
- 每 20 小时无备份会自动补一份（保留最近 20 份）；
- 备份只含数据库；图片目录（`uploadDir` + `siteRoot` 上传目录）请纳入服务器常规备份。
