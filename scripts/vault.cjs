#!/usr/bin/env node
"use strict";
/**
 * Encrypted vault for the todo-manager skill ("秘密" / secrets).
 *
 * Design (no third-party dependencies, Node >= 18 built-in crypto only):
 *   - Asymmetric key pair: X25519 (public key stored in vault.json, private key
 *     never stored in clear).
 *   - The vault password is used ONLY to protect the private key:
 *       KEK = scrypt(password, salt)  ->  AES-256-GCM wraps the X25519 private key.
 *   - Every secret is encrypted to the X25519 public key (hybrid / sealed-box):
 *       random DEK + AES-256-GCM payload; DEK wrapped with
 *       HKDF(X25519(ephemeral, vault_pubkey)).
 *   - vault.json stores ciphertext + KDF parameters only. Plaintext secrets and
 *     the password are never written to disk.
 *   - Changing the password only re-wraps the private key; items stay untouched.
 *
 * CLI: `node vault.mjs <command> [id]` with a JSON request on stdin, a single
 * JSON line on stdout. `status` needs no stdin.
 */
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const VAULT_PATH = process.env.TODO_VAULT_PATH || path.join(os.homedir(), ".workbuddy", "todo", "vault.json");
const VAULT_VERSION = 1;
const SCRYPT = { name: "scrypt", N: 32768, r: 8, p: 1, keyLen: 32 };
const AAD_PRIVATE_KEY = Buffer.from("todo-vault:v1:private-key", "utf8");
const HKDF_WRAP_INFO = Buffer.from("todo-vault:v1:dek-wrap", "utf8");
const MIN_PASSWORD = 8;

// Raw 32-byte X25519 keys wrapped in the fixed DER prefixes Node expects.
const SPKI_PREFIX = Buffer.from("302a300506032b656e032100", "hex");
const PKCS8_PREFIX = Buffer.from("302e020100300506032b656e04220420", "hex");

function b64(buf) { return Buffer.from(buf).toString("base64"); }
function unb64(s) { return Buffer.from(String(s || ""), "base64"); }

function pubKeyFromRaw(rawB64) {
  return crypto.createPublicKey({
    key: Buffer.concat([SPKI_PREFIX, unb64(rawB64)]),
    format: "der",
    type: "spki",
  });
}
function privKeyFromRaw(rawB64) {
  return crypto.createPrivateKey({
    key: Buffer.concat([PKCS8_PREFIX, unb64(rawB64)]),
    format: "der",
    type: "pkcs8",
  });
}
function rawFromPublicKey(keyObj) {
  return keyObj.export({ format: "der", type: "spki" }).subarray(-32);
}
function rawFromPrivateKey(keyObj) {
  return keyObj.export({ format: "der", type: "pkcs8" }).subarray(-32);
}

function scryptKey(password, saltB64) {
  const salt = unb64(saltB64);
  return crypto.scryptSync(Buffer.from(String(password).normalize("NFKC"), "utf8"), salt, SCRYPT.keyLen, {
    N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: 64 * 1024 * 1024,
  });
}

function gcmEncrypt(key, plaintext, aad) {
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, nonce, { authTagLength: 16 });
  if (aad) cipher.setAAD(aad);
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { nonce: b64(nonce), ct: b64(ct), tag: b64(cipher.getAuthTag()) };
}
function gcmDecrypt(key, box, aad) {
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, unb64(box.nonce), { authTagLength: 16 });
  if (aad) decipher.setAAD(aad);
  decipher.setAuthTag(unb64(box.tag));
  return Buffer.concat([decipher.update(unb64(box.ct)), decipher.final()]);
}

function nowIso() { return new Date().toISOString(); }

function vaultExists() { return fs.existsSync(VAULT_PATH); }
function readVault() {
  if (!vaultExists()) throw new Error("保险箱尚未初始化（未找到 vault.json）");
  return JSON.parse(fs.readFileSync(VAULT_PATH, "utf8"));
}
function writeVault(vault) {
  fs.mkdirSync(path.dirname(VAULT_PATH), { recursive: true });
  const tmp = VAULT_PATH + ".tmp-" + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(vault, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmp, VAULT_PATH);
  try { fs.chmodSync(VAULT_PATH, 0o600); } catch (_) { /* best effort on Windows */ }
}

function checkPasswordShape(password, field) {
  if (typeof password !== "string" || !password) throw new Error(`${field} 不能为空`);
  if (password.length < MIN_PASSWORD) throw new Error(`${field}至少 ${MIN_PASSWORD} 位`);
}

/** Master password -> unwrap X25519 private key (raw base64). Only used in memory. */
function deriveKek(vault, password) {
  if (!vault || !vault.kdf || !vault.kdf.salt) throw new Error("vault.json 格式异常：缺少 kdf");
  if (vault.kdf.name !== "scrypt" || vault.kdf.N !== SCRYPT.N || vault.kdf.r !== SCRYPT.r || vault.kdf.p !== SCRYPT.p) {
    throw new Error("vault.json 的 KDF 参数不受支持");
  }
  return scryptKey(password, vault.kdf.salt);
}
function unlockPrivateKey(vault, password) {
  const kek = deriveKek(vault, password);
  try {
    return b64(gcmDecrypt(kek, vault.privateKeyWrapped, AAD_PRIVATE_KEY));
  } catch (_) {
    throw new Error("密码错误或保险箱数据已损坏");
  }
}
function wrapPrivateKey(rawPrivB64, password) {
  const salt = b64(crypto.randomBytes(16));
  const kek = scryptKey(password, salt);
  return {
    kdf: { name: SCRYPT.name, N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, salt },
    privateKeyWrapped: gcmEncrypt(kek, Buffer.from(rawPrivB64, "base64"), AAD_PRIVATE_KEY),
  };
}

/** Wrap DEK with X25519(ephemeral private, vault public). */
function wrapDek(vault, dek) {
  const eph = crypto.generateKeyPairSync("x25519");
  const ephPubRaw = rawFromPublicKey(eph.publicKey);
  const vaultPubRaw = unb64(vault.publicKey);
  const shared = crypto.diffieHellman({ privateKey: eph.privateKey, publicKey: pubKeyFromRaw(vault.publicKey) });
  const wrapKey = Buffer.from(crypto.hkdfSync("sha256", shared, Buffer.concat([ephPubRaw, vaultPubRaw]), HKDF_WRAP_INFO, 32));
  return { epk: b64(ephPubRaw), dek: gcmEncrypt(wrapKey, dek, Buffer.from("todo-vault:v1:dek:" + vault.version, "utf8")) };
}
function unwrapDek(vault, rawPrivB64, item) {
  const shared = crypto.diffieHellman({ privateKey: privKeyFromRaw(rawPrivB64), publicKey: pubKeyFromRaw(item.epk) });
  const wrapKey = Buffer.from(crypto.hkdfSync("sha256", shared, Buffer.concat([unb64(item.epk), unb64(vault.publicKey)]), HKDF_WRAP_INFO, 32));
  return gcmDecrypt(wrapKey, item.dek, Buffer.from("todo-vault:v1:dek:" + vault.version, "utf8"));
}

function payloadAad(itemId) { return Buffer.from("todo-vault:v1:item:" + itemId, "utf8"); }

function decryptItem(vault, rawPrivB64, item) {
  const dek = unwrapDek(vault, rawPrivB64, item);
  const pt = gcmDecrypt(dek, item.data, payloadAad(item.id));
  const obj = JSON.parse(pt.toString("utf8"));
  return {
    id: item.id,
    title: obj.title || "",
    content: obj.content || "",
    note: obj.note || "",
    createdAt: item.createdAt || "",
    updatedAt: item.updatedAt || "",
  };
}
function encryptPayload(dek, itemId, obj) {
  return gcmEncrypt(dek, Buffer.from(JSON.stringify(obj), "utf8"), payloadAad(itemId));
}

function nextId(items) {
  let max = 0;
  for (const it of items) {
    const m = /^S(\d+)$/.exec(it.id || "");
    if (m) max = Math.max(max, parseInt(m[1], 10));
  }
  return "S" + (max + 1);
}
function requireItem(vault, id) {
  const item = (vault.items || []).find((x) => x.id === id);
  if (!item) throw new Error("未找到密文条目：" + id);
  return item;
}

// ---- commands -------------------------------------------------------------

function cmdStatus() {
  const exists = vaultExists();
  let itemCount = 0;
  if (exists) {
    try { itemCount = (readVault().items || []).length; } catch (_) { itemCount = -1; }
  }
  return { ok: true, initialized: exists, itemCount, path: VAULT_PATH };
}

function cmdInit(req) {
  if (vaultExists()) throw new Error("保险箱已初始化；如需重置请先删除 vault.json（会丢失所有秘密）");
  const password = req.password;
  checkPasswordShape(password, "密码");
  const { publicKey, privateKey } = crypto.generateKeyPairSync("x25519");
  const rawPub = rawFromPublicKey(publicKey);
  const rawPriv = rawFromPrivateKey(privateKey);
  const wrapped = wrapPrivateKey(b64(rawPriv), password);
  const vault = {
    version: VAULT_VERSION,
    algorithm: { asymmetric: "X25519", wrap: "AES-256-GCM", kdf: "scrypt", payload: "AES-256-GCM" },
    createdAt: nowIso(),
    kdf: wrapped.kdf,
    publicKey: b64(rawPub),
    privateKeyWrapped: wrapped.privateKeyWrapped,
    items: [],
  };
  writeVault(vault);
  return { ok: true, initialized: true, path: VAULT_PATH };
}

function cmdList(req) {
  const vault = readVault();
  const rawPriv = unlockPrivateKey(vault, req.password);
  const items = (vault.items || [])
    .map((it) => decryptItem(vault, rawPriv, it))
    .map((it) => ({ id: it.id, title: it.title, createdAt: it.createdAt, updatedAt: it.updatedAt }));
  return { ok: true, count: items.length, items };
}

function cmdGet(req, id) {
  const vault = readVault();
  const rawPriv = unlockPrivateKey(vault, req.password);
  return { ok: true, item: decryptItem(vault, rawPriv, requireItem(vault, id)) };
}

function cmdAdd(req) {
  const title = String(req.title || "").trim();
  if (!title) throw new Error("title 不能为空");
  const content = String(req.content == null ? "" : req.content);
  if (!content) throw new Error("content 不能为空");
  const vault = readVault();
  unlockPrivateKey(vault, req.password); // verify password before writing
  const id = nextId(vault.items || []);
  const dek = crypto.randomBytes(32);
  const wrapped = wrapDek(vault, dek);
  const payload = { title, content, note: String(req.note || "") };
  const ts = nowIso();
  const item = {
    id,
    createdAt: ts,
    updatedAt: ts,
    epk: wrapped.epk,
    dek: wrapped.dek,
    data: encryptPayload(dek, id, payload),
  };
  vault.items = vault.items || [];
  vault.items.push(item);
  writeVault(vault);
  return { ok: true, id, title };
}

function cmdUpdate(req, id) {
  const vault = readVault();
  const rawPriv = unlockPrivateKey(vault, req.password);
  const item = requireItem(vault, id);
  const cur = decryptItem(vault, rawPriv, item);
  const next = { title: cur.title, content: cur.content, note: cur.note };
  let changed = false;
  for (const field of ["title", "content", "note"]) {
    if (req[field] !== undefined && req[field] !== null) {
      next[field] = String(req[field]);
      changed = true;
    }
  }
  if (!changed) throw new Error("没有要更新的字段（title / content / note）");
  if (!next.title.trim()) throw new Error("title 不能为空");
  if (!next.content) throw new Error("content 不能为空");
  next.title = next.title.trim();
  const dek = unwrapDek(vault, rawPriv, item);
  item.data = encryptPayload(dek, id, next);
  item.updatedAt = nowIso();
  writeVault(vault);
  return { ok: true, id, title: next.title, updatedAt: item.updatedAt };
}

function cmdDelete(req, id) {
  const vault = readVault();
  unlockPrivateKey(vault, req.password);
  const before = (vault.items || []).length;
  vault.items = (vault.items || []).filter((x) => x.id !== id);
  if (vault.items.length === before) throw new Error("未找到密文条目：" + id);
  writeVault(vault);
  return { ok: true, id, deleted: true };
}

function cmdChangePassword(req) {
  const vault = readVault();
  const rawPriv = unlockPrivateKey(vault, req.oldPassword);
  checkPasswordShape(req.newPassword, "新密码");
  if (req.oldPassword === req.newPassword) throw new Error("新密码不能与旧密码相同");
  // Only re-wrap the private key; encrypted items stay byte-for-byte unchanged.
  const wrapped = wrapPrivateKey(rawPriv, req.newPassword);
  vault.kdf = wrapped.kdf;
  vault.privateKeyWrapped = wrapped.privateKeyWrapped;
  vault.passwordChangedAt = nowIso();
  writeVault(vault);
  return { ok: true, changed: true, itemsUntouched: (vault.items || []).length };
}

// ---- entry ----------------------------------------------------------------

function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0] || "";
  const argId = argv[1] || "";
  const commands = ["status", "init", "list", "get", "add", "update", "delete", "change-password", "where"];
  if (!commands.includes(cmd)) {
    process.stdout.write(JSON.stringify({ ok: false, error: "未知命令：" + cmd + "（可用：" + commands.join(", ") + "）" }) + "\n");
    process.exit(2);
  }
  if (cmd === "where") {
    process.stdout.write(JSON.stringify({ ok: true, path: VAULT_PATH }) + "\n");
    return;
  }
  const run = (raw) => {
    try {
      let req = {};
      if (cmd !== "status") {
        const text = String(raw || "").trim();
        if (text) {
          try { req = JSON.parse(text); } catch (_) { throw new Error("stdin 必须是 JSON"); }
        }
      }
      let out;
      switch (cmd) {
        case "status": out = cmdStatus(); break;
        case "init": out = cmdInit(req); break;
        case "list": out = cmdList(req); break;
        case "get": if (!argId) throw new Error("用法：get <id>"); out = cmdGet(req, argId); break;
        case "add": out = cmdAdd(req); break;
        case "update": if (!argId) throw new Error("用法：update <id>"); out = cmdUpdate(req, argId); break;
        case "delete": if (!argId) throw new Error("用法：delete <id>"); out = cmdDelete(req, argId); break;
        case "change-password": out = cmdChangePassword(req); break;
      }
      process.stdout.write(JSON.stringify(out) + "\n");
    } catch (err) {
      process.stdout.write(JSON.stringify({ ok: false, error: err && err.message ? err.message : String(err) }) + "\n");
      process.exitCode = 1;
    }
  };
  if (cmd === "status") { run(""); return; }
  let raw = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => { raw += chunk; });
  process.stdin.on("end", () => run(raw));
}

main();
