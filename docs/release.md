# 发布流程

本仓库通过 GitHub Actions 的 [Release 工作流](../.github/workflows/release.yml) 发布 GitHub Release，npm 包单独发布。以下以发布 `vX.Y.Z` 为例。

## 准备与检查

1. 从最新 `main` 开始；`git status` 应只有本次要发布的改动，无关的未跟踪文件不要加入暂存区。
2. 按最小 semver 增量更新 `package.json` 的 `version`，并同步 `package-lock.json` 的顶层 `version` 与 `packages[""].version`。
3. 在 `CHANGELOG.md` 顶部添加同版本条目，说明用户可感知的改动；涉及界面或配置行为时同步 `README.md` 和 `docs/DETAIL.md`。
4. 依次运行并通过：
   - `npm run typecheck`
   - `npm test`
   - `npm run build`
   - `npm pack --dry-run`（核对包内文件清单）
   - `git diff --check`
5. 推送前检查 `git ls-remote origin refs/heads/main refs/tags/vX.Y.Z`，确认远端 main 是预期基线且目标 tag 不存在，然后提交：
   - 代码与测试单独提交，使用 `fix(...)` / `feat(...)` 等中文提交信息。
   - 版本号、CHANGELOG 和文档作为单独的 `chore(release): 发布 X.Y.Z` 提交。
   - 使用 annotated tag：`git tag -a vX.Y.Z -m "工具箱 vX.Y.Z：…"`。
6. `git push origin main vX.Y.Z`，同时推送 main 和标签。

## GitHub Release

推送 tag 会触发 `.github/workflows/release.yml` 的 Release 工作流。工作流会核对 tag 与 `package.json` 版本一致，执行 typecheck、test、build、`npm pack --dry-run`，再用 `gh release create --verify-tag --generate-notes --title vX.Y.Z` 创建 Release。

- 查看触发结果：`gh run list --workflow Release --limit 5 --json databaseId,status,conclusion,headSha,url`
- 等待工作流：`gh run watch <databaseId> --exit-status --interval 5`
- 核对 Release：`gh release view vX.Y.Z --json name,tagName,isDraft,isPrerelease,url,publishedAt`
- 核对远端 refs：`git ls-remote origin refs/heads/main refs/tags/vX.Y.Z vX.Y.Z^{}`

工作流成功且 Release 不是草稿或预发布后，才算 GitHub 发布完成。已有 tag 需要重跑时，使用该工作流的 `workflow_dispatch` 并填写该 tag，不要重建 tag。

## npm

npm 发布需单独执行。默认用户已经配置好 `NPM_TOKEN`，不需要让用户重新登录；若确认没有配置，直接请用户配置后继续，不要自行寻找、输出或提交凭据。

1. 确认当前 HEAD 对应已发布的 tag，`package.json` 版本为 `X.Y.Z`，且 `npm pack --dry-run` 的清单正确。
2. 当前环境的默认 registry 可能是镜像站；认证和发布都显式指定官方 registry：
   - `npm whoami --registry=https://registry.npmjs.org/`
   - `npm publish --access public --registry=https://registry.npmjs.org/`
3. 发布命令返回成功即视为 npm 发布成功。npm 有审核和索引时间，不要用 `npm view` 轮询确认；只有命令失败时才需要排查错误。
4. 不要把 token 写进仓库、日志或回复。
