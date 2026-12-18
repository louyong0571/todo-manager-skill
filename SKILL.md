---
name: todo-manager
description: 个人待办、提醒与秘密管理。当用户说"帮我记得/记住/记一下/提醒我/别忘了/待办/加个待办/添加任务/X号要做..."，或询问"今天要关注什么/我有哪些待办/待办列表/进度如何"，或要求更新、完成、删除某条待办，或要求"打开待办/看看 todo 表/可视化待办/在网页上管理待办/手动操作待办"，或说"记个秘密/存个密码/存敏感信息/保险箱/查看秘密/改保险箱密码/加密保存"时使用。本 skill 维护一张中心化 Todo 表（含可视化看板与定时提醒自动化），并提供加密的秘密保险箱（非对称加密、密码仅保护私钥、明文不落盘）。
agent_created: true
---

# Todo Manager

## Overview

维护一张跨会话的个人待办清单（唯一数据源），把用户随口说出的任务规范化归档，并按提醒规则配置或关联定时自动化。每天由自动化读取该表，汇总"今日需关注事项"推送给用户。

## 关键路径

- **Todo 表（唯一数据源）**：`C:\Users\admin\.workbuddy\todo\TODOS.md`
  - 跨项目固定路径，勿移动、勿重建为其他文件。
- **每日汇总自动化**：通过 WorkBuddy 的 automation 工具（list/create/update/delete）管理。
  - 固定名称：`每日待办关注清单`
- **可视化看板**：
  - 后端：`scripts/todo_server.py`（本地 HTTP 服务，端口 8765，仅监听 127.0.0.1，无第三方依赖）
  - 前端：`assets/todo_app.html`
  - 两者直接读写同一份 TODOS.md，界面改动即落盘，AI 与网页看到的是同一张表。
- **外发推送**：
  - 脚本：`scripts/notify.py`，支持三种 provider：`serverchan`（Server酱³，进微信）、`pushplus`（进微信）、`dingtalk`（钉钉群，支持加签与关键词）
  - 配置：`C:\Users\admin\.workbuddy\todo\notify.json`（含密钥，敏感文件，勿外传）
  - 详见 `references/notify-setup.md`
  - `enabled=false` 或配置缺失时脚本安全跳过，退出码 0，不影响自动化运行。
- **秘密保险箱（加密）**：
  - 数据：`C:\Users\admin\.workbuddy\todo\vault.json`（**只存密文**，无明文、无主密码）
  - 脚本：`scripts/vault.cjs`（Node 内置 crypto，零第三方依赖；已在本机 PATH 的 `node`，否则用 `C:\Users\admin\.workbuddy\binaries\node\versions\22.22.2-2\node.exe`）
  - 算法与结构详见 `references/vault-schema.md`

## 表结构

字段定义与示例见 `references/todo-schema.md`。初始模板见 `assets/todo-template.md`。

**硬性规则**：写表前必须先读取当前内容，保留已有任务，仅做增量修改。任务 ID 递增分配（T1、T2、T3…），不复用已删除的编号。更新表头的"最后更新"时间为当前时间。

## 工作流

### A. 录入新待办（最常见）

触发：用户说"帮我记得 X""提醒我 X""记一下 X""明天要做 X"等。

1. 读取 Todo 表。
2. 解析用户话语，可能包含多条任务，逐条处理。对每条提取：
   - 任务内容（动词短语）
   - 截止日期（按"日期解析规则"换算为 `YYYY-MM-DD`）
   - 提醒规则（每天 / 每周 / 一次性截止 / 无）
   - 其他备注
3. 分配新任务 ID，追加到"任务列表"区。
4. 按提醒规则处理自动化：
   - **每天提醒**：不单独建自动化。在表中标记 `提醒规则: 每天 09:00（每日汇总带出）`，由每日汇总自动化统一带出。
   - **一次性截止任务**（如"本月底完成 X"）：记录 `截止` 日期。默认由每日汇总在临近截止时带出；仅当用户明确要求"当天单独提醒我"时，才创建 once 自动化（`scheduledAt` = 截止日 09:00），并把自动化 ID 写回表中 `提醒任务ID` 字段。
   - **每周/其他周期**：默认由每日汇总按表中规则带出；如需更强提醒，可创建对应 recurring 自动化并记录 ID。
5. 更新表头"最后更新"时间。
6. 向用户简短确认：列出新录入的任务、截止、提醒方式。**不要复述整张表**。

### B. 生成今日关注清单（供自动化调用，也可手动触发）

触发：用户问"今天要关注什么""今天的待办"，或每日自动化执行。

1. 读取 Todo 表。
2. 按优先级筛选"进行中"任务：
   1. 逾期未完成（截止 < 今天）——置顶并明确标注逾期天数
   2. 今天到期
   3. 7 天内到期（临近截止）
   4. `提醒规则` 为"每天"的任务（每天必列）
   5. `提醒规则` 为"每周X"且今天是周X
3. 输出简洁清单：任务内容 + 状态标签（逾期 / 今天到期 / 剩 N 天 / 每日跟进 / 每周提醒）+ 备注。
4. 末尾统计进行中任务总数与逾期数量。
5. 若无任何需关注项，回复"今日无特别需要关注的待办"。

### C. 更新 / 完成 / 删除待办

1. 读取 Todo 表，按任务 ID 或内容匹配定位。
2. 修改对应字段；完成的任务移到"已归档"区并标记完成日期。
3. 若该任务关联了独立自动化，同步 update/delete 该自动化，不要留下孤儿提醒。
4. 更新"最后更新"时间。

### D. 打开可视化看板（手动操作待办）

触发：用户说"打开我的 todo""看看待办列表""可视化待办""在网页上管理""手动操作待办"等。

1. 用 shell 检查端口 8765 是否已有服务在跑（`curl -s http://127.0.0.1:8765/api/todos`）。
   - 若已返回 JSON：服务在跑，直接执行第 3 步。
   - 若连不上：后台启动服务，命令为：
     `<python> C:\Users\admin\.workbuddy\skills\todo-manager\scripts\todo_server.py`
     用 run_in_background 启动，等待 1-2 秒后再次 curl 确认返回 JSON。
2. `<python>` 使用本机可用 Python（优先 `C:\Users\admin\.workbuddy\binaries\python\versions\3.13.12\python.exe`，否则系统 python）。
3. 用 present_files 打开 URL `http://127.0.0.1:8765`（cwd 传当前工作区），built-in 浏览器会渲染看板。
4. 看板能力：**待办清单**标签——卡片式展示（含状态标签、逾期/今日/临近高亮）、新建、编辑、完成、恢复、删除，全部实时写回 TODOS.md；**秘密保险箱**标签——解锁后加密查看/新增/编辑/删除秘密、修改主密码（见工作流 F）。
5. 不要向用户解释后端细节，直接把看板交给他操作即可。
6. 若用户结束使用，可用 TaskStop 停止后台服务；但通常保留服务便于下次快速打开。

**一致性铁律**：看板和 AI 都改同一份 TODOS.md。用户通过网页改动后，AI 后续操作必须先重新读取 TODOS.md，不能依赖缓存的旧内容。

### E. 外发推送

用途：把"今日关注清单"推到钉钉群或微信，脱离本窗口也能收到。支持 `serverchan`（进微信）、`pushplus`（进微信）、`dingtalk`（钉钉群）。

1. 配置：编辑 `C:\Users\admin\.workbuddy\todo\notify.json`，按 provider 填对应字段并把 `enabled` 设为 `true`：
   - `serverchan` → `sendkey`
   - `pushplus` → `token`
   - `dingtalk` → `webhook`，加签填 `secret`，自定义关键词填 `keyword`
   - 不会配时引导用户看 `references/notify-setup.md`。
   - 该文件含密钥，不要展示完整内容、不要外传、不要写进记忆。
2. 发送：
   - 正文走文件：`<python> scripts/notify.py --title "每日待办关注清单" --file <临时md>`
   - 直接传文本：`<python> scripts/notify.py --title "..." --text "..."`
   - 连通性自检：`<python> scripts/notify.py --test`
3. 脚本行为：配置缺失或 `enabled=false` 时输出 SKIP 并退出 0；返回码异常时退出 1 并打印返回体。
4. 消息用 markdown 格式，标题自动作为一级标题前缀。

**微信边界**：微信个人号和微信内 AI 助手都没有对外开放的发送接口，不存在合规的"直接发到微信好友/助手"方案。只能通过 Server酱³/PushPlus 这类微信服务号推送。遇到此类请求，直接说明限制并推荐这两个通道，不要尝试逆向方案。

**隐私边界**：`notify.json` 里有密钥，任何时候都不要把它贴进对话或写进记忆文件。

### F. 秘密保险箱（加密存储，明文不落盘）

用途：保存"不想被别人看到"的敏感内容（各类密码、口令、证件号、私密备忘）。**铁律：明文和主密码一律不写进任何文件**（包括 TODOS.md、vault.json、memory、临时 md）；vault.json 只保存密文与加密参数。

**加密模型**（非对称）：
- X25519 密钥对；公钥明文存 `vault.json`，私钥用主密码经 scrypt 派生 KEK + AES-256-GCM 包裹后存储。
- 每条秘密用公钥加密（临时 X25519 + HKDF + AES-256-GCM 包裹随机 DEK，再用 DEK 加密 JSON 载荷），解密需先用主密码解出私钥。
- **改主密码只重新包裹私钥，密文条目原样不动**。

**调用约定**：`node scripts/vault.cjs <命令> [id]`，JSON 请求走 **stdin**（主密码也只能放 stdin JSON，禁止出现在命令行参数、文件名或临时文件里），stdout 返回单行 JSON `{ok, ...}`。

1. **初始化**（首次）：
   - `node scripts/vault.cjs status` 看 `initialized`。
   - 若未初始化，告知用户需要设置一个**至少 8 位的主密码**。优先引导用户打开可视化看板 →「秘密保险箱」标签自行输入（避免密码出现在聊天记录里）；若用户坚持在对话里设置，用 `printf '%s' '<JSON>' | node scripts/vault.cjs init`，JSON 为 `{"password":"..."}`。
2. **新增秘密**（用户说"帮我记个秘密/存一下密码/加密保存这个"）：
   - 从用户话语提取 `title`（简短标题）、`content`（要保护的正文）、`note`（可选备注）。
   - 需要用户提供主密码（对话中用户没给就问；或建议去「秘密保险箱」页面自己录入）。
   - `printf '%s' '<JSON>' | node scripts/vault.cjs add`，JSON：`{"password","title","content","note"}`。返回 `id`（S1、S2…）。
   - 确认时只回报标题和 `id`，**不要在回复里复述秘密正文**。
3. **查看/列出**（用户说"看看我的秘密/取一下 XX"）：
   - 列出标题：`printf '%s' '{"password":"..."}' | node scripts/vault.cjs list`
   - 查看某条：`printf '%s' '{"password":"..."}' | node scripts/vault.cjs get <id>`
   - 内容只输出给用户本人，不要写入任何文件、不要在后续总结里重复。
4. **修改/删除**：
   - 修改：`printf '%s' '<JSON>' | node scripts/vault.cjs update <id>`，JSON 含 `password` 及待改字段（`title`/`content`/`note` 任选）。
   - 删除：`printf '%s' '{"password":"..."}' | node scripts/vault.cjs delete <id>`；删除前向用户确认。
5. **修改主密码**（用户说"改保险箱密码"）：
   - 需要旧密码 + 新密码（≥8 位，两次一致）：`printf '%s' '<JSON>' | node scripts/vault.cjs change-password`，JSON：`{"oldPassword","newPassword"}`。
   - 成功后告知"已重新包裹私钥，已有密文条目未变动"。绝不要私自重置；若旧密码丢失则无法解密（无后门、无找回）。
6. **可视化操作**：看板「秘密保险箱」标签支持初始化、解锁、查看、新增、编辑、删除、修改主密码；密码只保存在页面内存，刷新或点「锁定」即清除，不会写入磁盘。
7. **安全约束**：
   - 密码错误时脚本返回 `密码错误或保险箱数据已损坏`；直接回报，不要反复尝试。
   - 不要为了"方便"把主密码存进 vault.json、notify.json、SKILL.md、memory 或任何地方，也不要创建明文备份。
   - 用户通过看板改动后，与 Todo 同理：以磁盘上的 vault.json 为准，AI 不缓存明文。
   - 用户只要求"记个秘密"时，不要顺手写进 TODOS.md 的待办或备注。

## 日期解析规则

- "今天" = 当天；"明天" = +1 天；"后天" = +2 天。
- "本月底 / 月底" = 当月最后一天（按日历计算，注意大小月与闰年）。
- "下周一/二…" = 下一个对应星期几；"下周" = 下一个自然周。
- "X月X日 / X/X" = 当年对应日期；若已过则按明年处理（除非用户明确）。
- 只有时间没有日期（如"下午 3 点"）= 当天该时刻。
- 所有日期换算为 `YYYY-MM-DD` 写入表格。不确定时向用户确认，不要臆测。
- 当前日期可通过 shell 命令 `date +%F` 获取，不要凭记忆推算星期几。

## 每日汇总自动化

- 名称：`每日待办关注清单`
- 规则：工作日（周一至周五）09:00 → `FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9;BYMINUTE=0`
- prompt 指向 Todo 表绝对路径，并要求执行"工作流 B"。
- 用户调整上班时间时，用 automation 的 update 模式修改 rrule。
- 若自动化意外丢失，按上述配置重建。
- 若 `notify.json` 已启用，生成清单后再调用 `scripts/notify.py` 推到钉钉（工作流 E）。

## 注意事项

- Todo 表是唯一数据源；任何修改先读后写，禁止整表覆盖导致历史任务丢失。
- 未在用户确认前，不要删除任务或自动化。
- 回复保持简短：录入只需确认，不要输出整表；查询才输出清单。
