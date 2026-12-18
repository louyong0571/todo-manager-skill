# todo-manager

WorkBuddy 个人待办与提醒管理 Skill：用一张中心化 Todo 表做唯一数据源，配合 Skill 对话记录、本地可视化看板和每日定时提醒推送。

## 包含内容

| 路径 | 作用 |
|---|---|
| `SKILL.md` | Skill 主文件，定义触发条件与工作流（新增 / 查询 / 更新完成 / 可视化看板 / 外发推送） |
| `references/todo-schema.md` | Todo 表字段规范与示例 |
| `references/notify-setup.md` | 外发推送配置说明（钉钉/Server酱³/PushPlus） |
| `assets/todo-template.md` | Todo 表空模板 |
| `assets/todo_app.html` | 本地可视化看板前端 |
| `scripts/todo_server.py` | 看板后端服务（仅监听 127.0.0.1:8765，无第三方依赖） |
| `scripts/notify.py` | 提醒推送脚本（钉钉 / Server酱³ / PushPlus） |

## 使用前提

- WorkBuddy 桌面端
- 数据文件放在 `~/.workbuddy/todo/`：
  - `TODOS.md` — 待办表（唯一数据源）
  - `notify.json` — 推送配置（含密钥，**不随本仓库分发**）
- 推送配置模板与获取方式见 `references/notify-setup.md`

## 说明

- 看板与 AI 读写同一份 `TODOS.md`，改动实时落盘。
- 每日汇总由一个定时自动化触发，读取表后按优先级生成"今日待办关注清单"，并可推送。
- `notify.json` 含密钥，不要提交到任何仓库。
