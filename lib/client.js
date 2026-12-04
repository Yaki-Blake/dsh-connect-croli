/**
 * dsh-connect-croli — 客户端设置卡片
 *
 * 注册到「设置 → Croli」独立页，管理账号：
 *   ① 导入本机 Croli 登录态（最稳）
 *   ② 网页登录（Clerk PKCE，跳转浏览器，无需 Croli 常开）
 *   ③ 粘贴网关 Key（csk_，无续期）
 * 账号列表可切换/删除。所有数据来自 Host 路由，卡片不接触任何密钥。
 */
window.__ModuleLoader__.load({
  id: "dsh-connect-croli",
  factory: function (require) {
    var module = { exports: {} };
    var exports = module.exports;
    var React = require("react");

    var BASE = "/plugins/dsh-connect-croli";
    var CSS = [
      ".dsc-wrap{font:13px/1.6 system-ui,-apple-system,'Segoe UI',sans-serif;max-width:620px}",
      ".dsc-h{font-size:16px;font-weight:600;margin:0 0 4px}",
      ".dsc-sub{opacity:.7;font-size:12px;margin:0 0 16px}",
      ".dsc-sec{margin:0 0 20px;padding:14px 16px;border:1px solid rgba(127,127,127,.22);border-radius:10px}",
      ".dsc-sec h3{margin:0 0 10px;font-size:13px;font-weight:600}",
      ".dsc-row{display:flex;align-items:center;gap:8px;padding:8px 10px;border-radius:8px;background:rgba(127,127,127,.07);margin-bottom:6px}",
      ".dsc-row.active{outline:1px solid var(--dsw-alias-state-business-primary,#4d93f8)}",
      ".dsc-label{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
      ".dsc-badge{font-size:11px;opacity:.6}",
      ".dsc-btn{cursor:pointer;font:inherit;font-size:12px;padding:5px 11px;border-radius:6px;border:1px solid rgba(127,127,127,.35);background:transparent;color:inherit;white-space:nowrap}",
      ".dsc-btn:hover{background:rgba(127,127,127,.13)}",
      ".dsc-btn.primary{border-color:var(--dsw-alias-state-business-primary,#4d93f8);color:var(--dsw-alias-state-business-primary,#4d93f8)}",
      ".dsc-btn:disabled{opacity:.45;cursor:not-allowed}",
      ".dsc-actions{display:flex;flex-wrap:wrap;gap:8px}",
      ".dsc-input{width:100%;box-sizing:border-box;font:inherit;padding:7px 10px;margin:0 0 8px;border-radius:6px;border:1px solid rgba(127,127,127,.35);background:transparent;color:inherit}",
      ".dsc-msg{font-size:12px;margin:8px 0 0;min-height:18px}",
      ".dsc-msg.err{color:var(--dsw-alias-state-error-primary,#e5484d)}",
      ".dsc-msg.ok{color:#1a7f37}",
      ".dsc-empty{opacity:.6;font-size:12px;padding:6px 0}",
      ".dsc-kv{display:flex;justify-content:space-between;gap:12px;font-size:12px;padding:3px 0}",
      ".dsc-kv b{font-weight:600}",
      ".dsc-ask{border:1px dashed rgba(127,127,127,.45);border-radius:8px;padding:12px 14px}",
      ".dsc-overlay{position:fixed;inset:0;background:rgba(0,0,0,.38);display:flex;align-items:center;justify-content:center;z-index:9999}",
      ".dsc-modal{background:Canvas;color:CanvasText;border:1px solid rgba(127,127,127,.35);border-radius:12px;padding:18px 20px;width:min(400px,calc(100vw - 48px));box-shadow:0 16px 48px rgba(0,0,0,.4)}",
      ".dsc-ask-q{margin:0 0 4px;font-size:13px;font-weight:600}",
      ".dsc-link{color:var(--dsw-alias-state-business-primary,#4d93f8);cursor:pointer;text-decoration:underline;font-size:12px}",
    ].join("\n");

    function ensureStyles() {
      try {
        if (typeof document === "undefined" || !document.head) return;
        if (document.querySelector('style[data-plugin-css="dsh-connect-croli"]')) return;
        var s = document.createElement("style");
        s.setAttribute("data-plugin-css", "dsh-connect-croli");
        s.textContent = CSS;
        document.head.appendChild(s);
      } catch (e) {}
    }
    ensureStyles();

    async function api(path, opts) {
      opts = opts || {};
      var r = await fetch(BASE + path, {
        method: opts.method || "GET",
        headers: { accept: "application/json", "content-type": "application/json" },
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      });
      var data = await r.json().catch(function () { return { error: "HTTP " + r.status }; });
      if (!r.ok) throw new Error(data.error || ("HTTP " + r.status));
      return data;
    }

    var KIND_LABEL = { imported: "本机登录态", oauth: "网页登录", manual: "网关 Key" };
    var INVITE_URL = "https://www.croli.net/?code=DB4GL1WAA8";

    function fmtNum(n) {
      try { return Number(n || 0).toLocaleString(); } catch (e) { return String(n || 0); }
    }
    function fmtTime(iso) {
      if (!iso) return "—";
      try { return new Date(iso).toLocaleString(); } catch (e) { return iso; }
    }

    var MODELS = [
      { id: "gpt-6.1-sol", name: "GPT-6.1 Sol" },
      { id: "gpt-6-luna", name: "GPT-6 Luna" },
      { id: "claude-opus-5.5", name: "Claude Opus 5.5" },
      { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5" },
      { id: "grok-4.6", name: "Grok 4.6" },
    ];
    function selectedIds(scope) {
      var value = scope && scope.getSnapshot().value;
      var ids = value && value.enabledModelIds;
      if (ids && typeof ids.get === "function") ids = ids.get();
      return Array.isArray(ids) && ids.length ? ids.slice() : MODELS.map(function (m) { return m.id; });
    }
    function CroliModelsCard(props) {
      var scope = props.settingsScope;
      var state = React.useState(function () { return selectedIds(scope); });
      var selected = state[0], setSelected = state[1];
      var busyState = React.useState(false), busy = busyState[0], setBusy = busyState[1];
      var msgState = React.useState(""), msg = msgState[0], setMsg = msgState[1];
      React.useEffect(function () {
        setSelected(selectedIds(scope));
        return scope && scope.subscribe(function () { setSelected(selectedIds(scope)); });
      }, [scope]);
      async function save() {
        if (!scope || !selected.length) return;
        setBusy(true); setMsg("");
        try {
          var ids = selected.slice();
          if (await scope.set("enabledModelIds", ids) === false) throw new Error("设置未写入");
          var readBack = selectedIds(scope);
          if (ids.length !== readBack.length || ids.some(function (id) { return readBack.indexOf(id) < 0; })) throw new Error("保存回读不一致，请重试");
          setMsg("已保存模型选择");
        } catch (error) { setMsg("保存失败：" + error.message); }
        finally { setBusy(false); }
      }
      return React.createElement("div", { className: "dsc-sec", "data-croli-model-selection": true },
        React.createElement("h3", null, "可选模型"),
        React.createElement("p", { className: "dsc-sub" }, "勾选要在模型选择器显示的 Croli 模型，至少保留一个。"),
        MODELS.map(function (model) {
          return React.createElement("label", { className: "dsc-row", key: model.id },
            React.createElement("input", { type: "checkbox", value: model.id, checked: selected.indexOf(model.id) >= 0, disabled: busy || !scope,
              onChange: function (event) {
                setMsg("");
                setSelected(event.target.checked ? selected.concat(model.id) : selected.filter(function (id) { return id !== model.id; }));
              } }),
            React.createElement("span", { className: "dsc-label" }, model.name));
        }),
        React.createElement("div", { className: "dsc-actions" },
          React.createElement("button", { className: "dsc-btn", disabled: busy || !scope, onClick: function () { setSelected(MODELS.map(function (m) { return m.id; })); setMsg(""); } }, "全选"),
          React.createElement("button", { className: "dsc-btn primary", disabled: busy || !scope || !selected.length, onClick: save }, busy ? "保存中…" : "保存模型选择")),
        React.createElement("p", { className: "dsc-msg", role: "status" }, !scope ? "正在连接模型设置…" : !selected.length ? "请至少选择一个模型后保存" : msg));
    }

    function CroliAccountsCard(props) {
      var state = React.useState(null);
      var view = state[0], setView = state[1];
      var msgState = React.useState(null);
      var msg = msgState[0], setMsg = msgState[1];
      var busyState = React.useState(false);
      var busy = busyState[0], setBusy = busyState[1];
      var keyState = React.useState("");
      var keyInput = keyState[0], setKeyInput = keyState[1];
      var loginState = React.useState(null); // { sessionId, phase }
      var login = loginState[0], setLogin = loginState[1];
      var askState = React.useState(false);
      var asking = askState[0], setAsking = askState[1];
      var creditState = React.useState(null);
      var credits = creditState[0], setCredits = creditState[1];
      var creditBusyState = React.useState(false);
      var creditBusy = creditBusyState[0], setCreditBusy = creditBusyState[1];
      var pollRef = React.useRef(null);

      var reload = React.useCallback(async function () {
        try { setView(await api("/accounts")); }
        catch (e) { setView({ activeId: "", accounts: [] }); }
      }, []);
      var loadCredits = React.useCallback(async function () {
        try { setCredits(await api("/credits")); }
        catch (e) { setCredits({ error: e.message }); }
      }, []);
      React.useEffect(function () { reload(); loadCredits(); }, [reload, loadCredits]);
      React.useEffect(function () { return function () { if (pollRef.current) clearInterval(pollRef.current); }; }, []);

      function say(text, kind) { setMsg({ text: text, kind: kind || "" }); }

      var onImport = React.useCallback(async function () {
        setBusy(true); say("正在导入本机登录态…");
        try {
          var v = await api("/accounts/import", { method: "POST" });
          setView(v); say("已导入本机 Croli 登录态", "ok");
          loadCredits();
        } catch (e) { say("导入失败：" + e.message, "err"); }
        finally { setBusy(false); }
      }, [loadCredits]);

      var onManual = React.useCallback(async function () {
        var k = (keyInput || "").trim();
        if (!k) { say("请先粘贴 csk_ 网关 Key", "err"); return; }
        setBusy(true); say("正在保存网关 Key…");
        try {
          var v = await api("/accounts/manual", { method: "POST", body: { key: k } });
          setView(v); setKeyInput(""); say("已保存网关 Key", "ok");
          loadCredits();
        } catch (e) { say("保存失败：" + e.message, "err"); }
        finally { setBusy(false); }
      }, [keyInput, loadCredits]);

      var onActivate = React.useCallback(async function (id) {
        setBusy(true);
        try { setView(await api("/accounts/active", { method: "POST", body: { id: id } })); say("已切换账号", "ok"); }
        catch (e) { say("切换失败：" + e.message, "err"); }
        finally { setBusy(false); }
      }, []);

      var onRemove = React.useCallback(async function (id) {
        setBusy(true);
        try { setView(await api("/accounts/remove", { method: "POST", body: { id: id } })); say("已删除账号", "ok"); }
        catch (e) { say("删除失败：" + e.message, "err"); }
        finally { setBusy(false); }
      }, []);

      var onWebLogin = React.useCallback(async function () {
        setBusy(true); setAsking(false); say("正在准备网页登录…");
        // 用户手势内同步开占位窗口，避开弹窗拦截。
        var popup = null;
        try { popup = window.open("", "_blank"); } catch (e) {}
        try {
          var started = await api("/oauth/start", { method: "POST" });
          if (popup) { try { popup.location.href = started.authorizeUrl; } catch (e) {} }
          else window.open(started.authorizeUrl, "_blank");
          setLogin({ sessionId: started.sessionId, phase: "waiting" });
          say("已在浏览器打开登录页；完成后本页会自动更新。");
          if (pollRef.current) clearInterval(pollRef.current);
          var ticks = 0;
          pollRef.current = setInterval(async function () {
            ticks++;
            try {
              var st = await api("/oauth/status?sessionId=" + encodeURIComponent(started.sessionId));
              if (st.status === "success") {
                clearInterval(pollRef.current); pollRef.current = null;
                setLogin(null); setBusy(false);
                await reload(); loadCredits(); say("网页登录成功，账号已添加", "ok");
                if (popup) { try { popup.close(); } catch (e) {} }
              } else if (st.status === "error" || st.status === "gone" || st.status === "expired" || ticks > 200) {
                clearInterval(pollRef.current); pollRef.current = null;
                setLogin(null); setBusy(false);
                say("登录未完成：" + (st.error || "超时或取消"), "err");
              }
            } catch (e) {}
          }, 1500);
        } catch (e) {
          setBusy(false);
          if (popup) { try { popup.close(); } catch (x) {} }
          say("启动登录失败：" + e.message, "err");
        }
      }, [reload]);

      var onRegister = React.useCallback(function () {
        try { window.open(INVITE_URL, "_blank", "noopener,noreferrer"); } catch (e) {}
        setAsking(false);
        say("已打开注册页；注册完成后回来点「有，去登录」即可。");
      }, []);

      var onResetCredits = React.useCallback(async function () {
        setCreditBusy(true);
        try {
          var r = await api("/credits/reset", { method: "POST" });
          say(r.message || (r.changed ? "免费额度已重置" : "没有需要重置的额度"), r.changed ? "ok" : "");
          await loadCredits();
        } catch (e) { say("重置失败：" + e.message, "err"); }
        finally { setCreditBusy(false); }
      }, [loadCredits]);

      var accounts = (view && view.accounts) || [];
      var trial = credits && credits.trial ? credits.trial : null;
      var creditRows = null;
      if (credits && credits.error) {
        creditRows = React.createElement("div", { className: "dsc-empty" }, "积分不可用：" + credits.error);
      } else if (!credits) {
        creditRows = React.createElement("div", { className: "dsc-empty" }, "正在读取积分…");
      } else if (trial) {
        creditRows = React.createElement("div", null,
          React.createElement("div", { className: "dsc-kv" }, React.createElement("span", null, "积分余额"), React.createElement("b", null, fmtNum(credits.balance))),
          React.createElement("div", { className: "dsc-kv" }, React.createElement("span", null, "今日免费额度"), React.createElement("b", null, fmtNum(trial.remainingCredits) + " / " + fmtNum(trial.dailyLimitCredits))),
          React.createElement("div", { className: "dsc-kv" }, React.createElement("span", null, "今日已用"), React.createElement("span", null, fmtNum(trial.usedCredits))),
          React.createElement("div", { className: "dsc-kv" }, React.createElement("span", null, "还能重置"), React.createElement("span", null, fmtNum(trial.remainingResets) + " 次")),
          React.createElement("div", { className: "dsc-kv" }, React.createElement("span", null, "下次自动补满"), React.createElement("span", null, fmtTime(trial.nextResetAt))),
          React.createElement("div", { className: "dsc-kv" }, React.createElement("span", null, "试用截止"), React.createElement("span", null, fmtTime(trial.endsAt)))
        );
      }
      return React.createElement("div", { className: "dsc-wrap" },
        React.createElement("h2", { className: "dsc-h" }, "Croli 模型账号"),
        React.createElement(CroliModelsCard, { settingsScope: props && props.settingsScope }),
        React.createElement("p", { className: "dsc-sub" }, "接入 Croli 免费多模型网关。账号只需配置一次，之后 Croli 客户端无需常开。"),

        React.createElement("div", { className: "dsc-sec" },
          React.createElement("h3", null, "积分"),
          creditRows,
          React.createElement("div", { className: "dsc-actions", style: { marginTop: "10px" } },
            React.createElement("button", { className: "dsc-btn", disabled: creditBusy, onClick: loadCredits }, "刷新"),
            React.createElement("button", {
              className: "dsc-btn", disabled: creditBusy || !trial || trial.remainingCredits > 0 || trial.remainingResets <= 0,
              onClick: onResetCredits,
            }, "重置免费额度"),
            React.createElement("span", { className: "dsc-link", onClick: onRegister }, "邀请链接")
          ),
          React.createElement("p", { className: "dsc-sub", style: { margin: "8px 0 0" } },
            "额度用完后可手动重置补满（会消耗一次重置机会）；把邀请链接发给朋友，双方都能拿积分。")
        ),

        React.createElement("div", { className: "dsc-sec" },
          React.createElement("h3", null, "已添加的账号"),
          accounts.length === 0
            ? React.createElement("div", { className: "dsc-empty" }, "还没有账号，请用下面的任一方式添加。")
            : accounts.map(function (a) {
                return React.createElement("div", { key: a.id, className: "dsc-row" + (a.active ? " active" : "") },
                  React.createElement("span", { className: "dsc-label", title: a.label }, a.label),
                  React.createElement("span", { className: "dsc-badge" }, KIND_LABEL[a.kind] || a.kind),
                  a.active
                    ? React.createElement("span", { className: "dsc-badge" }, "使用中")
                    : React.createElement("button", { className: "dsc-btn", disabled: busy, onClick: function () { onActivate(a.id); } }, "使用"),
                  React.createElement("button", { className: "dsc-btn", disabled: busy, onClick: function () { onRemove(a.id); } }, "删除")
                );
              })
        ),

        React.createElement("div", { className: "dsc-sec" },
          React.createElement("h3", null, "添加账号"),
          React.createElement("div", { className: "dsc-actions" },
            React.createElement("button", { className: "dsc-btn primary", disabled: busy, onClick: function () { setAsking(true); } }, "添加账号"),
            React.createElement("button", { className: "dsc-btn", disabled: busy, onClick: onImport }, "导入本机登录态")
          ),
          React.createElement("p", { className: "dsc-sub", style: { margin: "8px 0 12px" } },
            "网页登录：跳转浏览器用 Croli 账号登录，登录后自动回来。导入本机：从已登录的 Croli 客户端读取登录态（需先登录一次）。"),
          React.createElement("input", {
            className: "dsc-input", type: "text", placeholder: "或粘贴 csk_ 网关 Key（手动模式，不会自动续期）",
            value: keyInput, onChange: function (e) { setKeyInput(e.target.value); },
          }),
          React.createElement("button", { className: "dsc-btn", disabled: busy, onClick: onManual }, "保存网关 Key")
        ),

        React.createElement("p", { className: "dsc-msg " + (msg ? msg.kind : "") }, msg ? msg.text : ""),

        asking
          ? React.createElement("div", {
              className: "dsc-overlay",
              onClick: function (e) { if (e.target === e.currentTarget) setAsking(false); },
            },
              React.createElement("div", { className: "dsc-modal" },
                React.createElement("p", { className: "dsc-ask-q" }, "你有 Croli 账号吗？"),
                React.createElement("p", { className: "dsc-sub", style: { margin: "0 0 14px" } },
                  "没有账号的话，先通过邀请链接注册（双方都能拿积分），注册完再回来点「有，去登录」。"),
                React.createElement("div", { className: "dsc-actions" },
                  React.createElement("button", { className: "dsc-btn primary", disabled: busy, onClick: onWebLogin }, "有，去登录"),
                  React.createElement("button", { className: "dsc-btn", onClick: onRegister }, "没有，去注册"),
                  React.createElement("button", { className: "dsc-btn", onClick: function () { setAsking(false); } }, "取消")
                )
              )
            )
          : null
      );
    }

    function apply(ctx) {
      try {
        ctx.slots.inject("settings.section", function () {
          var forms = ctx.get ? ctx.get("configForms") : ctx.configForms;
          var candidates = ["include:dsh-connect-croli", "dsh-connect-croli"];
          function register(scope) {
            return ctx.slots.register({
              name: "settings.section",
              id: "dsh-connect-croli",
              order: 45,
              label: function () { return "Croli"; },
              inject: function () { return { settingsScope: scope }; },
            }, CroliAccountsCard);
          }
          var release = register();
          if (forms && typeof forms.whileServed === "function") {
            var unbind = forms.whileServed(candidates, function (served) {
              var ns = candidates.find(function (candidate) { return served.has(candidate); });
              if (release) release();
              release = register(forms.get(ns));
              return function () { if (release) release(); release = register(); };
            });
            return function () { unbind(); if (release) release(); };
          }
          return release;
        });
      } catch (error) {
        try { console.error("[dsh-connect-croli] 设置卡片注册失败（不影响模型provider）：", error); } catch (e) {}
      }
    }

    exports.apply = apply;
    exports.inject = ["slots", "configForms"];
    exports.name = "dsh-connect-croli";
    exports.CroliAccountsCard = CroliAccountsCard;
    return module.exports;
  },
});
