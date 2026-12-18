# todo-manager

WorkBuddy 个人待办与提醒管理 Skill：一张中心化 Todo 表做唯一数据源，配合 Skill 对话记录、本地可视化看板、每日定时提醒推送，以及一个加密的**秘密保险箱**。

## 包含内容

| 路径 | 作用 |
|---|---|
| `SKILL.md` | Skill 主文件，定义触发条件与工作流（新增 / 查询 / 更新完成 / 可视化看板 / 外发推送 / 秘密保险箱） |
| `references/todo-schema.md` | Todo 表字段规范与示例 |
| `references/notify-setup.md` | 外发推送配置说明（钉钉 / Server酱³ / PushPlus） |
| `references/vault-schema.md` | 秘密保险箱的加密算法、数据结构与接口说明 |
| `assets/todo-template.md` | Todo 表空模板 |
| `assets/todo_app.html` | 本地可视化看板前端（待办 + 秘密保险箱两个标签） |
| `scripts/todo_server.py` | 看板后端服务（仅监听 127.0.0.1:8765，Python 标准库） |
| `scripts/notify.py` | 提醒推送脚本（钉钉 / Server酱³ / PushPlus） |
| `scripts/vault.cjs` | 秘密保险箱脚本（X25519 + AES-256-GCM + scrypt，Node 内置 crypto，零依赖） |

## 使用前提

- WorkBuddy 桌面端；秘密保险箱需要 Node.js 18+（仅用内置 `crypto`）
- 数据文件放在 `~/.workbuddy/todo/`：
  - `TODOS.md` — 待办表（唯一数据源）
  - `vault.json` — 秘密保险箱（**只存密文**，明文与主密码不落盘）
  - `notify.json` — 推送配置（含密钥，**不随本仓库分发**）
- 推送配置模板与获取方式见 `references/notify-setup.md`

## 秘密保险箱怎么加密

- 密钥对：X25519。公钥明文存 `vault.json`；私钥用主密码经 scrypt 派生 KEK + AES-256-GCM 加密后存储。
- 每条秘密：随机 DEK + AES-256-GCM 加密正文；DEK 用"临时 X25519 + 公钥"导出的密钥包裹（非对称）。
- 主密码**只用于保护私钥**；修改主密码只重新包裹私钥，已有密文条目逐字节不变。
- 查看需要输入主密码；看板中密码仅存在页面内存，刷新或锁定即清除。

## 说明

- 看板与 AI 读写同一份 `TODOS.md`，改动实时落盘。
- 每日汇总由一个定时自动化触发，读取表后按优先级生成"今日待办关注清单"，并可推送。
- `notify.json`、`vault.json`、`TODOS.md` 含个人数据/密钥，不要提交到任何仓库。
