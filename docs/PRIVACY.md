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
