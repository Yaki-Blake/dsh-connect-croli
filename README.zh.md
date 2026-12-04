# dsh-connect-croli

中文 | [English](README.md)

把 **Croli** 的模型接进 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（`dsh`），当成普通模型供应商用，而且**不用一直开着 Croli 客户端**。

插件在本地起一个 OpenAI 兼容的签名转发层：用官方客户端存放在 Windows 凭据管理器里的设备私钥，对每个请求签名后转发到 Croli 网关。设置页可以管理多个账号（网页登录 / 导入本机登录态 / 粘贴网关 Key），并显示积分余额、每日免费额度与重置次数。

## 功能

- **模型供应商 `croli`** —— 模型列表里出现 5 个：`gpt-6.1-sol`、`gpt-6-luna`、`claude-opus-5.5`、`claude-sonnet-5-5`、`grok-4.6`（1M 上下文，最大输出 128K）。流式输出与工具调用按标准 OpenAI 分片透传。
- **本地签名转发** —— `127.0.0.1:<随机端口>` 上的回环 HTTP 服务，DSH 的模型适配器连它，它按请求体算好四个 `x-croli-*` 签名头再转发到 `https://ds.croli.net/v1`。
- **账号池** —— 设置 → Croli 里三种添加方式，可随时切换：
  1. **网页登录**（Clerk OAuth + PKCE + 回环回调）——跳浏览器，登录完自动回来；
  2. **导入本机登录态** —— 直接读 Croli 客户端已存的 Clerk token 换网关 Key；
  3. **粘贴网关 Key**（`csk_…`）——手动模式，不自动续期。
- **积分** —— 余额、今日免费额度（已用 / 上限 / 可重置次数）、下次补满时间、最近流水，以及「重置免费额度」（只在额度真的用完时才会动）。
- **配置里不落密钥** —— 账号 token 存在 `~/.dsh/dsh-connect-croli.accounts.json`，插件不往 DSH 设置、日志或模型目录里写密钥。

## 环境要求

- Windows 10/11（设备私钥走 Windows 凭据管理器读取）。
- 本机装过 **Croli** 官方客户端并登录过一次，确保凭据管理器里有 `secret:free-device-key.croli`。之后不需要 Croli 常开。
- DeepSeek Harness `0.2.x`（在 `0.2.2-rc.5` 上实测）。
- Node.js 22.19+ 或 24+。

## 安装

```sh
dsh plugin --profile <profile> add dsh-connect-croli
```

从 GitHub 源码装：

```sh
dsh plugin --profile <profile> add github:Yaki-Blake/dsh-connect-croli
```

或用 GitHub Release 上的预构建包：

```sh
dsh plugin --profile <profile> add https://github.com/Yaki-Blake/dsh-connect-croli/releases/latest/download/dsh-connect-croli.tgz
```

装完重启 DSH，打开 **设置 → Croli**。

## 使用

1. 设置 → Croli → **添加账号**；
2. 弹窗问「你有 Croli 账号吗？」：
   - **有，去登录** → 浏览器打开 Croli 登录页，授权后账号自动加进来；
   - **没有，去注册** → 新标签页打开邀请链接，注册完回来再登录；
   - **导入本机登录态** → 用桌面端已经登录过的会话；
   - 也可以直接粘贴 `csk_…` 网关 Key。
3. 账号列表里点「使用」切换当前账号；
4. 在输入框的模型选择器里选 `croli/…` 模型。

「积分」区打开即刷新；「重置免费额度」会消耗一次重置机会，额度还有剩余时按钮不生效（会提示不需要重置）。

## 工作原理

- **设备身份**：从凭据管理器读 PKCS#8 ECDSA P-256 私钥，设备 id = 公钥 `sha256(0x04 || x || y)`。
- **签名**：`[方法, 路径, 时间戳, nonce, sha256(请求体), sha256(网关Key)]` 用 `\n` 连接后做 SHA-256 ECDSA（DER，base64url）。
- **网关 Key**：用账号的 Clerk token 走 relay 换取，内存缓存 30 分钟，遇 401 自动刷新一次。
- **为什么要本地转发层**：签名覆盖请求体，拿不到 body 的纯 header 钩子签不出来。

## 隐私与安全

详见 [docs/PRIVACY.md](docs/PRIVACY.md)。要点：设备私钥和 Clerk token 只在本机使用，只发往 `ds.croli.net` / `api.croli.net` / `clerk.croli.net`；账号 token 明文存在 `~/.dsh/dsh-connect-croli.accounts.json`，只有当前用户可读，删除文件或在界面里删账号即可清除；没有任何遥测。

`/plugins/dsh-connect-croli/*` 下的每个账号路由都先经过 DSH 自身的信任闸门：向组合的 `connection` 服务问一次 `requestRejection`，与官方 `open-in-app` 插件用的是同一道检查——防 DNS 重绑定的 Host/Origin 校验，以及守卫 Web GUI 的登录 cookie。所以浏览器里随便打开的网页既读不到账号列表，也触发不了导入登录态。该服务不存在时这些路由不会挂载，检查自身抛错时按拒绝处理。

## 限制

- **只支持 Windows**（读设备键依赖 `CredReadW`）。
- **依赖 Croli 的私有协议**：对方改 relay、签名格式或凭据名，插件就得跟着更新。
- **需要已有设备注册**：复用官方客户端注册的设备键，不代为注册新设备。
- **重置由上游决定**：没有公开重置端点，插件只在额度耗尽时调用客户端同款的 bootstrap。

## 许可证

MIT。与 Croli、DeepSeek 官方均无隶属关系。
