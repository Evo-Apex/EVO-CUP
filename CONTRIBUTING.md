# 贡献指南 · ApexNexus

欢迎为 EVO CUP（ApexNexus）贡献代码与素材。本文件说明提交流程与约定。

## 贡献流程

1. 从 `main` 切出功能分支：`feat/...`、`fix/...`、`docs/...`
2. 在分支上开发，提交信息带类型前缀（`feat:` / `fix:` / `docs:`）
3. 向 `main` 发起 Pull Request，填写模板中的说明与检查单
4. PR 通过 DCO 检查与维护者审批后合入

## 提交签名（DCO）

每个提交必须带一行签名 trailer：

```text
Signed-off-by: 你的名字 <你的邮箱>
```

- 单次签名：`git commit -s -m "feat: ..."`
- 别名：`git config alias.ci "commit -s"`，之后用 `git ci -m "..."`
- 补签未推送的分支：`git rebase` 或逐次 `git commit --amend -s`

DCO 由 `.github/workflows/dco.yml` 自动检查，缺签名的 PR 不会通过。

## 签名提交（推荐）

推荐为提交与 tag 配置 SSH 或 GPG 签名，配置后提交带 verified 标记：

```sh
git config gpg.format ssh
git config user.signingkey ~/.ssh/id_ed25519.pub
git config commit.gpgsign true
git config tag.gpgsign true
```

具体步骤见 GitHub 官方文档「Signing commits」。

## Pull Request 检查

- **DCO**：所有提交含 `Signed-off-by`
- **维护者审批**：`.github/CODEOWNERS` 声明的路径 owner 审批
- **状态检查**：CI 通过（以仓库当前 required checks 为准）

## 素材谱系约定

`design/EVO_assets/` 下的第三方素材遵循文件级许可谱系：

- 新增素材 → 在 [UPSTREAM.md](UPSTREAM.md) 采用清单补一行，并在 [NOTICE](NOTICE) 第 3 节补一行
- 替换素材 → 同时核对对应 LICENSE 声明文件是否仍在
- 传奇图标逐文件许可表见 `design/EVO_assets/legends/LICENSE.txt`

## 版本与发布

- 版本号形如 `vX.Y.Z`，由维护者打 tag
- tag 推送触发 GHCR 双镜像与发布线（见 `.github/workflows/release.yml`）