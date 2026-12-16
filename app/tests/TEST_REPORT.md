# 通用模板建站系统 · 测试案例报告

- 运行时间：2026-12-16 18:xx（CST）
- 运行命令：`python3 /opt/generic-cms/tests/test_generic.py`
- 结果：**84 PASSED / 0 FAILED**（ALL TESTS PASSED ✅）
- 测试环境：`aeline.nbshunyikeji.com`（Nginx → 静态站点 + 反代 `/api` 与 `/ai-cs/`）、`cms3.nbshunyikeji.com`（generic-cms:18950）、generic-cs:8895（独立客服实例）

## 测试分组（13 组 / 84 项断言）

1. **模板契约**（6 项）：manifest 结构、源文件、详情模板、表单/FAQ/主题/文章契约、槽位正则。
2. **后台认证与角色**（10 项）：错误密码拒绝、管理员登录、`/api/me`、创建 editor/agent、editor 不能访问用户管理与敏感设置、可访问页面文案、agent 不能访问文章但可访问询盘与智能客服代理。
3. **站点构建与模板适配 · 复现原站点核心能力**（21 项）：首页标题/槽位/CSS 主题变量/FAQ 区块（4 条）/FAQPage+Organization JSON-LD/统计与客服挂件脚本/清除模板站 nb 脚本/canonical+og；博客列表 3 篇卡片及链接；关于页、联系页（form 适配 data-lead-form + 字段映射 + 联系邮箱替换）、pricing 静态页；sitemap/robots/llms.txt；文章详情页（标题/正文/日期替换，Article JSON-LD，canonical）；图片资源 200。
4. **页面文案 & SEO 编辑闭环**（6 项）：page-copy 种子 5 页、修改 h1 → 发布生效且 HTML 转义；页面 SEO 标题/描述生效、noindex 生效且移出 sitemap。
5. **主题色 / 联系方式 / 挂件 / 代码注入**（6 项）：后台设置 → 发布 → 前端 CSS 变量（`--base--blue`）、联系邮箱替换、site-config 挂件配置、全站脚本注入；恢复默认后清除。
6. **FAQ CRUD 与排序**（5 项）：新增 FAQ → 首页与 FAQPage 出现；排序接口置顶生效；删除恢复 4 条。
7. **文章草稿 / 预览 / 发布 / 删除**（7 项）：新建草稿不出现在列表且无静态页；带签名 token 预览按模板详情页渲染（noindex）；发布后生成列表卡片/详情页/进 sitemap 与 llms.txt；删除后清理。
8. **询盘闭环**（8 项）：前台同源 `/api/inquiry`（text/plain）提交成功；空提交 400；仅手机/微信可提交；入库列表；详情字段完整；添加跟进记录；状态/负责人/下次跟进时间保存；导出 CSV 包含记录。
9. **访问统计**（2 项）：`/api/track` 记录页面与来源（直连/Google 搜索/ChatGPT AI 来源），`/api/analytics` 返回汇总/趋势/页面/渠道（direct + search + ai）。
10. **审计日志 / 备份**（4 项）：操作日志记录写操作；创建备份、列表包含新备份、文件可下载。
11. **智能客服独立实例与挂件**（4 项）：`/ai-cs/cs-widget.js` 200；`/ai-cs/api/config` 200；CMS JWT 单点登录代理 `/api/cs/admin/stats` 200；嵌入页包含 embed 模式样式。
12. **模板复用 · 构建第二个站点目录**（3 项）：使用 SQLite 备份复制数据库，指定 `GENERIC_SITE_ROOT=/tmp/generic-clone-site`、`GENERIC_TEMPLATE=aeline` 运行 `build.py`，成功产出首页/博客/文章详情并注入 FAQ/主题/脚本 — 验证同一通用内核可服务不同站点。
13. **staging 屏蔽开关**（2 项）：开启后全站 `noindex,nofollow` + robots 全量 Disallow；关闭后恢复 `Allow: /` 可收录。

## 额外人工/浏览器验证
- 浏览器打开 `https://aeline.nbshunyikeji.com/`：模板样式正常（背景图/卡片/标题渲染）、FAQ 4 条、智能客服气泡正常出现、无横向溢出；
- 浏览器填写联系表单提交：出现成功提示 “Thank you — we have received your message…” 且后台询盘 +1（测试数据已清理）；
- 浏览器打开 `https://cms3.nbshunyikeji.com/` 管理员登录：仪表盘、询盘管理、智能客服、文章、页面文案、常见问题、访问统计、官网外观、后台主题、SEO 与 GEO、通知设置、全站脚本注入、用户设置、操作日志、备份恢复菜单全部存在。

## 修复过程中发现并解决的问题（留档）
1. 原 schema 缺少询盘扩展字段（phone/country/market/website/gos_*）导致新库提交询盘 SQLite 报错 → 在服务端启动迁移中自动补齐全部列。
2. 克隆客服代理端口仍指向旧 8795 → 全部替换为新 8895，避免触碰旧客服数据。
3. Aeline Nginx 的静态资源正则抢先匹配 `/ai-cs/cs-widget.js` 导致 404 → 改为 `location ^~ /ai-cs/` 前缀优先。
4. 模板抓取时缺失部分图片资源 → 补齐 source 并重建。
5. 文章详情日期替换正则未覆盖带属性的标签 → 修正后日期按后台文章时间显示。
6. `/api/settings` 的 ops 敏感字段限制误拦 `staging_mode` → 通用项目允许管理员通过后台切换测试屏蔽。
7. 同 IP 询盘限流 5 次/分钟导致连续测试触发 429 → 放宽为 30 次/分钟。
