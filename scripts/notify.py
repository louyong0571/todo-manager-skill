#!/usr/bin/env python3
"""Push a message to an outbound channel (currently DingTalk group robot).

Reads config from C:\\Users\\admin\\.workbuddy\\todo\\notify.json by default.
If the config is missing or "enabled" is false, exits 0 silently so that
automations never fail just because outbound push is not configured yet.

Usage:
    python notify.py --title "每日待办关注清单" --file <path-to-markdown>
    echo "content" | python notify.py --title "标题"
    python notify.py --title "标题" --text "正文"
    python notify.py --test
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import hmac
import json
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

CONFIG_PATH = Path(r"C:\Users\admin\.workbuddy\todo\notify.json")


def load_config(path: Path) -> dict:
    if not path.exists():
        return {}
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return {}


def dingtalk_signed_url(webhook: str, secret: str) -> str:
    """Append timestamp+sign params required by DingTalk signed webhooks."""
    if not secret:
        return webhook
    timestamp = str(round(time.time() * 1000))
    string_to_sign = f"{timestamp}\n{secret}"
    digest = hmac.new(
        secret.encode("utf-8"), string_to_sign.encode("utf-8"), digestmod=hashlib.sha256
    ).digest()
    sign = urllib.parse.quote_plus(base64.b64encode(digest))
    joiner = "&" if "?" in webhook else "?"
    return f"{webhook}{joiner}timestamp={timestamp}&sign={sign}"


def post_json(url: str, payload: dict, timeout: int = 10) -> dict:
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        url, data=body, headers={"Content-Type": "application/json; charset=utf-8"}
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8", errors="replace")
    try:
        return json.loads(raw)
    except Exception:
        return {"raw": raw}


def read_text(args: argparse.Namespace) -> str:
    if args.text:
        return args.text
    if args.file:
        return Path(args.file).read_text(encoding="utf-8")
    if not sys.stdin.isatty():
        return sys.stdin.read()
    return ""


def send_dingtalk(config: dict, title: str, text: str) -> dict:
    webhook = (config.get("webhook") or "").strip()
    if not webhook:
        raise RuntimeError("notify.json 缺少 webhook")
    secret = (config.get("secret") or "").strip()
    keyword = (config.get("keyword") or "").strip()

    # DingTalk custom-keyword robots reject messages that do not contain the keyword.
    if keyword and keyword not in title and keyword not in text:
        title = f"{keyword} {title}"

    url = dingtalk_signed_url(webhook, secret)
    payload = {
        "msgtype": "markdown",
        "markdown": {"title": title, "text": f"### {title}\n\n{text}"},
    }
    return post_json(url, payload)


def post_form(url: str, fields: dict, timeout: int = 10) -> dict:
    body = urllib.parse.urlencode(fields).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        headers={"Content-Type": "application/x-www-form-urlencoded; charset=utf-8"},
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8", errors="replace")
    try:
        return json.loads(raw)
    except Exception:
        return {"raw": raw}


def send_serverchan(config: dict, title: str, text: str) -> dict:
    """Server酱³ / Server酱 Turbo：消息通过微信服务号推送。"""
    sendkey = (config.get("sendkey") or "").strip()
    if not sendkey:
        raise RuntimeError("notify.json 缺少 sendkey")
    api = (config.get("api") or f"https://sctapi.ftqq.com/{sendkey}.send").strip()
    return post_form(api, {"title": title, "desp": text})


def send_pushplus(config: dict, title: str, text: str) -> dict:
    """PushPlus：消息通过微信推送。"""
    token = (config.get("token") or "").strip()
    if not token:
        raise RuntimeError("notify.json 缺少 token")
    api = (config.get("api") or "https://www.pushplus.plus/send").strip()
    payload = {"token": token, "title": title, "content": text, "template": "markdown"}
    return post_json(api, payload)


PROVIDERS = {
    "dingtalk": ("dingtalk", send_dingtalk),
    "serverchan": ("Server酱", send_serverchan),
    "pushplus": ("PushPlus", send_pushplus),
}


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--title", default="每日待办关注清单")
    parser.add_argument("--text", default="")
    parser.add_argument("--file", default="")
    parser.add_argument("--config", default=str(CONFIG_PATH))
    parser.add_argument("--test", action="store_true", help="send a fixed test message")
    args = parser.parse_args()

    config = load_config(Path(args.config))
    if not config:
        print("SKIP: 未找到 notify.json，已跳过外发推送")
        return 0
    if not config.get("enabled", False):
        print("SKIP: notify.json 中 enabled=false，已跳过外发推送")
        return 0

    provider = (config.get("provider") or "dingtalk").lower()
    if provider not in PROVIDERS:
        print(f"ERROR: 暂不支持的 provider: {provider}（可选：{', '.join(PROVIDERS)}）")
        return 2
    label, sender = PROVIDERS[provider]

    text = f"这是一条测试消息，说明 {label} 推送已配置成功。" if args.test else read_text(args)
    if not text.strip():
        print("SKIP: 没有可推送的内容")
        return 0

    try:
        result: dict = sender(config, args.title, text)
    except Exception as exc:
        print(f"ERROR: 推送失败: {exc}")
        return 1

    # DingTalk returns errcode; Server酱/PushPlus return code.
    if provider == "dingtalk":
        if result.get("errcode") == 0:
            print(f"OK: 已推送到{label}")
            return 0
        print(f"ERROR: {label}返回异常: {json.dumps(result, ensure_ascii=False)}")
        return 1

    code = result.get("code")
    if code in (0, 200):
        print(f"OK: 已推送到{label}")
        return 0
    print(f"ERROR: {label}返回异常: {json.dumps(result, ensure_ascii=False)}")
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
