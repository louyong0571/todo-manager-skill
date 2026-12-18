# 秘密保险箱（vault）结构与算法

`scripts/vault.cjs` 使用 Node.js 内置 `crypto`（Node >= 18），零第三方依赖。
数据文件：`C:\Users\admin\.workbuddy\todo\vault.json`（可用环境变量 `TODO_VAULT_PATH` 覆盖）。

## 一、设计原则

1. **明文不落盘**：秘密正文、标题、备注、主密码都不会写入 `vault.json` 或任何临时文件。
2. **非对称加密**：秘密用 X25519 公钥加密；私钥从不以明文形式存储。
3. **主密码只保护私钥**：主密码经 `scrypt` 派生 KEK，只用 KEK 加密 X25519 私钥。
   改主密码时只重新包裹私钥，`items` 中的密文逐字节不变，无需重新加密。

## 二、密码学流程

| 环节 | 算法 |
|---|---|
| 主密码 → KEK | `scrypt(N=32768, r=8, p=1, keyLen=32)`，16 字节随机 salt |
| 包裹私钥 | AES-256-GCM，AAD = `todo-vault:v1:private-key` |
| 每条秘密的 DEK | 32 字节随机（AES-256 密钥） |
| 包裹 DEK | 临时 X25519 密钥对；`shared = X25519(eph_priv, vault_pub)`；`wrapKey = HKDF-SHA256(shared, salt = epk ‖ vault_pub, info = "todo-vault:v1:dek-wrap", 32)`；AES-256-GCM，AAD = `todo-vault:v1:dek:<version>` |
| 加密载荷 | AES-256-GCM(DEK, 随机 12 字节 nonce)，AAD = `todo-vault:v1:item:<id>`；明文为 JSON `{title, content, note}` |

## 三、vault.json 结构（只含密文）

```json
{
  "version": 1,
  "algorithm": {"asymmetric": "X25519", "wrap": "AES-256-GCM", "kdf": "scrypt", "payload": "AES-256-GCM"},
  "createdAt": "2026-12-18T02:45:38.261Z",
  "kdf": {"name": "scrypt", "N": 32768, "r": 8, "p": 1, "salt": "<base64>"},
  "publicKey": "<base64 X25519 公钥 32B>",
  "privateKeyWrapped": {"nonce": "<b64>", "ct": "<b64>", "tag": "<b64>"},
  "passwordChangedAt": "（改过密码后才有）",
  "items": [
    {
      "id": "S1",
      "createdAt": "...",
      "updatedAt": "...",
      "epk": "<base64 临时 X25519 公钥 32B>",
      "dek":   {"nonce": "<b64>", "ct": "<b64>", "tag": "<b64>"},
      "data":  {"nonce": "<b64>", "ct": "<b64>", "tag": "<b64>"}
    }
  ]
}
```

- 条目 ID 为 `S1`、`S2`… 递增，删除后不复用。
- 错误密码或密文被篡改时 GCM 校验失败，返回统一错误 `密码错误或保险箱数据已损坏`。

## 四、命令行用法（JSON 走 stdin）

```bash
node scripts/vault.cjs status
printf '%s' '{"password":"..."}' | node scripts/vault.cjs init
printf '%s' '{"password":"..."}' | node scripts/vault.cjs list
printf '%s' '{"password":"..."}' | node scripts/vault.cjs get S1
printf '%s' '{"password":"...","title":"...","content":"...","note":"..."}' | node scripts/vault.cjs add
printf '%s' '{"password":"...","content":"新内容"}' | node scripts/vault.cjs update S1
printf '%s' '{"password":"..."}' | node scripts/vault.cjs delete S1
printf '%s' '{"oldPassword":"...","newPassword":"..."}' | node scripts/vault.cjs change-password
```

- 成功：stdout 输出 `{"ok":true,...}`，退出码 0。
- 失败：stdout 输出 `{"ok":false,"error":"..."}`，退出码 1。
- **禁止**把主密码放进命令行参数（会进进程列表 / shell 历史）。通过 stdin 传递。

## 五、看板 HTTP 接口（仅 127.0.0.1:8765）

| 方法 | 路径 | 请求体 | 说明 |
|---|---|---|---|
| GET | `/api/vault/status` | — | `{initialized, itemCount, path}`，不含标题 |
| POST | `/api/vault/init` | `{password}` | 首次初始化 |
| POST | `/api/vault/list` | `{password}` | `[{id,title,createdAt,updatedAt}]` |
| POST | `/api/vault/get` | `{password,id}` | 解密单条，返回正文 |
| POST | `/api/vault/add` | `{password,title,content,note?}` | 新增并返回 `id` |
| POST | `/api/vault/update` | `{password,id,title?,content?,note?}` | 修改 |
| POST | `/api/vault/delete` | `{password,id}` | 删除 |
| POST | `/api/vault/change-password` | `{oldPassword,newPassword}` | 只重包私钥 |

- 后端（`todo_server.py`）通过子进程 stdin/stdout 调 `vault.cjs`，主密码不经过 argv、不写日志。
- 前端密码仅保存在页面 JS 内存变量，不写 localStorage/cookie；刷新或点「锁定」即丢失。

## 六、能力边界与风险提示

- **无找回**：忘记主密码无法解密任何条目（无后门）。只能删掉 `vault.json` 重新初始化，代价是丢失全部已存秘密。
- **内存明文**：解锁期间明文会短暂存在于进程/页面内存（不可避免）。
- **本机安全**：如果攻击者能读取你的会话或内存，保险箱保护不了；它防的是文件被复制/误看/误同步。
- **备份**：`vault.json` 可备份（本身就是密文），但主密码需另行记在脑子里或离线安全处。
