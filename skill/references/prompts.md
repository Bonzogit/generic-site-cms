# 可直接复制给 AI 的提示词

> 用法：把仓库地址、技能位置、模板链接、域名、服务器换成你的；如果对方 AI 支持安装技能，把本仓库 `skill/` 目录（或 WorkBuddy 技能目录）交给它，否则让它直接读 GitHub 上的 `SKILL.md`。

## 1. 用模板库的模板开一个新独立站（主提示词）

```text
请使用「通用建站系统」技能（GitHub: https://github.com/Bonzogit/generic-site-cms，
技能说明见仓库根目录 SKILL.md 与 skill/ 目录，脚本在 skill/scripts/）。

我的模板库：https://templates.nbshunyikeji.com/templates/ （demo 地址形如 /demo/<slug>/；
域名不通时用 skill/library.json 里的 origin + host 访问）。

请用模板库里的模板：<模板名或演示链接>
开一个新站：
- 站点短名：<nova>
- 站点名称：<Nova 出海咨询>
- 前台域名：<nova.example.com>
- 后台域名：<cms4.example.com>
- 服务器：<ubuntu@1.2.3.4>（有 sudo；DNS 我自己加，或 <说明 DNS 怎么改>）

要求按 SKILL.md 全流程做：拉模板 → 写 template.json → validate → 预检构建 →
推送模板到我的仓库 → 用 new_site.py 建站 → 反代/DNS → 九项验收。
不要碰服务器上已有的其它站点；完成后告诉我后台地址、账号密码、验收结果和上线前还要做什么。
```

## 2. 只接模板、先不上线（把模板做成可复用资产）

```text
请用通用建站系统技能（仓库 https://github.com/Bonzogit/generic-site-cms），
把模板库里的 <模板名/链接> 接成这套系统可用的一套模板：
1) 用 fetch_template.py 镜像到 app/templates/<id>/source；
2) 写 app/templates/<id>/template.json（参照 aeline 示例）；
3) validate_template.py 到 ok；4) 预检构建看页面；5) 提交到仓库。
先不要动服务器上的线上站点，全部在仓库里完成并给我校验结果。
```

## 3. 日常维护 / 排错（已有站）

```text
这是通用建站系统的一个实例：访问 https://<域名>/ ，服务器 <user@host>。
实例清单在服务器 /etc/generic-sites/ 里，按短名 <nova> 查。
我要改：<具体需求>。
请先告诉我该在后台哪个菜单改（或改哪个文件），再执行，改完发布并验证前台；
不要动其它实例，不要删备份。
```

## 4. 给这类 AI 的一句话触发（WorkBuddy 已安装技能时）

```text
用 generic-site-builder 技能：模板库模板 <链接>，短名 <nova>，域名 <a.com> 和 <cms.a.com>，服务器 <ubuntu@1.2.3.4>，帮我接成新站并验收。
```
