# 发布清单（仓库已按 Yaki-Blake 填好）

已经填好的：`package.json` 的 repository/homepage/bugs/author、`LICENSE`、`docs/entry.yml`、两份 README 里的安装命令，全部指向 `Yaki-Blake/dsh-connect-croli`。换账号才需要改。

## 1. 建仓库并推上去

本机 git 2.55 和 gh 2.102 都在，且已登录 `Yaki-Blake`，直接跑：

```powershell
cd 'E:\ai缓存\dsh\release\dsh-connect-croli'
git init
git add -A
git commit -m "feat: dsh-connect-croli 0.1.0"
git branch -M main
gh repo create dsh-connect-croli --public --source=. --remote=origin --push
gh repo edit --add-topic dsh-plugin
```

没有 gh 的话就网页新建空仓库再 `git remote add origin` + `git push -u origin main`，然后手动加 topic `dsh-plugin`。

**注意：CI 检查仓库创建满 1 天。** 今天建、今天提会被打回，等明天再提 PR。

## 2. 发 Release

```powershell
gh release create v0.1.0 dsh-connect-croli.tgz dsh-connect-croli-0.1.0.tgz --title "v0.1.0" --notes "First release."
```

关键是附件里要有 **`dsh-connect-croli.tgz`（不带版本号）**，`latest/download/` 链接才不会失效。

## 3. 提收录 PR

Fork `awesome-dsh-plugin/awesome-dsh-plugin`，只加一个文件：

```
data/plugins/Yaki-Blake__dsh-connect-croli.yml
```

内容就是 `docs/entry.yml` 全文：

```yaml
url: https://github.com/Yaki-Blake/dsh-connect-croli
name: Yaki-Blake/dsh-connect-croli
category: model
description:
  en: Croli models inside DeepSeek Harness through a device-key signed local shim, with a three-way account pool and a credits panel that reports the daily trial quota.
  zh: 把 Croli 的模型接入 DeepSeek Harness：本地设备签名转发、三种账号接入方式，以及显示每日试用额度的积分面板。
tarball: https://github.com/Yaki-Blake/dsh-connect-croli/releases/latest/download/dsh-connect-croli.tgz
```

用命令行也行：

```powershell
gh repo fork awesome-dsh-plugin/awesome-dsh-plugin --clone
cd awesome-dsh-plugin
# 新建 data/plugins/Yaki-Blake__dsh-connect-croli.yml，粘贴上面内容
git checkout -b add-yaki-blake-dsh-connect-croli
git add data/plugins/Yaki-Blake__dsh-connect-croli.yml
git commit -m "Add Yaki-Blake/dsh-connect-croli"
git push origin add-yaki-blake-dsh-connect-croli
gh pr create --title "Add Yaki-Blake/dsh-connect-croli" --body "Croli model provider for DSH."
```

规则要点：

- 一个 PR 最多 3 条，别夹带别的改动。
- `description.en` 单行、以句号结尾、不写营销词、要和代码真实行为一致（现在这条是 162 字符，已核对）。
- 提 PR 前在 awesome 仓库本地跑一次 `npm ci && node scripts/generate-readme.mjs`，YAML 错会当场报。
- CI 失败会打 `held: author`，意思是改你自己的仓库或 entry 再 push，不是排队等人工。

## 4.（可选）发 npm

```powershell
npm publish
```

`dsh-connect-croli` 在 npm 上目前没人占。发完确认 `dist-tags.latest` 是 0.1.0、tarball 能下；国内镜像滞后就 `curl -X PUT https://registry.npmmirror.com/dsh-connect-croli/sync`。

## 审核会看什么

- `dsh.bundle` 已声明（只有 `dsh.client` 会被拒）。
- 描述与实现一致：5 个模型、三种账号方式、积分接口。
- 能否真的 `dsh plugin add` 装上：本包无构建步骤，源码装和 tarball 装都行。
- 读 Credential Manager、访问 Croli 域名：README「隐私与安全」和 `docs/PRIVACY.md` 已写明。
