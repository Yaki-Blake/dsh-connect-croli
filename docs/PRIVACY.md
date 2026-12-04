# 隐私说明 / Privacy

## 会读什么

| 数据 | 位置 | 用途 |
| --- | --- | --- |
| Croli 设备私钥（ECDSA P-256, PKCS#8） | Windows 凭据管理器 `secret:free-device-key.croli`（HKCU） | 给发往 `ds.croli.net` 的请求签名 |
| 账号登录态（Clerk token / 网关 Key） | `%APPDATA%\croli\auth.json`（仅「导入本机登录态」时读取）以及插件自己的 `~/.dsh/dsh-connect-croli.accounts.json` | 换取并刷新网关 Key |

凭据管理器读取通过 PowerShell 调 `CredReadW` 完成，只在需要签名的请求前发生。

## 会写什么

- `~/.dsh/dsh-connect-croli.accounts.json` —— 账号列表与 token（明文，当前用户可读）。用界面上的「删除」或直接删除该文件即可清除。

不写 DSH 配置文件，不写日志，不写模型目录。

## 会发往哪里

| 域名 | 内容 |
| --- | --- |
| `ds.croli.net` | 模型请求（签名头 + 请求体）、积分接口（Bearer 登录态） |
| `api.croli.net` | relay：用登录态换网关 Key |
| `clerk.croli.net` | OAuth 授权码换 token、刷新 token |

没有其它域名，没有遥测、统计或远程配置。

## 边界

- 插件只复用官方客户端已经注册好的设备身份，不代为注册新设备，也不读取与本插件无关的凭据。
- 所有密钥只在本机内存或上述文件里，不经过插件作者的服务器（作者没有服务器）。

## 本机 HTTP 路由的访问控制

账号路由挂在 DSH Host 的 `webServer` 上，路径前缀 `/plugins/dsh-connect-croli`。每个 handler 执行前先向组合的 `connection` 服务调用 `requestRejection(req)`：

- 该服务落实 Host 校验（防 DNS 重绑定）、`Sec-Fetch-Site: cross-site` 与 Origin 校验（防跨站调用），以及 DSH Web GUI 的登录 token cookie 校验；
- 未通过时返回 401/403，handler 不执行，因此不会读取账号列表、不会交换网关 Key、不会触发导入登录态；
- `connection` 服务不存在时这些路由不注册；检查本身抛错按 403 拒绝。

这与 DSH 自带 `open-in-app` 插件的做法一致：访问控制只有一处来源，插件不自造第二套鉴权。
