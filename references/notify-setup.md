# 外发推送配置

把每日待办清单推到钉钉群或微信，脱离 WorkBuddy 窗口也能收到。

支持三种 provider：

| provider | 消息到哪 | 需要的配置 | 是否进微信 |
|---|---|---|---|
| `serverchan` | 微信（服务号消息） | `sendkey` | ✅ 是 |
| `pushplus` | 微信（服务号消息） | `token` | ✅ 是 |
| `dingtalk` | 钉钉群 | `webhook` + `secret`/`keyword` | ❌ 钉钉 |

---

## 方案一：Server酱³ / PushPlus（推荐，真正进微信）

### Server酱³

1. 打开 `sct.ftqq.com`，用微信扫码登录。
2. 按提示绑定微信，获取 **SendKey**（形如 `SCT...`）。
3. 填 `notify.json`：

```json
{
  "enabled": true,
  "provider": "serverchan",
  "sendkey": "SCT你的SendKey"
}
```

消息会通过微信服务号推给你，在微信聊天列表里就是一条新消息。

### PushPlus

1. 打开 `pushplus.plus`，微信扫码登录拿 **token**。
2. 填 `notify.json`：

```json
{
  "enabled": true,
  "provider": "pushplus",
  "token": "你的token"
}
```

---

## 方案二：钉钉群机器人

1. 打开钉钉，进入接收提醒的群（建议单独建"我的待办"群）。
2. 群右上角 → **群设置** → **智能群助手** → **添加机器人** → **自定义**。
3. 安全设置三选一，推荐 **加签**：
   - **加签**：生成 `SEC` 开头的密钥，填到 `secret`。
   - **自定义关键词**：比如"待办"，每条消息必须含它，填到 `keyword`。
4. 复制 **Webhook 地址**，填 `webhook`。

```json
{
  "enabled": true,
  "provider": "dingtalk",
  "webhook": "https://oapi.dingtalk.com/robot/send?access_token=你的token",
  "secret": "SEC开头的加签密钥",
  "keyword": ""
}
```

---

## 测试

```bash
C:\Users\admin\.workbuddy\binaries\python\versions\3.13.12\python.exe C:\Users\admin\.workbuddy\skills\todo-manager\scripts\notify.py --test
```

收到测试消息即成功。

## 常见返回

| 输出 | 含义 |
|---|---|
| `OK: 已推送到Server酱` / `PushPlus` / `钉钉` | 成功 |
| `SKIP: notify.json 中 enabled=false` | 未启用，改配置 |
| `ERROR: notify.json 缺少 sendkey` | provider 与所需字段不匹配 |
| `errcode 310000`（钉钉） | 加签或关键词不对 |
| `errcode 300001`（钉钉） | token 无效 |
| `ERROR: 暂不支持的 provider` | provider 拼写错误 |

## 关于微信个人号

微信个人号和微信里的 AI 助手均无对外开放的发送接口。所有"给微信好友/AI 助手发消息"的第三方方案都靠逆向协议，违反微信规范、有封号风险，本方案不做。

能进微信的官方合规路径只有通过服务号：即上面的 **Server酱³** 或 **PushPlus**。

