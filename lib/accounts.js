/**
 * dsh-connect-croli — account store
 *
 * Owns the durable account records (refresh token + Clerk JWT + gateway key),
 * the three sign-in entries, and the refresh chain. The gateway key is still
 * exchanged on demand and cached in memory only; secrets never enter logs.
 *
 * Entries:
 *   1) importDesktop — read %APPDATA%\croli\auth.json, exchange for csk key.
 *   2) oauthExchange — PKCE authorization_code -> Clerk JWT -> csk key.
 *   3) manualKey     — paste a csk_ gateway key (no refresh, no account ops).
 */
import { readFileSync, writeFileSync, renameSync, mkdirSync, unlinkSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createHash, randomUUID } from "node:crypto";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0";
const BASE = "https://ds.croli.net/v1";
const RELAY = "https://api.croli.net/relay/api/relay/search";
const TOKEN = "https://clerk.croli.net/oauth/token";
const CLIENT = "znV4SkcUsY1AektQ";
const CORE = ["DeepSeek-V4.1-Flash", "claude-opus-5.5"];
const STORE = () => join(homedir(), ".dsh", "dsh-connect-croli.accounts.json");

function clean(v) {
  const s = String(v ?? "").trim();
  return s && s.length <= 8192 && !/[\u0000-\u001f\u007f]/.test(s) ? s : "";
}
function sha12(v) { return createHash("sha256").update(String(v || "")).digest("hex").slice(0, 12); }
function jwtPayload(token) {
  try {
    const p = String(token).split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(Buffer.from(p, "base64").toString("utf8"));
  } catch { return {}; }
}
function normalize(raw) {
  const doc = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const accounts = Array.isArray(doc.accounts) ? doc.accounts.filter((a) => a && typeof a === "object") : [];
  const activeId = clean(doc.activeId);
  return {
    activeId: accounts.some((a) => a.id === activeId) ? activeId : (accounts[0]?.id || ""),
    accounts: accounts.map((a) => ({
      id: clean(a.id) || sha12(a.access || a.key || Math.random()),
      kind: clean(a.kind) || "manual",
      uid: clean(a.uid),
      email: clean(a.email),
      access: clean(a.access),
      refresh: clean(a.refresh),
      expires: Number(a.expires) > 0 ? Number(a.expires) : 0,
      key: clean(a.key),
      keyAt: Number(a.keyAt) > 0 ? Number(a.keyAt) : 0,
    })),
  };
}
export function readStore(path = STORE()) {
  try { return normalize(JSON.parse(readFileSync(path, "utf8"))); }
  catch { return { activeId: "", accounts: [] }; }
}
function writeStore(doc, path = STORE()) {
  const next = normalize(doc);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(next, null, 2), "utf8");
    renameSync(tmp, path);
  } catch (e) { try { unlinkSync(tmp); } catch {} throw e; }
  return next;
}
export function publicView(path = STORE()) {
  const doc = readStore(path);
  return {
    activeId: doc.activeId,
    accounts: doc.accounts.map((a) => ({
      id: a.id, kind: a.kind, uid: a.uid, email: a.email,
      configured: !!(a.key || a.access || a.refresh),
      expiresAt: a.expires || undefined,
      active: a.id === doc.activeId,
      label: a.email || (a.uid ? `Croli ${a.uid.slice(0, 8)}` : a.kind === "manual" ? "网关 Key" : "Croli 账号"),
    })),
  };
}
export function setActive(id, path = STORE()) {
  const doc = readStore(path);
  if (!doc.accounts.some((a) => a.id === id)) throw new Error("账号不存在");
  doc.activeId = id;
  writeStore(doc, path);
  return publicView(path);
}
export function removeAccount(id, path = STORE()) {
  const doc = readStore(path);
  doc.accounts = doc.accounts.filter((a) => a.id !== id);
  if (doc.activeId === id) doc.activeId = doc.accounts[0]?.id || "";
  writeStore(doc, path);
  return publicView(path);
}
function upsert(entry, path = STORE()) {
  const doc = readStore(path);
  const idx = doc.accounts.findIndex((a) => a.id === entry.id);
  if (idx >= 0) doc.accounts[idx] = { ...doc.accounts[idx], ...entry };
  else doc.accounts.push(entry);
  if (!doc.activeId) doc.activeId = entry.id;
  writeStore(doc, path);
  return entry;
}
function active(path) {
  const doc = readStore(path);
  return doc.accounts.find((a) => a.id === doc.activeId) || doc.accounts[0];
}

/* ---------------------------------------------------------------- *
 * HTTP
 * ---------------------------------------------------------------- */
async function request(url, { method = "GET", headers = {}, body, timeout = 25000 } = {}) {
  const res = await fetch(url, {
    method, headers, ...(body !== undefined ? { body } : {}),
    signal: AbortSignal.timeout(timeout), redirect: "error",
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch {}
  return { status: res.status, json, text, ok: res.ok };
}
export async function exchangeRelayKey(jwt, { fetchImpl } = {}) {
  const token = clean(jwt);
  if (!/^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) throw new Error("不是有效的 Clerk access_token");
  const r = await request(RELAY, { headers: { "user-agent": UA, accept: "application/json", authorization: `Bearer ${token}` } });
  if (r.status !== 200) throw new Error(`relay 返回 HTTP ${r.status}`);
  const resources = Array.isArray(r.json?.resources) ? r.json.resources : [];
  const candidates = resources.map((x) => ({
    key: clean(x?.sk || x?.apiKey),
    url: String(x?.url || x?.endpoint || "").replace(/\/+$/, ""),
    models: Array.isArray(x?.models) ? x.models : [],
  })).filter((x) => x.key && x.url === BASE && CORE.every((m) => x.models.includes(m)))
    .sort((a, b) => b.models.length - a.models.length);
  if (!candidates.length) throw new Error("没有覆盖核心模型的免费网关 Key");
  return { key: candidates[0].key, matchedModels: candidates[0].models.length };
}
async function refreshJwt(refreshToken) {
  const r = await request(TOKEN, {
    method: "POST",
    headers: { "user-agent": UA, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", client_id: CLIENT, refresh_token: refreshToken }).toString(),
  });
  if (r.status !== 200 || !r.json?.access_token) {
    const expired = r.json?.error === "invalid_grant" || r.json?.error === "expired_token";
    const e = new Error(`续期失败：${r.json?.error_description || r.json?.error || `HTTP ${r.status}`}`);
    e.expired = expired;
    throw e;
  }
  return {
    access: clean(r.json.access_token),
    refresh: clean(r.json.refresh_token) || refreshToken,
    expires: Date.now() + (Number(r.json.expires_in) > 0 ? Number(r.json.expires_in) : 28800) * 1000,
  };
}

/* ---------------------------------------------------------------- *
 * Three sign-in entries
 * ---------------------------------------------------------------- */
function defaultAuthFiles() {
  const files = [];
  if (process.env.APPDATA) files.push(join(process.env.APPDATA, "croli", "auth.json"));
  const h = process.env.USERPROFILE || process.env.HOME || homedir();
  files.push(join(h, ".config", "croli", "auth.json"));
  return [...new Set(files)];
}
export async function importDesktop(path = STORE()) {
  let doc, source;
  for (const f of defaultAuthFiles()) {
    try { doc = JSON.parse(readFileSync(f, "utf8")); source = f; break; } catch {}
  }
  if (!doc) throw new Error("读不到 Croli 登录态（auth.json）；请先在 Croli 客户端登录一次");
  const access = clean(doc.access_token);
  const refresh = clean(doc.refresh_token);
  const relay = await exchangeRelayKey(access);
  const payload = jwtPayload(access);
  const uid = clean(payload.sub);
  const expires = Number(doc.expires_at) > 0 ? Number(doc.expires_at) * 1000 : (Number(payload.exp) > 0 ? Number(payload.exp) * 1000 : 0);
  // Dedupe by uid so re-import refreshes instead of piling up.
  const store = readStore(path);
  const existing = store.accounts.find((a) => a.uid && a.uid === uid);
  const entry = {
    id: existing?.id || sha12(refresh || access || uid),
    kind: "imported", uid, email: clean(payload.email) || clean(payload.preferred_username),
    access, refresh, expires, key: relay.key, keyAt: Date.now(),
  };
  upsert(entry, path);
  if (!store.activeId) setActive(entry.id, path);
  return { ...publicView(path), source, matchedModels: relay.matchedModels };
}
export async function oauthExchange({ code, redirectUri, verifier }, path = STORE()) {
  const r = await request(TOKEN, {
    method: "POST",
    headers: { "user-agent": UA, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code", client_id: CLIENT,
      code: clean(code), redirect_uri: clean(redirectUri), code_verifier: clean(verifier),
    }).toString(),
  });
  if (r.status !== 200 || !r.json?.access_token) throw new Error(`换取 token 失败：${r.json?.error_description || r.json?.error || `HTTP ${r.status}`}`);
  const access = clean(r.json.access_token);
  const refresh = clean(r.json.refresh_token);
  const payload = jwtPayload(access);
  const uid = clean(payload.sub);
  const relay = await exchangeRelayKey(access);
  const store = readStore(path);
  const existing = store.accounts.find((a) => a.uid && a.uid === uid);
  const entry = {
    id: existing?.id || sha12(refresh || access || uid),
    kind: "oauth", uid, email: clean(payload.email) || clean(payload.preferred_username),
    access, refresh,
    expires: Date.now() + (Number(r.json.expires_in) > 0 ? Number(r.json.expires_in) : 28800) * 1000,
    key: relay.key, keyAt: Date.now(),
  };
  upsert(entry, path);
  if (!store.activeId) setActive(entry.id, path);
  return { ...publicView(path), matchedModels: relay.matchedModels };
}
export function manualKey(rawKey, path = STORE()) {
  const key = clean(rawKey);
  if (!/^csk_[A-Za-z0-9_-]{8,}$/.test(key)) throw new Error("网关 Key 应以 csk_ 开头");
  const id = `manual-${sha12(key)}`;
  upsert({ id, kind: "manual", uid: "", email: "", access: "", refresh: "", expires: 0, key, keyAt: Date.now() }, path);
  return publicView(path);
}

/* ---------------------------------------------------------------- *
 * Gateway key resolution (used by the shim on every request)
 * ---------------------------------------------------------------- */
let mem = { id: "", key: "", at: 0 };
export async function resolveGatewayKey({ force = false, path = STORE(), onEvent } = {}) {
  const acct = active(path);
  if (!acct) throw new Error("还没有账号；请在设置 → Croli 里添加一个");
  const fresh = () => mem.id === acct.id && mem.key && Date.now() - mem.at < 30 * 60 * 1000;
  if (!force && fresh()) return mem.key;

  // manual key: no refresh chain
  if (acct.kind === "manual") {
    if (!acct.key) throw new Error("网关 Key 未配置");
    mem = { id: acct.id, key: acct.key, at: Date.now() };
    return mem.key;
  }

  let a = acct;
  const needJwt = !a.access || !a.expires || a.expires < Date.now() + 60_000;
  if (needJwt && a.refresh) {
    try {
      const renewed = await refreshJwt(a.refresh);
      a = { ...a, ...renewed };
      onEvent?.("refreshed");
    } catch (e) {
      if (!a.access || e.expired) throw e; // token genuinely dead; ask user to re-sign-in
      onEvent?.("refresh-soft-failed"); // keep using cached JWT/key
    }
  }
  const needKey = force || !a.key || Date.now() - a.keyAt > 30 * 60 * 1000;
  if (needKey && a.access) {
    try {
      const relay = await exchangeRelayKey(a.access);
      a = { ...a, key: relay.key, keyAt: Date.now() };
    } catch (e) {
      if (!a.key) throw e;
      onEvent?.("relay-soft-failed");
    }
  }
  if (a !== acct) upsert(a, path); // persist refreshed JWT / key
  mem = { id: a.id, key: a.key, at: Date.now() };
  return a.key;
}
export function invalidateGatewayKey() { mem = { id: "", key: "", at: 0 }; }

/* ---------------------------------------------------------------- *
 * Credits (balance / daily free allowance / reset)
 *
 * The credits service is a separate surface from the model gateway:
 *   base  https://ds.croli.net/credits
 *   auth  the Clerk access_token (NOT the csk_ gateway key)
 * A manual-key account has no Clerk session, so credits are unavailable
 * for it by design.
 * ---------------------------------------------------------------- */
const CREDITS = "https://ds.croli.net/credits";

async function clerkToken({ force = false, path = STORE() } = {}) {
  const acct = active(path);
  if (!acct) throw new Error("还没有账号；请先在设置 → Croli 里添加一个");
  let a = acct;
  const need = force || !a.access || !a.expires || a.expires < Date.now() + 60_000;
  if (need && a.refresh) {
    try {
      const renewed = await refreshJwt(a.refresh);
      a = { ...a, ...renewed };
      upsert(a, path);
    } catch (e) {
      if (!a.access) throw e;
    }
  }
  if (!a.access) throw new Error("这个账号没有 Croli 登录态（网关 Key 模式），读不了积分");
  return a.access;
}

async function creditsRequest(pathname, { method = "GET", body, token } = {}) {
  const bearer = token || await clerkToken();
  const r = await request(CREDITS + pathname, {
    method,
    headers: {
      "user-agent": UA,
      accept: "application/json",
      authorization: `Bearer ${bearer}`,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (r.status === 401) throw new Error("Croli 登录态已失效，请重新登录");
  if (!r.ok) throw new Error(`积分接口返回 HTTP ${r.status}`);
  return r.json;
}

function trialOf(raw) {
  const t = raw && typeof raw === "object" ? raw : {};
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  return {
    active: t.active === true,
    dailyLimitCredits: num(t.dailyLimitCredits),
    usedCredits: num(t.usedCredits),
    remainingCredits: num(t.remainingCredits),
    remainingResets: num(t.remainingResets),
    nextResetAt: clean(t.nextResetAt),
    endsAt: clean(t.endsAt),
  };
}

export async function creditsSnapshot(path = STORE()) {
  const token = await clerkToken({ path });
  const raw = await creditsRequest("/v1/account/balance", { token });
  let ledger = [];
  try {
    const l = await creditsRequest("/v1/account/ledger?limit=5", { token });
    ledger = (Array.isArray(l?.items) ? l.items : []).slice(0, 5).map((x) => ({
      id: Number(x?.id) || 0,
      delta: Number(x?.creditsDelta) || 0,
      reason: clean(x?.reason),
      label: clean(x?.label),
      at: clean(x?.createdAt),
    }));
  } catch {}
  return {
    ok: true,
    balance: Number(raw?.balance) || 0,
    trial: trialOf(raw?.trial),
    ledger,
    fetchedAt: Date.now(),
  };
}

/**
 * Manual reset of the daily free allowance.
 * The upstream only refills when the allowance is actually exhausted; while
 * credits remain this is a no-op and we say so instead of pretending.
 */
export async function resetTrialQuota(path = STORE()) {
  const token = await clerkToken({ path });
  const before = await creditsRequest("/v1/account/balance", { token });
  const b = trialOf(before?.trial);
  if (b.remainingCredits > 0) {
    return { ok: true, changed: false, message: "今日免费额度还有剩余，不需要重置", balance: Number(before?.balance) || 0, trial: b };
  }
  if (b.remainingResets <= 0) {
    return { ok: true, changed: false, message: "重置次数已用完，等待明天自动补满", balance: Number(before?.balance) || 0, trial: b };
  }
  await creditsRequest("/v1/account/bootstrap", { method: "POST", body: {}, token });
  const after = await creditsRequest("/v1/account/balance", { token });
  const a = trialOf(after?.trial);
  return {
    ok: true,
    changed: a.remainingCredits > b.remainingCredits,
    message: a.remainingCredits > b.remainingCredits ? "免费额度已重置" : "上游暂时没有重置（可能稍后自动补满）",
    balance: Number(after?.balance) || 0,
    trial: a,
  };
}
