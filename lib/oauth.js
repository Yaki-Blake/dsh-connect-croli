/**
 * dsh-connect-croli — OAuth PKCE browser sign-in (Host side)
 *
 * Clerk (clerk.croli.net) exposes a standard authorization_code + PKCE S256
 * flow and accepts a loopback redirect on 127.0.0.1 with any port. This module
 * owns one short-lived loopback server per sign-in attempt:
 *
 *   client → POST /oauth/start → { authorizeUrl, sessionId }
 *   client → window.open(authorizeUrl)  (system browser, user signs in)
 *   Clerk  → 302 http://127.0.0.1:<port>/callback?code=...&state=...
 *   client → GET  /oauth/status?sessionId=... → done/success
 */
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { oauthExchange } from "./accounts.js";

const CLIENT = "znV4SkcUsY1AektQ";
const AUTHORIZE = "https://clerk.croli.net/oauth/authorize";
/**
 * Croli's Clerk client (znV4SkcUsY1AektQ) only has `http://127.0.0.1/callback`
 * pre-registered — any PORT is accepted, but the path must be exactly
 * `/callback` and the host must be the literal `127.0.0.1` (localhost and
 * [::1] are rejected by Clerk's exact-match rule). Verified 2026-12-02 by
 * probing the authorize endpoint: `/oauth/callback` → 400 redirect_uri
 * mismatch; `/callback` on ports 1/12345/55141 → accepted.
 */
const CALLBACK_PATH = "/callback";
const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;
const SESSION_TTL_MS = 10 * 60 * 1000;

const sessions = new Map(); // sessionId -> { state, verifier, redirectUri, server, status, view, error, expires }

function sha(v) { return createHash("sha256").update(v).digest("base64url"); }
function page(title, body) {
  return `<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>${title}</title>` +
    `<style>body{font:14px/1.6 system-ui,sans-serif;max-width:520px;margin:12vh auto;padding:24px;color:#1b1c20}` +
    `h1{font-size:20px}.ok{color:#1a7f37}.bad{color:#d1242f}</style></head><body>` +
    `<h1 class="${title.includes("成功") ? "ok" : "bad"}">${title}</h1><p>${body}</p></body></html>`;
}
function cleanup(id) {
  const s = sessions.get(id);
  if (!s) return;
  try { s.server?.close(); } catch {}
  try { s.server?.closeIdleConnections?.(); } catch {}
  sessions.delete(id);
}
/** Periodically drop abandoned sessions (no timer kept alive). */
let sweeper = null;
function armSweeper() {
  if (sweeper) return;
  sweeper = setInterval(() => {
    const now = Date.now();
    for (const [id, s] of sessions) if (now > s.expires) cleanup(id);
    if (sessions.size === 0) { clearInterval(sweeper); sweeper = null; }
  }, 30_000);
  sweeper.unref?.();
}

/**
 * Begin a sign-in. Starts a loopback server and returns the URL to open.
 * @returns {Promise<{sessionId:string, authorizeUrl:string, redirectUri:string}>}
 */
export async function startSignIn({ storePath, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = sha(verifier);
  const state = randomBytes(32).toString("base64url");
  const sessionId = randomBytes(16).toString("hex");

  const server = createServer();
  const redirectUri = await new Promise((resolve, reject) => {
    const onErr = (e) => reject(e);
    server.once("error", onErr);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", onErr);
      const port = server.address().port;
      resolve(`http://127.0.0.1:${port}${CALLBACK_PATH}`);
    });
  });

  const session = {
    state, verifier, redirectUri, server,
    status: "pending", view: null, error: null,
    expires: Date.now() + Math.max(SESSION_TTL_MS, timeoutMs + 60_000),
  };
  sessions.set(sessionId, session);
  armSweeper();

  server.on("request", (req, res) => {
    const reply = (code, html) => {
      if (res.writableEnded) return;
      res.writeHead(code, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
        "content-security-policy": "default-src 'none'",
        connection: "close",
      });
      res.end(html);
    };
    try {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      if (url.pathname !== CALLBACK_PATH) return reply(404, page("登录回调未找到", "请回到 DSH 重试。"));
      const states = url.searchParams.getAll("state");
      if (states.length !== 1 || states[0] !== state) {
        return reply(400, page("登录未完成", "状态校验失败，请回到 DSH 重新发起登录。"));
      }
      const error = url.searchParams.get("error");
      const code = url.searchParams.get("code");
      if (error || !code) {
        session.status = "error";
        session.error = error ? `Croli 返回错误：${error}${url.searchParams.get("error_description") ? `（${url.searchParams.get("error_description")}）` : ""}` : "回调缺少授权码";
        reply(400, page("登录未完成", `${session.error}。请回到 DSH 重试。`));
        setTimeout(() => cleanup(sessionId), 1500);
        return;
      }
      reply(200, page("登录成功", "可以关闭这个窗口，回到 DSH 继续。"));
      oauthExchange({ code, redirectUri, verifier }, storePath).then(
        (view) => { session.status = "success"; session.view = view; },
        (e) => { session.status = "error"; session.error = String(e?.message || e); },
      ).finally(() => setTimeout(() => cleanup(sessionId), 1500));
    } catch (e) {
      session.status = "error";
      session.error = String(e?.message || e);
      reply(500, page("登录处理失败", `${session.error}。请回到 DSH 重试。`));
    }
  });

  const u = new URL(AUTHORIZE);
  u.searchParams.set("client_id", CLIENT);
  u.searchParams.set("redirect_uri", redirectUri);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("scope", "profile email offline_access");
  u.searchParams.set("state", state);
  u.searchParams.set("code_challenge", challenge);
  u.searchParams.set("code_challenge_method", "S256");
  return { sessionId, authorizeUrl: u.toString(), redirectUri };
}

/** Poll an attempt. */
export function signInStatus(sessionId) {
  const s = sessions.get(sessionId);
  if (!s) return { status: "gone" };
  if (Date.now() > s.expires) { cleanup(sessionId); return { status: "expired" }; }
  return { status: s.status, ...(s.view ? { view: s.view } : {}), ...(s.error ? { error: s.error } : {}) };
}

/** Cancel an attempt. */
export function cancelSignIn(sessionId) {
  if (!sessions.has(sessionId)) return false;
  cleanup(sessionId);
  return true;
}
