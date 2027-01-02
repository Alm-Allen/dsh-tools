# Windows Git Bash 接管：设计与验收记录

> 当前范围：主 Agent 和专用顾问可在各自的完全权限会话中使用 Git Bash；后台任务仍仅限主 Agent。第 1–11 节保留早期设计与验收记录，顾问接管以[第 12 节](#12-专用顾问的前台接管)为准。
> 编写日期：2026-12-21。
> `dsh-tools` 基线：`cacaa0fb07146a135597c6cb1b9e573defa63625`（`main`，v0.2.1）。
> DSH 源码基线：`9e7a0955611d0ce6ad198b8b750cbb90ee1d120b`（`master`）。
> 一、二期记录更新于 2026-12-21。

## 1. 目标与边界

在 Windows 上，仅当用户实际安装了可用的 Git Bash，并且当前 Agent 对应 Session 的有效沙箱模式是 `danger-full-access` 时，让模型侧的 shell 工具由内置 `pwsh` 切换为 Git Bash：

- 模型看到并调用名为 `bash` 的工具，命令实际由 `C:\App\Git\bin\bash.exe`（或自动检测到的 Git Bash）以 `bash -c <command>` 执行。
- 前台命令保留原生终端卡片和退出状态；后台命令返回任务 ID，输出显示在原生「后台任务」面板中。
- 没有 Git Bash，或 Git Bash 尚未检测完成时，不注册新工具、不隐藏内置 `pwsh`，完全保持现状。
- 非 `danger-full-access` 的会话继续使用内置 `pwsh`，不得使用 Git Bash。
- 只改 `dsh-tools` 项目；不改 DSH 源码、不改 desktop profile、不改右侧栏人工终端配置。

非目标：

- 不替换 `ctx.shell` 服务，不修改内置 `tool-pwsh` 的定义、提示词或配置。
- 不把 Windows 受限沙箱下的 Git Bash 做成可用能力；Git Bash 只在完全权限下出现。
- 不支持远程执行主机、SSH 主机或 WSL 内运行的 DSH。
- 不恢复名为 `pwsh` 的工具去执行 Bash 语法。

## 2. 实施前代码核对结论

> 以下是实施前的代码快照，基线为 `cacaa0f`（v0.2.1）。一期和二期的实施与验证结果分别见第 10、11 节。

| 核对项 | 最新代码事实 | 对方案的影响 |
| --- | --- | --- |
| `dsh-tools` 版本 | `package.json` 为 `0.2.1`；自 v0.1.9 以来的改动集中在提示词优化、精简思考与配置页 | 与 shell 无关的旧假设不受影响；文档基线更新为 `cacaa0f` |
| `src/index.ts` | 仍是静态 `inject = ['webServer', 'llm', 'tools', 'systemPrompt', 'sessions', 'sessionQuery']`，Config/ConfigInput/Config schema 三处同步声明 | 新配置必须同时加三处；`subprocess`、`sandboxPolicy` 等建议用 `ctx.inject([...])` 可选注入，不要直接加入静态 `inject` |
| 现有 shell 能力 | `src/` 中仍没有 `subprocess`、`sandboxPolicy`、`shellEnv`、`workingDirectory`、`ctx.shell` 的接管代码 | 需要新增完整模块，不能复用现成钩子 |
| `package.json` devDependencies | 已经新增 `@deepseek-ai/dsh-session`、`@deepseek-ai/dsh-session-store` | 不要重复添加；本功能还需要按实际导入补充 `@deepseek-ai/dsh-subprocess`、`@deepseek-ai/dsh-shell`、`@deepseek-ai/dsh-sandbox-policy` 等类型/运行时依赖 |
| `tsdown.config.ts` | Host `neverBundle` 当前包含 cordis、host-webserver、llm、session、session-store、tools、util-values、schemastery、zod | 若从新 DSH 包导入运行时函数或常量，必须同步加入 `neverBundle`，否则会打进插件产物 |
| 主 Agent 判定 | 侧对话和回退会话也可能有 `parentSession` | 根据 `origin`、`agentPreset`、`delegationDepth` 和 `subagentDepth` 区分主 Agent 与子代理 |
| 顾问白名单 | `src/host/advisor/subagent.ts:16-18` 在 Windows 仍只允许 `pwsh`；顾问预设只显式挂载 `tool-pwsh` | MVP 只接管主 Agent 时无需改顾问；若扩展到子代理，必须同步修改白名单、过滤器和限制，否则顾问会看不到 `bash` 或失去 shell |
| 文档目录 | `package.json.files` 已包含 `docs` | 本文档随包分发，使用说明同步到 README 和插件详情 |
| DSH 侧关键假设 | 单作用域同名注册冲突、近作用域遮蔽远作用域；`tools.restrict()` 只能用于 scoped context；`ctx.shell` 每个 context 只能有一个提供方；Web UI 按工具名选择 `tool.call.toolview` 的 keyed renderer | 前一轮的核心结论全部保持：不要替换 `ctx.shell`、不要同名 `pwsh`、用 `bash` 新工具并按 Agent 做限制 |

实施范围：

1. **只接管主 Agent**。顾问等非主 Agent 一律 `deny: ['bash']`，继续使用内置 `pwsh`。
2. **依赖清单更新**：`dsh-session`、`dsh-session-store` 已在 devDependencies；只需新增本功能实际导入的包并维护 `neverBundle`。
3. **检测与权限**：检测到 Git Bash 才启用；检测失败默认放行 `pwsh`；执行前再次校验 Session 模式。

## 3. 总体设计

```text
插件加载（Windows）
  └─ 异步检测 Git Bash（缓存结果）
       ├─ 未找到 / 未完成 / 非 Windows → 不注册 bash，不添加任何 restrict，内置 pwsh 原样可用
       └─ 找到 → 全局注册 bash 工具（仅 Windows）
            └─ 对每个 Agent 做可见性路由：
                 ├─ 非主 Agent（MVP）           → restrict deny bash，保留 pwsh
                 ├─ 主 Agent + danger-full-access → restrict deny pwsh，显示 bash
                 └─ 主 Agent + 其他模式         → restrict deny bash，保留 pwsh

bash.execute：再次按 exec.agent.session 的有效模式校验，非完全权限直接拒绝，不 spawn
```

状态表：

| 条件 | 模型可见 shell | 执行程序 |
| --- | --- | --- |
| 非 Windows | 宿主原有工具 | 不接管 |
| Windows，未检测到 Git Bash | 内置 `pwsh` 原样 | PowerShell |
| Windows + 找到 Git Bash + 主 Agent + `danger-full-access` | `bash`（`pwsh` 被隐藏） | 绝对路径的 Git Bash |
| Windows + 找到 Git Bash + 主 Agent + `workspace-write`/`read-only` | `pwsh`（`bash` 被隐藏） | 内置 PowerShell 沙箱 |
| Windows + 找到 Git Bash + 非主 Agent（MVP） | `pwsh`（`bash` 被隐藏） | PowerShell |

## 4. 实施细节

### 4.1 Git Bash 检测与配置

建议新增两个 Volatile 配置（具体命名可随实现调整）：

- `gitBashShellTakeover?: Volatile<boolean>`，默认 `true`。设为 `false` 时完全不注册 `bash`、不添加任何限制。
- `gitBashPath?: Volatile<string>`，默认空字符串表示自动检测。

检测规则：

1. 仅在 `process.platform === 'win32'` 执行；其他平台直接 no-op。
2. 显式 `gitBashPath` 优先。用 `ctx.subprocess.resolveExecutable(path)` 或文件检查验证，必须是绝对路径的 Git Bash，不使用裸 `bash`。
3. 自动检测先调用 `ctx.subprocess.resolveExecutable('git')`。当前机器返回 `C:\App\Git\cmd\git.EXE`；从该路径逐级向上找 `bin\bash.exe`、`usr\bin\bash.exe`，找到 Git 安装根即可。
4. 回退检查常见位置：`%ProgramFiles%\Git`、`%ProgramW6432%\Git`、`%ProgramFiles(x86)%\Git`、`%LOCALAPPDATA%\Programs\Git` 下的 `bin\bash.exe` / `usr\bin\bash.exe`。
5. 必须确认是 Git for Windows 的 bash：检查文件存在/可执行，必要时以短超时运行 `--version` 并确认输出为 GNU bash（当前机器为 `5.3.15(2)-release (x86_64-pc-cygwin)`）。
6. **绝不能以裸 `bash` 判断**：实测 `ctx.subprocess.resolveExecutable('bash')` 返回 `C:\WINDOWS\system32\bash.EXE`，那是 WSL 启动器，正是原问题的来源。
7. 检测是异步的；结果缓存。未完成或失败时默认不接管。若已选路径之后消失，下一次检查/调用应失败并回退到 `pwsh`，不得悄悄运行另一套语法。

建议把候选路径推导和验证做成纯函数，便于不依赖真实安装的单元测试。检测成功后再注册工具；失败只记 debug/warn 日志，不阻塞插件其他功能。

### 4.2 工具定义与命名

- 工具名用 **`bash`**，不用 `pwsh`，也不要用 `git_bash` 等自定义名。
- 注册时机：仅在 Windows 检测成功后注册。Windows 上内置 `tool-bash` 被禁用，名称空闲。若发现已有同名 `bash` 工具（例如用户手工启用内置 `tool-bash`），放弃接管并记录警告，不要覆盖。
- 描述用英文，明确写：这是 Windows 上的 Git Bash，命令使用 Bash 语法和 POSIX 风格路径，`workdir` 使用 Windows 路径。
- 参数与内置 `dsh-tool-bash` 对齐：`description`、`command` 必填；`timeoutMs`、`workdir` 可选；只有任务服务和本会话的控制器均可用时才公开 `run_in_background`。
- **不要公开 `sandbox_permissions` / `justification`**。Git Bash 仅在完全权限下启用；收到这两个字段应直接拒绝。
- 输出结构与内置 bash 工具对齐：`kind: 'foreground'` 时包含 `cwd`、`exitCode`、`signal`、`timedOut`、`aborted`、`timeoutMs`、`stdout`、`stderr`，外部停止可带 `stopped`；另有 `background` / `promoted` 形状。`presentationMeta` 返回 `{ cwd: value.cwd }`，并保留 `presentCall` / `presentResult`。
- 不要用 `presentCall` 代替 UI 名称选择：Web 客户端不直接消费 Host 的 present 回调，它按工具名查 keyed `tool.call.toolview`。名为 `bash` 才会命中 `BashRow`；`pwsh` 只有通用终端族样式，自定义名会落到 `others` 星形图标。
- 不要继续叫 `pwsh`：模型会把它当 PowerShell；内置 `tool:pwsh` 提示词段在 `tool-pwsh` 插件加载期间仍存在，即使工具被 `restrict` 隐藏。

### 4.3 完全权限判断与可见性

判定函数必须基于 Agent 对应 Session：

```ts
const fullAccess = ctx.sandboxPolicy.resolve({ session: agent.session }).mode === 'danger-full-access'
```

约束：

- 不传 `request.mode`：它代表单次审批升权，不是会话当前模式。
- 不只读 `overrideOf(session)`（漏掉部署默认），也不只读 `defaultMode`（漏掉会话覆盖）。必须走 `resolve({ session })`。
- 没有 `sandboxPolicy` 服务、没有 `exec.agent`、解析失败或模式不是 `danger-full-access` → 不启用 Git Bash。
- 在 `bash.execute` 开头再次调用同一判定；如果旧步骤声明仍调用了 `bash` 但模式已变，直接抛错，不 spawn。
- 模式变化通过 `session/event` 的 `sandbox/mode` 观察。注意 AgentLoop 在 `agent/pre-step` **之前**就执行 `ToolStep.capture`，不能只靠 `agent/pre-step` 改可见性。
- 模式变化时不要在正在执行的模型步骤中途撤掉已声明工具，否则调用会以 `UNKNOWN_TOOL` 失败：空闲时立即同步；步骤进行中记录目标状态，在 `step/end` 或回到 idle 后更新掩码。旧步骤的 `bash` 调用由 execute 校验拦截。

按 Agent 应用限制：

```ts
// 只允许在主 Agent 自己的作用域调用；必须保存返回的 disposer
agent.ctx.tools.restrict({ deny: ['pwsh'] }) // 完全权限：隐藏 pwsh，显示全局 bash
agent.ctx.tools.restrict({ deny: ['bash'] }) // 受限/非主 Agent：隐藏 bash，显示内置 pwsh
```

- 在 `agent/created` 时绑定；插件加载时用 `ctx.agents.list()` 处理已存在的 Agent（参考当前 `installAdvisor` 的现有模式）。
- 在 `agent/disposed` 和插件卸载时释放限制 disposer 与工具注册。
- `restrict` 只能作用于 scoped `agent.ctx`，不能在插件根 `ctx.tools` 调用。
- 不要全局禁用内置 `tool-pwsh`；限制只对当前 Agent 生效，卸载插件后内置工具自动恢复。
- 内置 `tool:pwsh` 的独立 systemPrompt section 不会因为隐藏工具自动消失；描述需足够明确，验收时检查模型实际是否会写 Bash 语法。

### 4.4 Git Bash runner 与生命周期

不要把内置 `dsh-bash-local` 直接挂到 Windows：它的 `program.executable` 硬编码为 `bash`，文档明确只支持 POSIX，并且会命中 WSL 启动器。建议在插件内实现 Git Bash runner，底层使用 `ctx.subprocess.spawn`（与 `dsh-bash-local` 同一子进程 seam，Windows Job 可管理进程树）。

| 能力 | 做法与注意点 |
| --- | --- |
| 启动 | Windows 上 `ctx.subprocess.spawn` 托管独立启动器，由它以 `[gitBashPath, '-c', command]` 执行命令。Git Bash 使用绝对路径，不走 PATH 的裸 `bash`。 |
| `workdir` | 用 `ctx.workingDirectory.ensure(agent, exec.signal)` 取得 Session 目录，再按内置 `resolveWorkdir` 语义解析相对路径。传给 Git Bash 的是 Windows 路径；命令内部的 `$PWD` 是 `/c/...`，`workdir` 参数不要传 `/c/...`。 |
| 环境变量 | 通过 `ctx.shellEnv.collect(exec)` 注入 `DSH_*`，再叠加 `NO_COLOR=1`、`TERM=dumb`、`PAGER=cat`、`GIT_PAGER=cat`。Git Bash 中读 `$DSH_SESSION_ID`，不是 `$env:...`。 |
| 超时/取消 | 用 `AbortSignal` 和 `ctx.subprocess.spawn` 的 `graceMs`，复用/移植 `dsh-bash-local` 的 deadline 分类。实测 `AbortSignal.timeout(500)` + `graceMs: 1000` 约 1.53 秒结束 `sleep 30`，结果为 `exitCode: 1, signal: null`；Windows 上不要期望 `SIGTERM` 标记，应通过 `timedOut`/`aborted` 字段报告。 |
| 输出截断 | `ctx.subprocess.spawn` collect 模式，按每流 `maxBytes` 与 spill 上限处理；复用内置 bash 的结果渲染和 `presentationMeta`，才能让 `BashRow`/终端卡片正确显示。 |
| 后台任务 | 作为 `ctx.jobs` 的生产者使用 `jobs.start`，复用原生 `job_list`、`job_output` 和 `job_kill`。有控制器时前台等待到期可转后台，后续读取从已返回的输出之后继续。 |
| `sandbox_permissions` / `justification` | 不适用于 Git Bash 路径，不公开；受限模式由内置 `pwsh` 处理。 |
| 进程清理 | DSH 管理外层 Windows Job，启动器给自身嵌套不允许脱离的 Job，防止 MSYS 子进程脱离外层管理。前台超时与后台停止均按真实 WINPID 验证。 |

runner 还应：设置合理的默认超时/输出上限（对齐 `dsh-bash-local` 的 120000ms、600000ms 上限、64KB/64MB 输出预算），保留非零退出作为结果而非工具异常，取消时返回标准 `ABORTED` 错误。

### 4.5 顾问与子代理

- MVP 只接管主 Agent：对 `isMainAgent(agent)` 为假的 Agent 一律 `deny: ['bash']`，让它们继续使用内置 `pwsh`。这样无需修改 `advisorSubagentAllowedToolNames()` 与顾问预设，也不会破坏现有顾问工具白名单。
- `src/host/git-bash-takeover.ts` 的 `isMainAgent` 独立判定主 Agent，不依赖顾问模块的内部函数。
- 后续若要覆盖子代理：更新 `src/host/advisor/subagent.ts` 的 `advisorSubagentAllowedToolNames('win32')`、`filterAdvisorSubagentTools`、`advisorSubagentToolRestriction` 以及对应测试；只有检测到 Git Bash 时才允许 `bash`，否则仍只允许 `pwsh`。注意 `tools.restrict({ allow })` 会拒绝列出不存在的继承工具。

## 5. 涉及的文件

| 文件 | 操作 | 内容 |
| --- | --- | --- |
| `src/index.ts` | 修改 | 增加 Volatile 配置与 schema；通过 `ctx.inject([...])` 安装新功能；保存并释放 disposer |
| `src/host/git-bash-detect.ts` | 新增 | Git Bash 候选路径推导、验证、缓存；不依赖裸 `bash` |
| `src/host/git-bash-tool.ts` | 新增 | `bash` 工具定义、参数校验、三类结果与回放 |
| `src/host/git-bash-process.ts`、`src/host/git-bash-launcher.js` | 新增 | 共用进程启动、输出预算、前台截止时间和 Windows 子进程树管理 |
| `src/host/git-bash-jobs.ts` | 新增 | 任务注册、独立取消、超时提升与输出续读 |
| `src/host/git-bash-takeover.ts` | 新增 | 按 Agent 判定主/非主、当前 Session 模式、注册 `bash`、安装/切换/释放 `restrict`、监听模式变化 |
| `src/host/advisor/subagent.ts` | 仅在后续扩展到顾问时修改 | Windows 白名单加入 `bash`，并处理 allow 校验与测试 |
| `package.json`、`tsdown.config.ts` | 修改 | 补充 DSH 开发依赖和 Host 外部依赖，将 `git-bash-launcher.js` 作为独立入口构建并随包分发 |
| `test/git-bash-detect.test.ts` | 新增 | 检测路径推导、Git Bash 识别、WSL 假阳性排除、无 Git Bash 回退 |
| `test/git-bash-takeover.test.ts` | 新增 | 可见性、模式切换、主/非主 Agent、卸载恢复、旧步骤拒绝 |
| `test/git-bash-tool.test.ts` | 新增 | 参数校验、workdir、环境、超时、输出截断、任务生命周期和回放 |
| `test/git-bash-jobs.windows.mjs` | 新增 | 使用桌面版和 Web 版 DSH 的真实服务与 Git Bash 验证进程树、通知、所有权与热重载 |
| `README.md`、`docs/DETAIL.md`、`CHANGELOG.md`、`AGENTS.md` | 修改 | 使用说明、插件详情、变更记录和维护约束 |

## 6. 实施清单

### P0：基线与配置

- [x] 确认实现分支和 DSH 源码基线，保留工作区中与接管无关的改动。
- [x] 在 `src/index.ts` 的 `Config`、`ConfigInput`、schema 三处增加开关和路径配置；默认开启、路径空表示自动检测。
- [x] 用 `ctx.inject([...])` 可选注入 `subprocess`、`sandboxPolicy`、`shellEnv`、`workingDirectory`，保证缺少服务的 profile 仍能加载；二期用独立的可选注入接入 `jobs`。
- [x] Git Bash 相关的 DSH 开发依赖对齐 `0.3.0-rc.4`，运行时导入加入 `tsdown.config.ts` 的 `neverBundle`。

### P1：检测与回退

- [x] 实现 Windows-only 的 Git Bash 检测；显式 `gitBashPath` 优先，其次从 `git` 安装根推导，再检查常见安装目录。
- [x] 加入 `--version` 或等价验证与缓存；覆盖路径含空格、`git.EXE` 大小写、`usr/bin/bash.exe` 等变体。
- [x] 保证没有 Git Bash、仅有 WSL `System32\bash.exe`、检测未完成时都走 no-op，绝不隐藏 `pwsh`。
- [x] 处理配置/安装变化：显式关闭开关或路径失效后，释放 `bash` 注册与所有限制，恢复内置 `pwsh`。

### P2：`bash` 工具与 Git Bash runner

- [x] 定义并注册 `bash` 工具（仅 Windows 且检测成功）；同名已有 `bash` 时警告并放弃接管。
- [x] 参数对齐内置 bash：`description`、`command`、`timeoutMs`、`workdir`；不暴露 `sandbox_permissions`/`justification`。
- [x] 用 `ctx.subprocess.spawn` 托管 Git Bash（Windows 经独立启动器）实现前台执行；解析 `workdir`，收集 `ctx.shellEnv` 并注入颜色/分页环境。
- [x] 实现超时/取消/非零退出/输出截断与 spill；输出 schema、render、`presentationMeta` 与内置 bash 一致。
- [x]（二期，见第 11 节）接入 `ctx.jobs`，支持 `run_in_background`、超时转后台和原生任务工具。
- [x] 确认 `bash` 工具不依赖 `ctx.shell`；卸载时只释放本插件注册。

### P3：按 Agent 路由与模式安全

- [x] 实现 `isFullAccess(agent)`：`ctx.sandboxPolicy.resolve({ session: agent.session }).mode === 'danger-full-access'`，不传 `request.mode`。
- [x] 检测成功后注册全局 `bash`；在 `agent/created` 和插件加载时遍历 `ctx.agents.list()` 应用限制。
- [x] 主 Agent + 完全权限 → `deny: ['pwsh']`；主 Agent 其他模式 → `deny: ['bash']`；非主 Agent → `deny: ['bash']`（MVP）。
- [x] 监听 `sandbox/mode` 变化，在空闲或 `step/end` 的安全边界切换；记录步骤内已捕获的旧声明不能被撤掉。
- [x] 在 `bash.execute` 入口重复校验模式和 Agent；非完全权限或非主 Agent 直接拒绝，不 spawn。
- [x] 在 `agent/disposed`、插件卸载、配置关闭时释放限制与工具注册，确认内置 `pwsh` 恢复。
- [x] 检查 `ToolStep.capture` 早于 `agent/pre-step` 的时序，编写并发/切换测试，避免只靠 pre-step 的方案。

### P4：顾问与文档收尾

- [x] MVP 下确认顾问仍只看到原有白名单工具且可继续用 `pwsh`；运行 `test/advisor-subagent.test.ts`。
- [x] 按 MVP 决定不扩展到子代理；`advisorSubagentAllowedToolNames`、`filterAdvisorSubagentTools`、`advisorSubagentToolRestriction` 和测试保持原样。
- [x] 功能验收后更新 `README.md`、`docs/DETAIL.md`、`CHANGELOG.md`；若新增用户可见文案，按现有中英文规则补齐。
- [x] 用户于 2026-12-21 自行构建并重启 DSH 实测：主 Agent 完全权限下 `bash` 生效，`$BASH_VERSION` 为 `5.3.15(2)-release`，`uname -s` 为 `MINGW64_NT-10.0-26300`；当前会话显示的是 Git Bash，不是 PowerShell。

## 7. 验证矩阵

| 场景 | 预期 |
| --- | --- |
| 非 Windows | 插件不注册 `bash`、不添加限制；内置 bash/pwsh 行为不变 |
| Windows，无 Git Bash，仅有 `System32\bash.exe` | 检测为无 Git Bash；不注册 `bash`，`pwsh` 可见可调用 |
| Windows，Git Bash 位于非 PATH 安装目录 | 通过 `git` 根或显式 `gitBashPath` 检测成功；可接管 |
| 主 Agent，`danger-full-access` | 可见工具为 `bash`，不可见 `pwsh`；调用实际进入 `C:\App\Git\bin\bash.exe`，`pwd` 为 `/c/...` |
| 主 Agent，`workspace-write` / `read-only` | 可见 `pwsh`，不可见 `bash`；不启动 Git Bash |
| 模式从 full 切到 restricted（空闲） | 下一次工具声明前切换完成；`bash` 隐藏、`pwsh` 恢复 |
| 模式在步骤中切到 restricted，旧声明调用 `bash` | 在 `execute` 入口拒绝，未 spawn Git Bash |
| 模式从 restricted 切到 full | 下一个安全边界后 `bash` 可见、`pwsh` 隐藏 |
| 非主 Agent / 顾问 | MVP 下 `bash` 被隐藏，原白名单和 `pwsh` 不变 |
| 插件卸载或关闭配置 | `bash` 注册与所有限制释放，内置 `pwsh` 原样恢复 |
| `workdir` 为 Session 默认、相对路径、含空格路径 | 解析为正确 Windows cwd；Git Bash 内 `$PWD` 对应 `/c/...` |
| 环境变量 | `$DSH_SESSION_ID` 等可用；`NO_COLOR`/`TERM=dumb`/`PAGER=cat` 生效 |
| 命令非零退出 | 结果正常返回退出码，不变成工具基础设施异常 |
| 命令超时/取消 | 没有任务服务或注册被拒时超时终止；有任务服务时仅运行中的命令转后台。取消前台等待时终止并等待清理，不能单靠 Windows 的 signal 标记 |
| 输出超过预算 | 截断尾部并报告 spill 路径，渲染与内置 bash 一致 |
| [x] 后台任务（二期） | 立即启动与超时转后台均返回 ID；按字节续读不重复，停止后管道内的子 shell 和 `sleep` 均已退出 |
| [x] 任务生命周期（二期） | 验证完成通知、前台记录移除、外部停止、会话归档、所有者释放、服务与插件重载和跨会话控制器隔离 |
| [x] PTC 真实对话（二期） | 对话返回任务 ID 后，原生「后台任务」面板仍显示命令并持续追加输出 |

## 8. 主要风险与处理方式

1. **模型方言混淆**：复用 `pwsh` 名字会让模型继续写 PowerShell。应坚持新名字 `bash`，并在 description/参数说明中明确 Git Bash、POSIX 路径语法；验收需看模型实际命令而不是仅看工具列表。
2. **模式切换竞态**：工具声明在步骤开始时固定，`sandbox/mode` 可能在模型响应中变化；必须同时做安全边界的可见性更新和 execute 时的强校验。
3. **Windows 路径与环境差异**：`workdir` 是 Windows 路径，命令内部是 Git Bash 的 POSIX 路径；`/c/...` 不能作为 `workdir` 参数。Windows 原生命令输出的编码/换行可能不同。
4. **信号与进程树**：Windows 终止结果可能是 `exitCode: 1, signal: null`；必须用 `ctx.subprocess` 的 Job 清理并实测管道、子 shell、后台任务，不能只靠 Node 计时器。
5. **后台任务生命周期**：`run_in_background` 仅在本会话有任务服务和控制器时公开。注册被拒绝才回退前台，不能在命令启动失败后重试。
6. **顾问白名单**：扩展子代理时必须同步更新白名单和 allow-only 限制；否则 `bash` 会被过滤掉或 `allow` 校验失败。
7. **Git Bash 后续被卸载/升级**：缓存结果要能失效；路径消失时失败并回退 `pwsh`，不要悄悄用 WSL 或 PowerShell 执行 Bash 文本。

## 9. 完成定义

- [x] Windows 有 Git Bash 且主 Agent 为 `danger-full-access` 时，模型工具列表中只有 `bash` 作为 shell 工具，调用真正进入 Git Bash。
- [x] Windows 无 Git Bash、非完全权限、非主 Agent 均保留或恢复内置 `pwsh`，非 Windows 不改变宿主的 shell 工具。
- [x] `npm run typecheck`、`npm test`、`npm run build` 通过；新增检测/路由/runner 测试覆盖上表关键场景。
- [x] 不改 DSH 源码、不替换 `ctx.shell`、不破坏已有顾问/提示词优化功能，不覆盖用户已有未提交修改。

## 10. 一期实施记录（2026-12-21）

- 新增 `src/host/git-bash-detect.ts`、`src/host/git-bash-tool.ts`、`src/host/git-bash-takeover.ts` 及三组对应测试；`src/index.ts` 增加 `gitBashShellTakeover`（默认 `true`）、`gitBashPath`（默认空字符串）和可选注入。前台 `bash` 按 P0–P4 完成，`run_in_background` 未实现也未公开。
- 验证：`pnpm test` 17 个文件、116 个用例全部通过（其中 Git Bash 新增 35 个）；Host/Client 类型检查及 tsdown 临时目录构建通过。按用户要求未覆盖当前链接的 `lib`。
- 用户自行构建并重启 DSH 后实测确认主 Agent `danger-full-access` 下的 shell 工具是 `bash`：`$BASH_VERSION` 为 `5.3.15(2)-release`，`uname -s` 为 `MINGW64_NT-10.0-26300`，确认实际由 Git Bash 执行。

## 11. 二期：后台任务（已验收）

二期沿用一期的主 Agent、完全权限和 Git Bash 路径检查。任务服务和本会话的原生控制器都可用时提供后台任务；否则仍走前台超时终止路径，不暴露 `run_in_background`。

参考实现（DSH 0.3.0-rc.4）：`../deepseek-harness/packages/shell/tool-bash/src/index.ts` 的 `startJob` / `waitOnJob` / `bashTool`，以及 `src/background.ts` 的 `processJob` / `processOutcome` / `processSources` / `ringDelta`。只移植行为与接口契约，不依赖该包的私有导出。

### P5：`ctx.jobs` 可选接入与工具面

- [x] 补 `@deepseek-ai/dsh-jobs` 开发依赖（类型）；把 `ctx.jobs` 作为可选注入，不要加入插件静态的 `inject`。`job_output`、`job_list`、`job_kill` 由已装载的 `dsh-tool-jobs` 提供，本插件只做 producer，不重复注册。
- [x] 仅在 `ctx.jobs` 已装载且能提供 controller 时，为 `bash.parameters` 增加 `run_in_background?: boolean` 并采用 job-backed 的等待路径；registry 缺失、卸载或重载时切回一期前台-only schema，恢复时重新注册，不能重复注册、丢失现有接管/限制和 disposer。
- [x] `timeoutMs` 的参数说明随能力切换：可转后台时说“到期转为后台任务”，否则保持“到期杀死”。没有 registry 时显式传 `run_in_background: true` 应抛 `ToolContextUnavailableError`（`background jobs unavailable: load @deepseek-ai/dsh-jobs and @deepseek-ai/dsh-tool-jobs`），不能静默降级。`sandbox_permissions` / `justification` 仍不公开并拒绝。
- [x] 不新增开关，按内置默认行为在服务可用时启用后台执行与超时提升；不改变一期 `gitBashShellTakeover` / `gitBashPath` 的语义。

### P6：job producer 与生命周期

- [x] 新建 Git Bash 的 job 适配模块（建议 `src/host/git-bash-jobs.ts`）：用 `ctx.jobs.start({ kind: 'bash', label: args.command, owner: exec.agent.id, toolCall: { callId: exec.callId, rootCallId: exec.rootCallId }, output, run })` 注册，身份字段与内置 `startJob` 一致；输出源用 `SubprocessHandle.collected.stdout/stderr.readFrom(fromByte)` 的 offset reader，不要用消费式 `collected.text`。
- [x] `run` 同步返回 `JobHooks`：内部用任务自有的 `AbortController` / signal 启动 `ctx.subprocess.spawn`，不能用 `exec.signal` 作为已发布 job 的取消信号。`cancel(reason)` 幂等，终止整个 Windows 进程树并等待 `done`；`done` 永不 reject，正常退出映射 `completed` + `exitCode` / `detail: exit code: N`，被 kill 映射 `killed`，启动失败映射 `failed`，且结算前释放资源。
- [x] 后台启动：参数与权限预检通过后注册并立即返回 `{ kind: 'background', jobId, cwd }`，不套 timeout。`exec.signal` 的后续 abort 只停止本次等待、不杀已发布 job（取消权归 `job_kill`、owner disposal 和 teardown）；预取消不得注册或 spawn。
- [x] 前台调用在 registry 存在时也从启动即注册为 job 并用 `ctx.jobs.wait` 等待：`timeoutMs` 内结算则返回通常的 foreground 结果并 `registry.remove`（模型没看过 id，不发完成通知）；仍然 running 时返回 `{ kind: 'promoted', cwd, jobId, timeoutMs, output }`，`output` 用一次消费式 `registry.read` 的种子，后续 `job_output` 从此续读，不重不漏。等待在准备阶段到期时按内置语义停止并返回空的 timedOut 结果。
- [x] 前台等待遇到 `exec.signal` abort 时要 kill 并等结算后抛 `TOOL_ABORTED`，不留孤儿；外部（Web 任务列表 / `job_kill`）杀掉前台 job 时，foreground 结果带 `stopped` 原因并正确渲染。
- [x] `ctx.jobs.start` 被拒绝（owner 的 job 上限、无 controller 等）时记 warning 并回退一期前台 deadline kill，不能把可运行命令变成工具错误；关闭超时转后台或没有 registry 时也走原前台路径。owner disposal、session stop、teardown 的结算交由 `ctx.jobs` 生命周期，并补插件卸载/重载不留重复监听的测试。

### P7：结构化结果、渲染与展示

- [x] `bash.output.schema` 扩成与内置一致的三分支 `oneOf`：`background`（`jobId`、`cwd`）、`promoted`（`cwd`、`jobId`、`timeoutMs`、`output`）与现有 `foreground`（可加可选 `stopped`）；各分支均 `additionalProperties: false`，`presentationMeta` 仍返回 `{ cwd }`。
- [x] 文本渲染对齐内置：后台启动返回 `started background job <jobId>`；promoted 返回 `[still running after <timeoutMs>ms; moved to background job <id>]` 加已读输出；foreground 增加 `[stopped: <reason>]` 标记。渲染输出与 `parseExitStatus` / 终端卡片继续兼容。
- [x] `presentCall` / `presentResult` 区分三种 kind：后台启动与 promoted 用通用卡片、不伪造终端退出状态；前台仍走 terminal 卡片，外部停止带原因。测试 snapshot 与 replay。

### P8：测试与文档

- [x] 补齐 schema/注册测试：无 `ctx.jobs` 时看不到 `run_in_background` 且强制传入报错；有 registry 时出现；registry 卸载/重载切回并恢复；controller 缺失或 `ctx.jobs.start` 被拒绝时回退。
- [x] 生命周期测试：后台返回 job id、`job_output` 消费不重复、`job_kill` 终止进程树、完成通知只发一次；前台 job 内结算后记录被 remove；超时 promoted 的种子可续读；等待 abort、外部 kill、owner disposal、session stop 都正确结算。
- [x] Windows 实机验证：用真实 Git Bash 子进程覆盖管道、子 shell、`sleep` / 子进程和整个进程树清理；不能只靠 mock 或 Node 计时器。跑 typecheck / test / build 并保持原链接 `lib` 不被意外覆盖。
- [x] 更新 `README.md`、`docs/DETAIL.md`、`CHANGELOG.md` 中“只提供前台、不提供 `run_in_background`”的说明，勾选本节与验证矩阵中的后台任务项。

### 二期实施和验证记录（2026-12-21）

- 通过 `ctx.tools.include` 提供两份稳定的 `bash` 定义，根据 Agent 作用域内原生 `tool-jobs` 的加载状态选择，在空闲或 `step/end` 切换，不打断已捕获的 PTC 绑定。注册最终由 `jobs.start` 判定。
- 启动器只将自身加入不允许脱离的匿名 Windows Job。命令作为独立参数交给 Git Bash，不拼入启动器代码；不改 DSH 的 Job 配置、`ctx.shell` 或桌面 profile。
- Windows 实机验证分别使用桌面版（Electron 44.11.5）和 npm 全局安装的 Web 版（Node 26.13.0）DSH `0.3.0-rc.4`。测试在独立 Cordis 实例中装配原生 PTC、任务注册表、控制器和子进程服务，使用测试 Agent 和收件箱，不需要模型供应商；与下方用户实测分开验证。
- 用 `ps` 取得 WINPID，再用 `tasklist` 检查 `job_kill` 前后进程是否存活。也覆盖无控制器时前台到期清理、启动失败、外部停止、会话归档、所有者释放及并发卸载。
- 实施时工作区的 Vitest 17 个文件、126 项通过，其中 Git Bash 45 项。Host 和 Client 隔离类型检查与临时打包通过，两套运行时均已加载打包的 Host 并验证启动器参数和退出码。隔离验证结束时，桌面链接的 `lib` 的 105 个文件与实施前的路径、时间、大小和 SHA-256 一致。

从仓库根目录用 Git Bash 运行，按已安装的环境选择：

```bash
# 桌面版 DSH 会话
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" test/git-bash-jobs.windows.mjs

# npm 全局安装的 Web 版
node test/git-bash-jobs.windows.mjs "$(npm root -g)/@deepseek-ai/dsh"
```

### PTC 真实对话验收（2026-12-21）

- 在 Windows 完全权限会话中，用户要求模型用 Bash 启动后台任务。模型执行 `for` 循环，每 2 秒打印一次序号和时间，并在任务运行期间回复了 `bash-` 开头的任务 ID。
- 用户截图显示，对话已完成，右侧「后台任务」仍有一项在运行。展开后能看到原命令和从 12:22:40 到 12:22:50 的 6 条连续输出。
- 这次对话确认了后台启动和面板展示。超时转后台、续读和停止进程树由上述 Windows 集成测试覆盖。

### 提交范围与发版前检查

- 按暂存内容在临时目录验证，排除独立的顾问权限改动及其 5 项测试。使用已有开发依赖，`npm test` 通过 17 个文件、121 项用例；`npm run build`（含类型检查）通过，`npm pack --dry-run` 确认包内含 `lib/git-bash-launcher.js`。
- **发版前需解决对等依赖冲突**：npm 12.2.2 离线执行 `npm ci --dry-run --ignore-scripts --offline` 时报告 `ERESOLVE`。项目固定 `@deepseek-ai/cordis@4.2.0`，但 `@deepseek-ai/dsh-agent@0.3.0-rc.4` 要求 `~4.2.1`，部分 DSH 包也仍为 `0.3.0-rc.2`。加 `--legacy-peer-deps` 仅验证了安装计划能解析，未做全新安装。发布工作流使用普通 `npm ci`，打标签前应统一开发依赖并验证全新安装。
- 发版前已解决上述对等依赖冲突：全部 DSH 开发依赖统一为 `0.3.0-rc.4`，`@deepseek-ai/cordis` 升至 `4.2.1`，`@deepseek-ai/schemastery` 升至 `3.20.1`，并重新生成 `package-lock.json` 和 `pnpm-lock.yaml`。全新 `npm ci`、typecheck、test、build 和 `npm pack --dry-run` 均通过。

## 12. 专用顾问的前台接管

顾问使用私有预设 `dsh-tools-advisor`。模型只能直接调用 `run_code`，命令工具在 PTC 程序内使用。Windows 上开启接管并检测到 Git Bash 后，仅当专用顾问自己的会话处于 `danger-full-access` 时，才把程序内的 `pwsh` 换成 `bash`。普通子代理继续使用 `pwsh`。

- 顾问创建时沿用主会话当时显式设置的沙箱模式，临时授权不继承。主会话之后切换权限，不会改变已创建顾问的权限。
- 切换时同步调整工具白名单、SDK 声明和执行守卫。执行前重新检查当前权限，旧步骤持有的工具不能在权限收紧后启动 Git Bash。
- 顾问不提供 `run_in_background`，也不把超时命令转为后台任务。主 Agent 的后台任务条件保持不变。

沿用第 11 节的两条 Windows 验证命令。DSH `0.3.0-rc.4` 桌面版和 Web 版运行时均通过主 Agent 后台任务和顾问 PTC 两项集成测试。顾问用例覆盖工具列表过滤、实际前台命令、权限收紧时回退 `pwsh` 及卸载时恢复原白名单。

## 13. PTC 外层时限与转后台（0.3.0-rc.5 桌面版）

`run_code` 的计时包含嵌套工具。默认它和 `bash` 都等待 120 秒，外层先开始计时，可能在 Bash 返回任务编号前取消调用。单独缩短 Bash 等待时间则可以转后台：在桌面会话实测 900 毫秒后任务仍在运行，前后台进程号相同，`job_output` 仅返回剩余输出。

按外层调用令牌记录截止时间，嵌套 Bash 最多等待剩余时间减去返回余量（剩余时间的五分之一，最多 2 秒）。只缩短前台等待，不延长外层预算、不重跑命令，不改变显式后台、手动取消和顾问的权限。

用第 11 节的桌面命令运行 Windows 集成测试。使用原生 PTC 注册表、任务服务和 Git Bash，用短时限替身模拟 PTC 运行时的默认、显式和封顶时限。修复前可复现外层丢弃结果；修复后三种情况均返回任务编号和前段输出，续读只收到后段。此次未验证 Web 版。

## 14. 全量 Windows 环境变量注入

每次 Git Bash 调用前用 `reg.exe query` 读取 `HKCU\Environment` 和 `HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Environment`，合并系统级与用户级环境（用户级覆盖，`Path` 按 Windows 规则追加，展开 `REG_EXPAND_SZ`）后作为显式 env 传给 subprocess。显式 env 在 `scrubbedParentEnv()` 之后合并，因此名称含 `KEY`、`PASSWORD`、`SECRET` 或 `TOKEN` 的 Windows 用户变量也能进入 Git Bash。`GIT_BASH_ENV_OVERRIDES` 和本次 DSH 变量仍然最后覆盖。读取失败、超时或输出被截断时沿用继承环境。

实测本机 12 次样本：用户级 median 46.8ms、系统级 median 54.1ms、两级并发 median 57.3ms；PowerShell 读取约 254ms，因此使用 `reg.exe`。测试不输出任何变量名或值。

同一个 `run_code` 程序的嵌套 Bash 调用通过 `exec.parent.token` 共享一个 `WeakMap` 中的读取 Promise：第一次 Bash 调用读取并写入，后续 Bash 调用直接复用，程序结束后的新程序会重新读取。缓存不进入工具说明、系统提示或结果，不改变模型可见内容。

## 15. 注册表变更通知缓存

用 `RegNotifyChangeKeyValue` 监听 `HKCU\Environment` 和 `HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Environment` 的 `REG_NOTIFY_CHANGE_LAST_SET`：事件触发后只把全局快照标为失效，下一次 `bash` 再读；监听就绪后跨 `run_code` 复用同一快照，监听不可用时退回第 14 节的 `run_code` 级缓存。watcher 通过 `powershell.exe -EncodedCommand` 调 Add-Type P/Invoke，每隔 50ms 查一次事件句柄，不读取变量值；插件停用或检测失败时终止。模型可见内容不变。
