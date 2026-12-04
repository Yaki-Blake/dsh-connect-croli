/**
 * dsh-connect-croli — expose Croli's free multi-model gateway inside DSH.
 *
 * Design (why a loopback shim):
 *   Croli's gateway signs every request with an ECDSA device key stored in the
 *   Windows Credential Manager. The signature covers a SHA-256 of the request
 *   BODY, so a header-only hook cannot sign — we need the full body. A local
 *   loopback HTTP shim is therefore the integration point: pi-ai posts the
 *   complete OpenAI-compatible request to it, the shim signs and forwards to
 *   the gateway, then pipes the standard OpenAI SSE stream straight back.
 *
 * No Croli process is required at chat time. The device key is read once from
 * the credential store and the Clerk token is exchanged for a gateway (`csk_`)
 * key on demand and cached in memory only (no key is written to disk).
 */

import z from "@deepseek-ai/schemastery";
import { createHash, createPrivateKey, createPublicKey, randomBytes, sign, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import https from "node:https";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createProvider } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { PiAiAdapter } from "@deepseek-ai/dsh-llm-pi-ai";
import {
  publicView, importDesktop, manualKey, setActive as setActiveAccount,
  removeAccount, resolveGatewayKey, invalidateGatewayKey,
  creditsSnapshot, resetTrialQuota,
} from "./accounts.js";
import { startSignIn, signInStatus, cancelSignIn } from "./oauth.js";

const PLUGIN_ID = "dsh-connect-croli";
const name = PLUGIN_ID;
const inject = ["llm"];
const PROVIDER = "croli";
const DISPLAY = "Croli";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0";
const BASE = "https://ds.croli.net/v1";
const RELAY = "https://api.croli.net/relay/api/relay/search";
const CORE = ["DeepSeek-V4.1-Flash", "claude-opus-5.5"];
const NO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const REQUEST_IMAGE_BUDGETS = {
  maxRequestImageBytes: 20971520,
  requestImagePixelBudget: 4194304,
  requestImageMaxBytes: 1048576,
  maxRequestImages: 50,
  imageOffloadCountQuantum: 10,
};
const REQUEST_BODY_LIMIT = 32 * 1024 * 1024;

/** Chat-capable models the gateway accepts. Image-only models are excluded. */
const MODELS = [
  { id: "gpt-6.1-sol", name: "GPT-6.1 Sol", ctx: 1000000, max: 128000 },
  { id: "gpt-6-luna", name: "GPT-6 Luna", ctx: 1000000, max: 128000 },
  { id: "claude-opus-5.5", name: "Claude Opus 5.5", ctx: 1000000, max: 128000, reasoning: true },
  { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", ctx: 1000000, max: 128000, reasoning: true },
  { id: "grok-4.6", name: "Grok 4.6", ctx: 1000000, max: 128000 },
];

function asVolatile(schema) {
  return typeof schema?.volatile === "function" ? schema.volatile() : schema;
}

const Config = z.object({
  enabledModelIds: asVolatile(z.array(z.string()).default([])).description(
    "在 DSH 模型选择器里显示哪些 Croli 模型。留空表示全部显示。",
  ),
});

function settingsNamespaceOf(ctx) {
  return ctx.fiber?.entry?.options?.id ?? PLUGIN_ID;
}
function enabledIdsOf(config) {
  const value = config?.enabledModelIds;
  const ids = typeof value?.get === "function" ? value.get() : value;
  return Array.isArray(ids) ? ids : [];
}

/* ------------------------------------------------------------------ *
 * Device credential + signature
 * ------------------------------------------------------------------ */

const CRED_PS = String.raw`
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices; using System.Text;
public class CroliCred {
 [DllImport("advapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)] public static extern bool CredRead(string t,int ty,int f,out IntPtr c);
 [DllImport("advapi32.dll")] public static extern void CredFree(IntPtr c);
 [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] public struct C { public int Flags; public int Type; public IntPtr TargetName; public IntPtr Comment; public long LastWritten; public int CredentialBlobSize; public IntPtr CredentialBlob; public int Persist; public int AttributeCount; public IntPtr Attributes; public IntPtr TargetAlias; public IntPtr UserName; }
 public static string Read(string t){ IntPtr p; if(!CredRead(t,1,0,out p))return null; try{ C c=(C)Marshal.PtrToStructure(p,typeof(C)); byte[] b=new byte[c.CredentialBlobSize]; Marshal.Copy(c.CredentialBlob,b,0,c.CredentialBlobSize); return Encoding.Unicode.GetString(b);}finally{CredFree(p);} }
}
"@
[Console]::Out.Write([CroliCred]::Read("secret:free-device-key.croli"))
`;

function readDeviceKey() {
  const out = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", CRED_PS], {
    encoding: "utf8", timeout: 20000, windowsHide: true,
  });
  return String(out || "").trim();
}

const sha256hex = (data) => createHash("sha256").update(data).digest("hex");

function deviceIdentity(b64) {
  const key = createPrivateKey({ key: Buffer.from(b64, "base64"), format: "der", type: "pkcs8" });
  const jwk = createPublicKey(key).export({ format: "jwk" });
  const raw = Buffer.concat([Buffer.from("04", "hex"), Buffer.from(jwk.x, "base64url"), Buffer.from(jwk.y, "base64url")]);
  return { key, deviceId: sha256hex(raw) };
}

function signHeaders({ sk, method, url, body, device }) {
  const pathname = new URL(url).pathname;
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = randomBytes(16).toString("hex");
  const bodyBytes = body == null ? Buffer.alloc(0) : Buffer.isBuffer(body) ? body : Buffer.from(body, "utf8");
  const canonical = [method.toUpperCase(), pathname, timestamp, nonce, sha256hex(bodyBytes), sha256hex(Buffer.from(sk, "utf8"))].join("\n");
  const signature = sign("sha256", Buffer.from(canonical, "utf8"), { key: device.key, dsaEncoding: "der" }).toString("base64url");
  return {
    "x-croli-device-id": device.deviceId,
    "x-croli-timestamp": timestamp,
    "x-croli-nonce": nonce,
    "x-croli-signature": signature,
  };
}

/* ------------------------------------------------------------------ *
 * Gateway key (memory-only cache)
 * ------------------------------------------------------------------ */

function httpsRequest(url, { method = "GET", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = https.request({ hostname: u.hostname, path: u.pathname + u.search, method, headers, agent: false }, (res) => {
      let data = "";
      res.on("data", (c) => (data += c));
      res.on("end", () => resolve({ status: res.statusCode || 0, headers: res.headers, body: data }));
    });
    req.setTimeout(25000, () => req.destroy(new Error("gateway timeout")));
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

let deviceCache;
let keyCache; // { sk, at }

function getDevice() {
  if (!deviceCache) {
    const b64 = readDeviceKey();
    if (!b64.startsWith("M")) throw new Error("未能读取 Croli 设备私钥；请确认已在 Croli 客户端登录并注册设备");
    deviceCache = deviceIdentity(b64);
  }
  return deviceCache;
}

async function getGatewayKey(force = false) {
  try {
    return await resolveGatewayKey({ force });
  } catch (error) {
    const msg = String(error?.message || "");
    // Smooth migration: an install predating the account system has no record
    // yet. Import the local desktop login once, transparently.
    if (msg.includes("还没有账号")) {
      await importDesktop();
      return await resolveGatewayKey({ force });
    }
    throw error;
  }
}

/* ------------------------------------------------------------------ *
 * Loopback shim
 * ------------------------------------------------------------------ */

function writeJson(res, status, body) {
  if (res.writableEnded || res.destroyed) return;
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let over = false;
    req.on("data", (chunk) => {
      if (over) return;
      size += chunk.length;
      if (size > limit) {
        over = true;
        reject(new Error("request body too large"));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => { if (!over) resolve(Buffer.concat(chunks)); });
    req.on("error", reject);
  });
}

function loopbackOk(value) {
  if (value === undefined) return true;
  return /(^|\s)(127\.0\.0\.1|localhost|\[::1\])/i.test(String(value));
}

function checkAuthorization(req, expected) {
  const header = req.headers.authorization;
  if (typeof header !== "string") return false;
  const match = /^Bearer (.+)$/.exec(header);
  if (!match) return false;
  const actual = Buffer.from(match[1] || "");
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}

/** Forward one request to the gateway and stream the response back verbatim. */
function forward(url, headers, bodyBuf, res, isStream) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const upstream = https.request({ hostname: u.hostname, path: u.pathname + u.search, method: "POST", headers, agent: false }, (gateway) => {
      const status = gateway.statusCode || 502;
      const ct = gateway.headers["content-type"] || (isStream ? "text/event-stream" : "application/json");
      if (status >= 200 && status < 300) {
        res.writeHead(status, {
          "content-type": ct,
          "cache-control": "no-cache",
          connection: "keep-alive",
          "x-accel-buffering": "no",
        });
        gateway.on("data", (c) => { if (!res.destroyed) res.write(c); });
        gateway.on("end", () => { if (!res.destroyed) res.end(); resolve(); });
        gateway.on("error", () => { if (!res.destroyed) res.end(); resolve(); });
      } else {
        let data = "";
        gateway.on("data", (c) => (data += c));
        gateway.on("end", () => {
          writeJson(res, status, { error: { message: data.slice(0, 500) || `gateway ${status}`, code: "upstream_error", type: "croli_error" } });
          resolve();
        });
        gateway.on("error", reject);
      }
    });
    upstream.setTimeout(300000, () => upstream.destroy(new Error("gateway stream timeout")));
    upstream.on("error", reject);
    if (bodyBuf) upstream.write(bodyBuf);
    upstream.end();
  });
}

function createCroliShim(logger = () => {}) {
  const secret = randomBytes(32).toString("base64url");
  const secretBuf = Buffer.from(secret);
  let baseUrlValue = "";
  let closeFn = async () => {};

  const ready = new Promise((resolveReady, rejectReady) => {
    const server = createServer((req, res) => {
      handleRequest(req, res).catch((error) => {
        logger("croli shim error:", error?.message || error);
        if (!res.writableEnded) {
          writeJson(res, 502, { error: { message: String(error?.message || error), code: "upstream_error", type: "croli_error" } });
        }
      });
    });
    server.on("error", rejectReady);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      baseUrlValue = `http://127.0.0.1:${addr.port}`;
      resolveReady();
    });
    closeFn = () => new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  });

  async function handleRequest(req, res) {
    const host = req.headers.host || "";
    if (!/^127\.0\.0\.1:\d+$/.test(host)) {
      writeJson(res, 403, { error: { message: "bad host", code: "host_not_allowed" } });
      return;
    }
    if (!loopbackOk(req.headers.origin)) {
      writeJson(res, 403, { error: { message: "loopback origin required", code: "origin_not_allowed" } });
      return;
    }
    if (!checkAuthorization(req, secretBuf)) {
      writeJson(res, 401, { error: { message: "invalid api key", code: "invalid_api_key" } });
      return;
    }
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (req.method === "GET" && (url.pathname === "/healthz" || url.pathname === "/healthz/")) {
      writeJson(res, 200, { ok: true });
      return;
    }
    if (req.method === "GET" && url.pathname === "/v1/models") {
      writeJson(res, 200, { object: "list", data: MODELS.map((m) => ({ id: m.id, object: "model", owned_by: "croli" })) });
      return;
    }
    if (req.method === "POST" && url.pathname === "/v1/chat/completions") {
      let bodyBuf;
      try {
        bodyBuf = await readBody(req, REQUEST_BODY_LIMIT);
      } catch (error) {
        writeJson(res, error.message === "request body too large" ? 413 : 400, { error: { message: error.message, code: "invalid_request_error" } });
        return;
      }
      let body;
      try {
        body = JSON.parse(bodyBuf.toString("utf8"));
      } catch {
        writeJson(res, 400, { error: { message: "invalid JSON body", code: "invalid_request_error" } });
        return;
      }
      if (!Array.isArray(body.messages) || body.messages.length === 0) {
        writeJson(res, 400, { error: { message: "messages is required", code: "invalid_request_error" } });
        return;
      }
      try {
        const sk = await getGatewayKey();
        const device = getDevice();
        const target = `${BASE}/chat/completions`;
        const isStream = body.stream !== false;
        const headers = {
          "user-agent": UA,
          accept: isStream ? "text/event-stream" : "application/json",
          "content-type": "application/json",
          authorization: `Bearer ${sk}`,
          ...signHeaders({ sk, method: "POST", url: target, body: bodyBuf, device }),
        };
        const controller = new AbortController();
        res.on("close", () => controller.abort());
        if (res.destroyed) controller.abort();
        await forward(target, headers, bodyBuf, res, isStream);
      } catch (error) {
        // A stale gateway key is the one failure worth one automatic refresh.
        if (String(error?.message || "").includes("Croli 登录态已失效")) {
          try {
            const sk = await getGatewayKey(true);
            const device = getDevice();
            const target = `${BASE}/chat/completions`;
            const isStream = body.stream !== false;
            const headers = {
              "user-agent": UA,
              accept: isStream ? "text/event-stream" : "application/json",
              "content-type": "application/json",
              authorization: `Bearer ${sk}`,
              ...signHeaders({ sk, method: "POST", url: target, body: bodyBuf, device }),
            };
            await forward(target, headers, bodyBuf, res, isStream);
          } catch (retryError) {
            if (!res.writableEnded) writeJson(res, 502, { error: { message: String(retryError?.message || retryError), code: "upstream_error", type: "croli_error" } });
          }
          return;
        }
        if (!res.writableEnded) writeJson(res, 502, { error: { message: String(error?.message || error), code: "upstream_error", type: "croli_error" } });
      }
      return;
    }
    writeJson(res, 404, { error: { message: "not found", code: "invalid_request_error" } });
  }

  return {
    ready,
    get baseUrl() { return baseUrlValue; },
    secret,
    close: async () => { await closeFn(); },
  };
}

/* ------------------------------------------------------------------ *
 * pi-ai provider adapter
 * ------------------------------------------------------------------ */

const INERT_AUTH = {
  credentials: {
    async read() {},
    async list() { return []; },
    async modify() {},
  },
  authContext: {},
};

function discoveryModels(enabledIds) {
  const ids = enabledIds.length ? new Set(enabledIds) : null;
  return MODELS.filter((m) => !ids || ids.has(m.id)).map((m) => ({
    id: m.id,
    name: m.name,
    contextWindow: m.ctx,
    maxTokens: m.max,
    inputModalities: ["text"],
  }));
}

function createCroliAdapter({ shim, enabledIdsOf: getEnabled }) {
  const api = openAICompletionsApi();
  const buildModels = () => {
    const baseUrl = `${shim.baseUrl}/v1`;
    return discoveryModels(getEnabled()).map((m) => ({
      id: m.id,
      name: m.name,
      api: "openai-completions",
      provider: PROVIDER,
      baseUrl,
      input: ["text"],
      cost: NO_COST,
      contextWindow: m.contextWindow,
      maxTokens: m.maxTokens,
      reasoning: !!MODELS.find((x) => x.id === m.id)?.reasoning,
      compat: {
        supportsReasoningEffort: false,
        supportsDeveloperRole: false,
        sendSessionAffinityHeaders: true,
        sessionAffinityFormat: "openai",
        supportsMidConvoSystemMessages: false,
      },
    }));
  };
  const piProvider = {
    ...createProvider({
      id: PROVIDER,
      name: DISPLAY,
      auth: {
        apiKey: {
          name: "Croli shim token",
          async resolve({ credential }) {
            const apiKey = credential?.key;
            return { auth: apiKey ? { apiKey } : {}, source: "Croli shim token" };
          },
        },
      },
      models: buildModels(),
      api,
    }),
    getModels: () => buildModels(),
  };
  const configuredMaxTokens = new Map(MODELS.map((m) => [m.id, m.max]));
  const profile = {
    provider: PROVIDER,
    displayName: DISPLAY,
    streamIdleTimeoutMs: 300000,
    configuredMaxTokens,
    modelErrors: new Map(),
    ...REQUEST_IMAGE_BUDGETS,
    piProvider,
  };
  let profiles = new Map([[PROVIDER, profile]]);
  const adapter = new PiAiAdapter({
    profiles: () => profiles,
    auth: INERT_AUTH,
    resolveApiKey: async () => shim.secret,
  });
  return {
    adapter,
    invalidate: () => { profiles = new Map([[PROVIDER, profile]]); },
  };
}

/* ------------------------------------------------------------------ *
 * Account management web routes
 * ------------------------------------------------------------------ */

const ACCOUNT_BASE = "/plugins/dsh-connect-croli";

function sendJson(res, status, body) {
  if (res.writableEnded || res.destroyed) return;
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
  });
  res.end(JSON.stringify(body));
}
async function readJsonBody(req, limit = 64 * 1024) {
  const buf = await readBody(req, limit);
  return JSON.parse(buf.toString("utf8") || "{}");
}

/**
 * Mount the account routes on the Host web server. Returns a disposer.
 * All handlers are fail-closed: no credential value ever leaves the Host —
 * `publicView()` carries only ids, kinds, labels and configured flags.
 *
 * Every route asks the composition's `connection` service for a rejection
 * before doing anything else (`requestRejection`), exactly like the bundled
 * `open-in-app` host: that fence covers the Host/Origin checks that defeat DNS
 * rebinding and cross-site calls, plus the browser authentication cookie that
 * gates the DSH web GUI. Without it any page open in the user's browser could
 * read the account list or trigger a credential import. When the service is
 * absent the routes are not mounted at all, so the failure mode is "no
 * endpoints" rather than "open endpoints".
 */
function registerAccountRoutes(webCtx, { onChanged, connectionOf } = {}) {
  const webServer = webCtx?.webServer ?? webCtx;
  if (!webServer || typeof webServer.register !== "function") return () => {};
  const disposers = [];
  const changed = () => { try { onChanged?.(); } catch {} };
  const rejectRoute = (req, res) => {
    let rejection;
    let fence;
    try {
      fence = connectionOf?.();
      rejection = fence?.requestRejection(req);
    } catch {
      rejection = 403;
    }
    // No `connection` service means no trust fence at all: fail closed rather
    // than leave the route reachable without Host/Origin and cookie checks.
    if (fence === undefined) rejection = 403;
    if (rejection === undefined) return false;
    res.statusCode = rejection;
    res.end();
    return true;
  };
  const mount = (path, handler) => {
    try {
      const guarded = async (req, res) => {
        if (rejectRoute(req, res)) return;
        return handler(req, res);
      };
      const dispose = webServer.register({ kind: "exact", path, handler: guarded });
      if (typeof dispose === "function") disposers.push(dispose);
    } catch (error) {
      try { (webCtx.logger?.warn || console.warn)?.("[dsh-connect-croli] route mount failed", path, error?.message || error); } catch {}
    }
  };

  mount(`${ACCOUNT_BASE}/accounts`, async (req, res) => {
    if (req.method === "GET") return sendJson(res, 200, publicView());
    return sendJson(res, 405, { error: "method not allowed" });
  });

  mount(`${ACCOUNT_BASE}/accounts/import`, async (req, res) => {
    if (req.method !== "POST") return sendJson(res, 405, { error: "method not allowed" });
    try {
      const view = await importDesktop();
      invalidateGatewayKey();
      changed();
      return sendJson(res, 200, view);
    } catch (error) {
      return sendJson(res, 400, { error: String(error?.message || error) });
    }
  });

  mount(`${ACCOUNT_BASE}/accounts/manual`, async (req, res) => {
    if (req.method !== "POST") return sendJson(res, 405, { error: "method not allowed" });
    try {
      const body = await readJsonBody(req);
      const view = manualKey(body.key);
      invalidateGatewayKey();
      changed();
      return sendJson(res, 200, view);
    } catch (error) {
      return sendJson(res, 400, { error: String(error?.message || error) });
    }
  });

  mount(`${ACCOUNT_BASE}/accounts/active`, async (req, res) => {
    if (req.method !== "POST") return sendJson(res, 405, { error: "method not allowed" });
    try {
      const body = await readJsonBody(req);
      const view = setActiveAccount(body.id);
      invalidateGatewayKey();
      changed();
      return sendJson(res, 200, view);
    } catch (error) {
      return sendJson(res, 400, { error: String(error?.message || error) });
    }
  });

  mount(`${ACCOUNT_BASE}/accounts/remove`, async (req, res) => {
    if (req.method !== "POST") return sendJson(res, 405, { error: "method not allowed" });
    try {
      const body = await readJsonBody(req);
      const view = removeAccount(body.id);
      invalidateGatewayKey();
      changed();
      return sendJson(res, 200, view);
    } catch (error) {
      return sendJson(res, 400, { error: String(error?.message || error) });
    }
  });

  // Browser sign-in: start → open authorizeUrl → poll status.
  mount(`${ACCOUNT_BASE}/oauth/start`, async (req, res) => {
    if (req.method !== "POST") return sendJson(res, 405, { error: "method not allowed" });
    try {
      const started = await startSignIn({});
      return sendJson(res, 200, started);
    } catch (error) {
      return sendJson(res, 500, { error: String(error?.message || error) });
    }
  });
  mount(`${ACCOUNT_BASE}/oauth/status`, async (req, res) => {
    if (req.method !== "GET") return sendJson(res, 405, { error: "method not allowed" });
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const id = url.searchParams.get("sessionId") || "";
    const result = signInStatus(id);
    if (result.status === "success") { invalidateGatewayKey(); changed(); }
    return sendJson(res, 200, result);
  });
  mount(`${ACCOUNT_BASE}/oauth/cancel`, async (req, res) => {
    if (req.method !== "POST") return sendJson(res, 405, { error: "method not allowed" });
    try {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: cancelSignIn(body.sessionId) });
    } catch (error) {
      return sendJson(res, 400, { error: String(error?.message || error) });
    }
  });

  // Credits: balance + daily free allowance (read) and manual reset (write).
  mount(`${ACCOUNT_BASE}/credits`, async (req, res) => {
    if (req.method !== "GET") return sendJson(res, 405, { error: "method not allowed" });
    try {
      return sendJson(res, 200, await creditsSnapshot());
    } catch (error) {
      return sendJson(res, 400, { error: String(error?.message || error) });
    }
  });
  mount(`${ACCOUNT_BASE}/credits/reset`, async (req, res) => {
    if (req.method !== "POST") return sendJson(res, 405, { error: "method not allowed" });
    try {
      return sendJson(res, 200, await resetTrialQuota());
    } catch (error) {
      return sendJson(res, 400, { error: String(error?.message || error) });
    }
  });

  return () => { for (const dispose of disposers) { try { dispose(); } catch {} } };
}

/* ------------------------------------------------------------------ *
 * Entry
 * ------------------------------------------------------------------ */

function apply(ctx, config = { enabledModelIds: [] }) {
  let enabled = enabledIdsOf(config);
  let invalidate = () => {};
  let adapterRelease;
  let directoryRelease;
  let discoveryRelease;
  let disposed = false;
  const logger = (...args) => { try { ctx.logger?.warn?.("[dsh-connect-croli]", ...args); } catch {} };
  const settingsNs = settingsNamespaceOf(ctx);
  const shim = createCroliShim(logger);

  ctx.effect(() => () => {
    disposed = true;
    adapterRelease?.();
    directoryRelease?.();
    discoveryRelease?.();
    shim?.close();
  });

  // Register only after the loopback port is assigned, so the model
  // descriptors carry a real baseUrl from the first snapshot (qoder pattern).
  shim.ready.then(() => {
    if (disposed) return;
    try {
      const built = createCroliAdapter({ shim, enabledIdsOf: () => enabled });
      invalidate = built.invalidate;
      adapterRelease = ctx.llm.registerAdapter([PROVIDER], built.adapter);
      directoryRelease = ctx.llm.registerConfigurableProviders([{
        provider: PROVIDER,
        displayName: DISPLAY,
        settingsNs,
        settingsPath: [],
        declared: false,
      }]);
      discoveryRelease = ctx.llm.registerModelDiscovery(settingsNs, async (request) => {
        if (request.provider !== undefined && request.provider !== PROVIDER) return [];
        return discoveryModels(enabled);
      });
    } catch (error) {
      logger("provider registration failed:", error?.message || error);
      return;
    }
  }).catch((error) => {
    logger("loopback endpoint failed to start:", error?.message || error);
  });

  // Settings presentation (optional): only if the host exposes it.
  if (typeof ctx.inject === "function") {
    try {
      const presentationOwner = ctx.fiber;
      ctx.inject(["settings"], (settingsCtx) => {
        if (typeof settingsCtx.settings?.configure !== "function") return;
        const claim = () => settingsCtx.settings.configure({ auto: false }, presentationOwner);
        if (typeof settingsCtx.effect === "function") settingsCtx.effect.call(settingsCtx, claim);
        else claim();
      });
    } catch {}
    try {
      ctx.on("loader/volatile-update", () => {
        if (disposed) return;
        enabled = enabledIdsOf(config);
        invalidate();
        adapterRelease?.replace?.([PROVIDER]);
      });
    } catch {}
    // Account management routes (three sign-in entries + switch/remove).
    // `connection` is injected as a hard dependency: its `requestRejection` is
    // the only thing gating these routes, so mounting them without it would
    // expose the account endpoints to any page in the user's browser.
    try {
      ctx.inject(["webServer", "connection"], (webCtx) => {
        const connectionOf = () => webCtx.connection;
        const dispose = registerAccountRoutes(webCtx, {
          onChanged: () => { invalidate(); },
          connectionOf,
        });
        ctx.effect(() => dispose);
      });
    } catch (error) {
      logger("account routes registration failed:", error?.message || error);
    }
  }
}

export { Config, apply, inject, name };
export default { name, inject, Config, apply };
