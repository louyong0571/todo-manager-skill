#!/usr/bin/env python3
"""Local web board for viewing and editing the Todo table.

Reads and writes C:\\Users\\admin\\.workbuddy\\todo\\TODOS.md so that the
Markdown file stays the single source of truth for both the AI skill and
the manual UI. No third-party dependencies.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

TODO_PATH = Path(r"C:\Users\admin\.workbuddy\todo\TODOS.md")
ASSETS = Path(__file__).resolve().parent.parent / "assets"
HTML_PATH = ASSETS / "todo_app.html"
VAULT_SCRIPT = Path(__file__).resolve().parent / "vault.cjs"
PORT = 8765


def find_node() -> str:
    """Locate a Node.js binary for the encrypted vault helper."""
    env = os.environ.get("TODO_NODE", "").strip()
    if env and Path(env).exists():
        return env
    found = shutil.which("node")
    if found:
        return found
    base = Path.home() / ".workbuddy" / "binaries" / "node" / "versions"
    if base.exists():
        for ver in sorted(base.iterdir(), reverse=True):
            exe = ver / ("node.exe" if os.name == "nt" else "bin/node")
            if exe.exists():
                return str(exe)
    raise RuntimeError("未找到 Node.js，请安装 Node 18+ 或设置环境变量 TODO_NODE")


def vault_call(command: str, payload: dict | None = None, item_id: str = "") -> dict:
    """Run vault.cjs. Secrets/passwords travel only over stdin, never argv or disk."""
    args = [find_node(), str(VAULT_SCRIPT), command]
    if item_id:
        args.append(item_id)
    stdin_data = json.dumps(payload or {}, ensure_ascii=False) if payload is not None else ""
    proc = subprocess.run(
        args,
        input=stdin_data.encode("utf-8"),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        timeout=30,
    )
    out = proc.stdout.decode("utf-8", "replace").strip()
    line = out.splitlines()[-1] if out else ""
    try:
        return json.loads(line)
    except Exception:
        err = proc.stderr.decode("utf-8", "replace").strip()
        return {"ok": False, "error": err or "保险箱脚本执行异常"}

FIELD_MAP = {
    "状态": "status",
    "截止": "due",
    "提醒规则": "reminder",
    "提醒任务ID": "reminderId",
    "创建": "created",
    "完成": "completed",
    "备注": "note",
}
REV_MAP = {v: k for k, v in FIELD_MAP.items()}
ORDER = ["status", "due", "reminder", "reminderId", "created", "completed", "note"]


def parse_todos(text: str) -> dict:
    data = {"updated": "", "tasks": [], "archived": []}
    section = None
    current = None
    for raw in text.splitlines():
        line = raw.rstrip()
        if line.startswith("> 最后更新："):
            data["updated"] = line.split("：", 1)[1].strip()
        elif line.startswith("## 任务列表"):
            section = "tasks"
        elif line.startswith("## 已归档"):
            section = "archived"
        elif line.startswith("### T") and section in ("tasks", "archived"):
            match = re.match(r"### (T\d+)\s*·\s*(.+)", line)
            if match:
                current = {
                    "id": match.group(1),
                    "title": match.group(2).strip(),
                    "status": "进行中",
                    "due": "无",
                    "reminder": "无",
                    "reminderId": "无独立自动化",
                    "created": "",
                    "completed": "",
                    "note": "",
                }
                data[section].append(current)
        elif line.startswith("- ") and current is not None:
            body = line[2:].strip()
            if "：" in body:
                key, value = body.split("：", 1)
                mapped = FIELD_MAP.get(key.strip().strip("*"))
                if mapped:
                    current[mapped] = value.strip()
    return data


def render_task(task: dict) -> list[str]:
    title = str(task.get("title", "")).replace("\n", " ").strip()
    lines = [f"### {task.get('id', 'T?')} · {title}"]
    for field in ORDER:
        label = REV_MAP[field]
        value = str(task.get(field, "") or "").strip()
        if field == "completed" and not value:
            continue
        lines.append(f"- {label}：{value}")
    lines.append("")
    return lines


def render_todos(data: dict) -> str:
    lines = [
        "# 待办清单 (TODOS)",
        "",
        "> 唯一数据源 · 由 todo-manager skill 维护 · 请勿手动删除本文件",
        f"> 最后更新：{data.get('updated', '')}",
        "",
        "## 任务列表",
        "",
    ]
    tasks = data.get("tasks") or []
    if not tasks:
        lines.append("（暂无待办）")
        lines.append("")
    for task in tasks:
        lines.extend(render_task(task))

    lines.extend(["## 已归档", ""])
    archived = data.get("archived") or []
    if not archived:
        lines.append("（暂无）")
        lines.append("")
    for task in archived:
        lines.extend(render_task(task))
    return "\n".join(lines).rstrip() + "\n"


def now_str() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M")


class Handler(BaseHTTPRequestHandler):
    def _send(self, code: int, body: str | bytes, content_type: str = "text/plain; charset=utf-8") -> None:
        if isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _json(self, code: int, payload: dict) -> None:
        self._send(code, json.dumps(payload, ensure_ascii=False), "application/json; charset=utf-8")

    def do_GET(self) -> None:
        path = urlparse(self.path).path
        try:
            if path in ("/", "/index.html"):
                self._send(200, HTML_PATH.read_text(encoding="utf-8"), "text/html; charset=utf-8")
            elif path == "/api/todos":
                data = parse_todos(TODO_PATH.read_text(encoding="utf-8"))
                self._json(200, data)
            elif path == "/api/vault/status":
                self._json(200, vault_call("status"))
            else:
                self._send(404, "Not found")
        except Exception as exc:
            self._json(500, {"ok": False, "error": str(exc)})

    def do_POST(self) -> None:
        path = urlparse(self.path).path
        try:
            if path == "/api/todos":
                length = int(self.headers.get("Content-Length", 0))
                payload = json.loads(self.rfile.read(length).decode("utf-8"))
                payload["updated"] = now_str()
                TODO_PATH.write_text(render_todos(payload), encoding="utf-8")
                self._json(200, {"ok": True, "updated": payload["updated"]})
            elif path.startswith("/api/vault/"):
                length = int(self.headers.get("Content-Length", 0))
                raw = self.rfile.read(length).decode("utf-8") if length else "{}"
                payload = json.loads(raw or "{}")
                action = path[len("/api/vault/"):]
                password = payload.get("password", "")
                if action == "init":
                    result = vault_call("init", {"password": password})
                elif action == "list":
                    result = vault_call("list", {"password": password})
                elif action == "get":
                    result = vault_call("get", {"password": password}, str(payload.get("id", "")))
                elif action == "add":
                    result = vault_call("add", {
                        "password": password,
                        "title": payload.get("title", ""),
                        "content": payload.get("content", ""),
                        "note": payload.get("note", ""),
                    })
                elif action == "update":
                    upd = {"password": password}
                    for key in ("title", "content", "note"):
                        if key in payload:
                            upd[key] = payload[key]
                    result = vault_call("update", upd, str(payload.get("id", "")))
                elif action == "delete":
                    result = vault_call("delete", {"password": password}, str(payload.get("id", "")))
                elif action == "change-password":
                    result = vault_call("change-password", {
                        "oldPassword": payload.get("oldPassword", ""),
                        "newPassword": payload.get("newPassword", ""),
                    })
                else:
                    result = {"ok": False, "error": "未知的保险箱操作"}
                self._json(200 if result.get("ok") else 400, result)
            else:
                self._send(404, "Not found")
        except Exception as exc:
            self._json(500, {"ok": False, "error": str(exc)})

    def log_message(self, fmt: str, *args) -> None:
        return


def main() -> None:
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    print(f"Todo board running at http://127.0.0.1:{PORT}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
