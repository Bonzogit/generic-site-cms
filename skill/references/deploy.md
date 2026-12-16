# 部署参考：服务器上怎么跑、怎么加站、怎么回滚

## 1. 一个实例长什么样（一盘一实例）

```
/opt/generic-cms-<id>/          后台程序 + build.py + templates/<模板> + data/cms.db
/opt/generic-cs-<id>/           独立智能客服（data/config.json、data/cs.db）
/var/www/<domain>/              静态站点输出（发布时重建，保留 cms-uploads/）
systemd: generic-cms-<id>.service  generic-cs-<id>.service
nginx:   /etc/nginx/conf.d/<id>-origin.conf（监听 172.23.0.1:<nginx_port>）
Caddy/其他反代：前台域名 → nginx_port；后台域名 → cms_port
/etc/generic-sites/<id>.json    实例登记（端口、域名、路径、客服密码）
```
（首个实例通常叫 `generic-cms` / `generic-cs`，没有 `-<id>` 后缀；脚本会自动发现它。）

- 后台端口 `cms_port`、客服端口 `cs_port`、nginx 入口端口 `nginx_port` 每个实例各不相同，由 `new_site.py` 自动顺延。
- 数据库是 SQLite（`data/cms.db`），备份在 `data/backups/`（后台「备份恢复」也会写这里）。
- 客服配置 `data/config.json`：`port`、`adminPassword`、`siteName`、`cmsApiBase`、`cmsJwtSecret`、`cmsInternalSecret`、AI 网关 `aiProxyUrl/aiProxyToken`。JWT/内部密钥两边必须一致（默认值即可）。

## 2. 在一台已有实例的服务器上加新站

前提：服务器已有至少一个 `/opt/generic-cms*` 实例；能 sudo；已有 nginx、node、python3。

```bash
# 1) 服务器上准备仓库副本（公开仓库可直接 clone；更新用 pull）
sudo git clone https://github.com/Bonzogit/generic-site-cms /opt/generic-site-cms 2>/dev/null || sudo git -C /opt/generic-site-cms pull

# 2) 模板必须在 /opt/generic-site-cms/app/templates/<id>/ 里（template.json + source/），
#    或者用 --template-dir 指向服务器上的临时目录
#    可先干跑看分配：
sudo python3 /opt/generic-site-cms/skill/scripts/new_site.py --repo /opt/generic-site-cms \
  --id nova --name "Nova 出海咨询" --domain nova.example.com --admin-domain cms4.example.com \
  --template nova --server-ip <服务器公网IP> --dry-run

# 3) 正式执行（可选直接追加 Caddy 并重载）
sudo python3 /opt/generic-site-cms/skill/scripts/new_site.py --repo /opt/generic-site-cms \
  --id nova --name "Nova 出海咨询" --domain nova.example.com --admin-domain cms4.example.com \
  --template nova --server-ip <服务器公网IP>
```

脚本输出 JSON 重点字段：`cms_port/cs_port/nginx_port`、`cs_password`（客服后台 admin 密码，后台管理员沿用源实例 admin 密码）、`dns_records`（要加的 A 记录）、`caddy_snippet`（粘贴到反代配置）、`built_html`（生成页面数）、`build_ok`。

### DNS 与反代
- DNS：按 `dns_records` 在 DNS 服务商加 A 记录；Cloudflare 选「仅 DNS」（灰云），与已有站点保持一致。
- 反代（Caddy 示例，追加到 Caddyfile 末尾后重载）：
```
nova.example.com {
    encode zstd gzip
    reverse_proxy 172.23.0.1:<nginx_port>
}
cms4.example.com {
    encode zstd gzip
    reverse_proxy 172.23.0.1:<cms_port>
}
```
重载命令取决于 Caddy 跑法：Docker 容器常见 `docker exec <容器名> caddy reload --config /etc/caddy/Caddyfile`（容器内路径以实际挂载为准），或 `systemctl reload caddy`。

## 3. 全新服务器（第一次部署）

目标：Ubuntu 22.04/24.04，准备一个主域名（已托管 DNS，可加二级域名 A 记录），服务器公网 IP 已知。以下由 AI 执行、每一步验证。

1. 基础环境：Node.js 20+、Python 3.10+、nginx、git、sqlite3 模块（Python 自带）、`npm`。若用 Caddy 做 443 反代，另行安装并占用 80/443。
2. 取代码：`git clone https://github.com/Bonzogit/generic-site-cms /opt/generic-site-cms`。
3. 建首个实例目录：
   - `/opt/generic-cms`：复制 `app/`；`cd /opt/generic-cms && npm ci --omit=dev`
   - `/opt/generic-cs`：复制 `cs/`；`cd /opt/generic-cs && npm install --omit=dev`
   - 准备模板：`templates/<id>/`（示例模板 `aeline` 已在 `app/templates/`；新模板按本技能流程生成后放进来）
4. 初始化数据库：在 `/opt/generic-cms` 同目录临时执行一次 `node -e` 或先建空库再跑 `schema.sql`，然后**必须创建管理员**：
   ```bash
   cd /opt/generic-cms
   node - <<'JS'
   const Database=require('better-sqlite3'), bcrypt=require('bcryptjs'), fs=require('fs');
   const db=new Database('/opt/generic-cms/data/cms.db');
   db.exec(fs.readFileSync('/opt/generic-cms/schema.sql','utf8'));
   db.prepare("INSERT INTO users(username,password_hash,display_name,role) VALUES(?,?,?,?)")
     .run('admin', bcrypt.hashSync(process.env.ADMIN_PW,10), '管理员', 'admin');
   // 初始设置（按需改）：template_id / site_url / site_name / staging_mode=1
   JS
   ```
   也可以从一份已有实例的 `cms.db` 用 Python `sqlite3` 的 `backup()` 克隆（`new_site.py` 就是这么干的），再清空并飞改对应表。
5. 启动项：照 `new_site.py` 生成的 systemd 单元写法，建 `generic-cms.service` 与 `generic-cs.service`（`WorkingDirectory`、`ExecStart=/usr/bin/node <目录>/server.js`、`Restart=always`）。
6. 客服配置：`/opt/generic-cs/data/config.json`（`port` 建议 `172.23.0.1` 可达的端口，默认 8895；`adminPassword`；`cmsApiBase=http://127.0.0.1:<cms_port>`；`aiProxyUrl/aiProxyToken` 向用户要或留空）。注意客服代码里监听地址为宿主机网桥 IP `172.23.0.1`（server.js 里的 `app.listen(PORT,'172.23.0.1')`），如果服务器没有这个网桥地址，改成 `0.0.0.0` 或机器实际内网 IP。
7. nginx：参考 `app/templates/aeline/template.json` 与本技能文档里的 aeline 结构写 `/etc/nginx/conf.d/origin.conf`：`listen <入口端口>`、`root /var/www/<域名>`、`/api/`→`127.0.0.1:<cms_port>`、`^~ /ai-cs/`→`<内网IP>:<cs_port>/`、`^~ /cms-uploads/` alias、静态缓存、`try_files $uri $uri/ =404`。
8. 首次构建：`python3 /opt/generic-cms/build.py`（可用 `GENERIC_SITE_ROOT=/tmp/preview` 先试）。
9. 接域名（DNS + 443 反代），再按「九项验收」走一遍。

## 4. 常用命令

```bash
# 看实例登记与端口
ls /etc/generic-sites/ && cat /etc/generic-sites/*.json
# 服务状态/重启
sudo systemctl status generic-cms-<id> generic-cs-<id> --no-pager
sudo systemctl restart generic-cms-<id> generic-cs-<id>
# 手动重建（后台发布失败时）
cd /opt/generic-cms-<id> && sudo python3 build.py
# 看日志
sudo journalctl -u generic-cms-<id> -n 80 --no-pager
sudo tail -n 60 /var/log/nginx/<id>.error.log
# nginx 改动后
sudo nginx -t && sudo systemctl reload nginx
# 测试（用实例自己的地址与管理员密码）
cd /opt/generic-cms-<id> && GENERIC_ADMIN_PASSWORD='<后台密码>' \
  TEST_API_BASE=http://127.0.0.1:<cms_port>/api TEST_SITE_BASE=https://<域名> \
  python3 tests/test_generic.py
# 开关测试屏蔽（1=屏蔽，0=放开收录）
sudo python3 - <<'PY'
import sqlite3
c=sqlite3.connect('/opt/generic-cms-<id>/data/cms.db')
c.execute("UPDATE settings SET value='0' WHERE key='staging_mode'"); c.commit()
PY
```

## 5. 回滚与止损

- 内容坏：后台「备份恢复」还原到改动前的备份，再点一次发布。
- 模板/说明书坏：改回上一版 → 重新构建；静态目录每次整体重建（保留 `cms-uploads/`），不要手工删。
- 新站不要了：`systemctl disable --now generic-cms-<id> generic-cs-<id>` → 删 nginx 对应 conf 并 reload → 删反代两段并重载 → 删 DNS 记录 → 删 `/opt/generic-cms-<id>`、`/opt/generic-cs-<id>`、`/var/www/<域名>`、`/etc/generic-sites/<id>.json`。
- 任何操作前确认命令里的目录、端口指向的是哪个实例，不要动正在服务其他客户的实例。

## 6. 排错速查

| 现象 | 多半原因 | 处理 |
|---|---|---|
| 首页 502/404 | 反代端口或 nginx 未 reload | 对 nginx 入口端口 `curl -H 'Host: <域名>' http://<nginx监听IP>:<nginx_port>/` |
| 后台能开、前台不更新 | 没发布 / 发布失败 | 看 `journalctl -u generic-cms-<id>`；手动 `python3 build.py` |
| 发布报“正在发布” | 上一次构建未结束 | 等几秒再试 |
| 表单提交失败 | `/api/` 反代没指向新 cms_port，或字段映射错 | 查 nginx 与 `form.fields` |
| 客服按钮无窗 | 客服服务未起 / `cs_port` 不一致 | `systemctl status`、查 nginx `^~ /ai-cs/` 端口与 `config.json` |
| 主题色不生效 | `theme.map` 变量在模板 CSS 不存在 | 改 `theme.map` 指向真实变量 |
| 样式撑乱 | 槽位正则误伤 | 收窄正则 → 校验 → 重建 |
