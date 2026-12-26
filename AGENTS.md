# dsh-tools

DeepSeek Harness 的轻量插件，显示名为 **工具箱**，包名仍为 `@alm-allen/dsh-tools`。它提供以下功能：

- **提示词优化**：在工具箱配置选择专用模型和思考强度，点输入框模型选择器右侧的星星，结合草稿和主会话上下文按意图简短改写或整理成执行文档。结果只回填，不自动发送，可撤销。
- **精简思考**：在带工具的对话请求前插入固定示范，按 Session 开关，并可在插件管理页按模型 id 过滤，不写会话记录。
- **顾问**：注册 `consult_advisor` 工具，把当前对话投影后交给独立的「顾问」子代理评审；模型菜单里按 Session 开关，模型和推理等级在插件配置页统一配置，顾问对话显示在 DSH 原生子智能体界面。
- **Git Bash 接管**：Windows 上仅为完全权限的主 Agent 和专用顾问提供 `bash`，仅主 Agent 有原生任务服务和控制器时支持后台执行。
- **通知中心**：侧边栏底部账号行右侧的铃铛汇总跨会话任务结果、待办、插件更新和 DSH 新版本。窗口通知独立于铃铛，插件更新可在卡片或更新气泡中确认。
- **项目记忆**：AI 在当前项目内直接保存和修正知识，按需用 `memory_research` 整理来源、标记冲突。工作历史单独召回，管理页可查看依据和版本。
- **DSH 自动压缩上下文**：工具箱配置项 `autoCompaction` 默认关闭，在运行时覆盖各预设的原生 `auto`，包括顾问。保留 `/compact`，不改写预设，停用工具箱时恢复。
- **插件页文档**：默认隐藏插件管理页所有插件的 README / 详细介绍，开关在工具箱配置页。

不声明 DSH 版本白名单：`package.json` 不写 `engines.dsh`，也不在 `peerDependencies` 里声明 `@deepseek-ai/dsh-*` 的版本范围，避免版本校验拒绝加载。DSH 开发依赖统一对齐 `0.3.0-rc.4`，配套 `@deepseek-ai/cordis@4.2.1` 和 `@deepseek-ai/schemastery@3.20.1`，只用于类型检查和构建，详见“兼容性”一节。

## 先看哪里

| 要改什么 | 先读 |
| --- | --- |
| Host 配置、注册入口 | `src/index.ts` |
| DSH 自动压缩配置覆盖与热重载 | `src/host/auto-compaction.ts`、`test/auto-compaction.test.ts` |
| 项目记忆、工具提示与版本管理 | `docs/memory.md`、`src/host/memory/tools.ts`、`src/host/memory/memory-reminder.ts`、`src/host/memory/store.ts` |
| 记忆语义检索与冲突复核 | `src/host/memory/memory-research.ts`、`src/host/memory/memory-model.ts`、`test/memory-research.test.ts` |
| 记忆管理页与工具展示 | `src/client/memory/MemoryManager.tsx`、`src/client/memory/MemoryToolRow.tsx`、`src/shared/memory-contracts.ts` |
| Git Bash 检测、权限与工具切换 | `src/host/git-bash-detect.ts`、`src/host/git-bash-takeover.ts` |
| Git Bash 工具契约、后台任务和 Windows 进程树 | `src/host/git-bash-tool.ts`、`src/host/git-bash-jobs.ts`、`src/host/git-bash-process.ts`、`src/host/git-bash-launcher.js` |
| 提示词优化请求、上下文引用与草稿回填 | `src/host/prompt-optimizer.ts`、`src/host/quoted-message.ts`、`src/shared/prompt-optimizer.ts` |
| 提示词优化按钮、草稿编辑与逐颗弹跳 | `src/client/prompt-optimizer/PromptOptimizer.tsx`、`src/client/prompt-optimizer/draft.ts` |
| 提示词优化波纹、局部折射和流动边框 | `src/client/prompt-optimizer/OptimizerRipple.tsx`、`src/client/prompt-optimizer/ripple.ts`、`test/optimizer-ripple.test.ts` |
| 精简思考示范、插入规则 | `src/host/seed/reasoning-seed.ts`、`src/host/seed/reasoning-seed-replay.ts` |
| 精简思考 Session 存储、模型过滤与路由 | `src/host/seed/session-store.ts`、`src/host/seed/model-catalog.ts`、`src/host/seed/routes.ts` |
| 顾问系统提示、工具描述 | `src/host/advisor/prompt.ts` |
| 顾问子代理执行、专用预设、转录引用 | `src/host/advisor/subagent.ts` |
| 顾问请求、超时、重试与用量 | `src/host/advisor/request.ts`、`src/host/advisor/index.ts` |
| 顾问 Session 状态、历史与持久化 | `src/host/advisor/selection-store.ts` |
| 顾问工具契约与路由常量 | `src/shared/advisor-contracts.ts` |
| 客户端插槽注册 | `src/client/index.tsx` |
| 插件页文档隐藏 | `src/client/plugin-settings.ts` |
| 精简思考模型菜单行 | `src/client/seed/SeedMenuSwitch.tsx` |
| 精简思考模型过滤页 | `src/client/seed/SeedModelFilterSettings.tsx` |
| 插件配置页共享布局组件（分组卡、设置行、选择器） | `src/client/settings-components.tsx`、`src/client/ModelRoutePicker.tsx` |
| 模型 logo 组件与品牌图形 | `src/client/ModelLogo.tsx`、`src/client/model-brand/` |
| 顾问模型菜单开关 | `src/client/advisor/AdvisorMenuSwitch.tsx` |
| 顾问插件页模型与思考强度配置 | `src/client/advisor/AdvisorModelSettings.tsx` |
| 通知存储与更新投递 | `src/client/notifications/center.ts`、`src/client/notifications/desktop-updates.ts`、`src/client/notifications/question-replies.ts`、`src/client/plugin-updates/monitor.ts`、`src/client/plugin-updates/notifications.ts` |
| 会话事件与系统窗口通知 | `src/client/notifications/session-notifications.ts`、`src/client/notifications/window-notices.ts` |
| 铃铛、卡片与离线演示 | `src/client/notifications/NotificationBell.tsx`、`src/client/notifications/BellIcon.tsx`、`src/client/notifications/NotificationItem.tsx`、`demo/notification-bell.html` |
| 客户端文案 | `locale/*.json`、`src/client/seed/locales.ts`、`src/client/advisor/locales.ts`、`src/client/notifications/locales.ts`、`src/client/memory/locales.ts` |

## 不可破坏的约束

### UI

- **不引入通用样式注入层。** 当前没有 `src/client/common/plugin-style.ts`，也没有 `advisor/styles.ts` 或 `seed/styles.ts`；不要重新创建这类文件，不要引入插件自己的 CSS 主题。仅有的例外是 `src/client/plugin-settings.ts` 为所有插件页文档隐藏注入的一条 `<style>`（限定在 `[data-plugin-detail] [data-detail-document]`），`src/client/prompt-optimizer/PromptOptimizer.tsx` 内仅含逐颗弹跳类名 keyframes 的局部 `<style>`，以及 `src/client/seed/SeedModelFilterSettings.tsx` 内仅服务于模型范围弹窗、以 `.dsh-seed-mcl` 前缀隔离的 ModelChecklist 复刻样式；都只用于对应组件，不要扩展成通用样式系统。
- 控件一律使用 `@deepseek-ai/dsh-client-ui-primitives`：`Switch`、`Input`、`SegmentedControl`、`Tooltip`、`MenuSurface`、图标等。允许在组件里写最小的 `style` 布局（flex、间距、尺寸），但不要写颜色主题、弹层外观或一套自己的设计系统；提示词优化已确认的逐颗弹跳样式只留在该组件内。
- 精简思考与顾问都挂在 `conversation.input.model.options`，都是一行原生开关；顾问不注册 `conversation.input.model.pane` 详情页，模型和思考强度在插件配置页统一配置。
- 精简思考的模型过滤页挂在 `plugins.bundle.config`，key 必须是 `PACKAGE_ID`；它只处理 `view: 'page'`，控件一律用原生 `Checkbox`、`Button`、`Input`、`Switch`。
- 插件配置页的「默认开启精简思考」和「默认开启顾问」两个开关控制新 Session 的默认值，二者默认关闭，走原生 `configForms` 的 `dsh-tools` 表单。
- 插件页文档隐藏按 `[data-plugin-detail] [data-detail-document]` 覆盖插件管理页的所有插件详情页；配置走原生 `configForms` 的 `dsh-tools` 表单，默认开启。不要缩回只隐藏工具箱自己，也不要把规则扩展到插件详情页之外的 Markdown 区域。
- 顾问开关行不要加 `data-model-menu-pane`，不要退回到自绘 popover、详情面板或底部状态条。
- 顾问状态读取期间开关行必须保持挂载，用「读取中…」占位；不要因为状态还没返回就整行返回 `null`，否则模型菜单会先少一行再插入。
- 顾问是 DSH 原生子代理，不使用自定义会话面板；不要恢复已删除的 `src/client/advisor/AdvisorPanelSection.tsx` 或 `conversation.session.panel.section` 注册，也不要用伪造的 `subagentchat` 地址替代原生子代理界面。
- 原生 `Switch` 不接受 `style`；需要布局时放在带有 `style` 的父元素里。原生图标组件的 `IconProps` 也不接受 `style`，需要时用 `span` 包住。
- 不要再恢复已经删除的 `AdvisorMenuOption.tsx`、`AdvisorModelOption.tsx`、`skin-effort-card.ts`，也不要依赖 `dsh-claude-style` 皮肤。

### 通知中心

- 铃铛挂在 `sidebar.footer.action`，宽侧边栏中按账号按钮实测位置叠放在账号行右端并预留文字内边距；连接或桌面更新指示器出现时随账号按钮的可占宽度让位。铃锤平时高亮，与右上角蓝点共用 DSH 原生品牌蓝变量，蓝点仅表示存在未读消息，已读不删除卡片；但待处理的插件更新和 DSH 新版本（`isPendingUpdateNotification`）无论是否已读都必须计入蓝点和未读计数，直到更新完成或不再待更新。
- 同轮更新一次调用 `publish(...notifications)`，只在有效投递或点击空铃铛时摇铃。空列表不展开面板，使用原生聊天气泡提示，铃铛短暂放大并变为纯红色后恢复；气泡直接显示、不播放淡入淡出动画，整体向左错开、弯钩尾巴的尖端对准铃铛中心。铃身与铃锤独立摆动，消息列表容器保持静止，遵循系统减少动态效果设置。
- 新通知到达时，铃铛上方显示约 5.5 秒的摘要气泡（标题和消息），文字用 DSH 非聊天区 14px 字号，气泡最宽为左侧栏宽度的 120%（按实测侧栏宽度随缩放更新），且气泡最右侧不超过左侧栏最右侧的 130%，允许换行向上扩展，尾巴按实际尖端测量对准铃铛中心。指针停在气泡上或焦点在气泡内时暂停计时，移开且失焦后重新从 5.5 秒计起；连续到达时排队展示，每条显示满 5.5 秒才轮到下一条，不立即覆盖当前气泡。点击普通气泡直接展开通知中心；已知的旧记录、已读记录和列表已打开时不触发气泡。摘要只给新到且未读的通知，不写入通知存储。普通摘要气泡不显示关闭叉号；带 `bubble.persistent` 的常驻更新气泡和提问气泡显示右上角「×」，叉号 hover 或键盘聚焦时高亮，提问气泡关闭后移除。
- 插件更新气泡带 `bubble.persistent`：不自动消失，关闭后写 `bubbleDismissed`。DSH 新版本气泡另带 `bubble.pinned`：不因点击铃铛或 `clearAll` 被清除；未读时右上角「×」只关闭本次展示，重载仍会显示；一旦在通知中心看到该卡片并被标为已读，摘要气泡立刻收起、之后重载不再显示，但记录和蓝点仍保留，只有更新状态确认不再有该版本后才移除。插件更新气泡带与底部说明文字同行的「确认更新」按钮，DSH 新版本气泡按 `dshDesktop.updates` 的状态提供「更新」「查看进度」「安装并重启」「重试更新」按钮，不另建更新器；消息流卡片里的 DSH 更新采用左文右按钮的横向布局，标题说明在左、独立按钮在右，卡片正文不可点；图标使用 dsh-client-ui-primitives 的 FishLogo。客户端还常驻隐藏侧栏的官方 `DesktopUpdateIndicator`，只跳过设置入口与带 `data-phase` 的连接指示器。其他会话的 `question` 提醒带 `bubble.question`，显示问题正文；有选项时渲染带序号（多选为复选框）的可点击选项行（支持单选/多选），长描述单行省略并以 Tooltip 显示全文，下方输入框和回复按钮与选项行等宽，可用 `PendingQuestion.answer` 提交结构化选项答案或自由文本；这种提问只存在于铃铛上方的气泡，不进入通知中心列表也不落盘，气泡带可主动关闭的「×」并常驻至关闭或回答后移除；当前会话不显示这类气泡。
- 修改图标或动效时同步离线演示。演示中的手动主题切换与模拟投递仅用于预览，不接入真实通知存储，不能替代 DSH 实机验收。
- 通知是独立、通用的记录流（`src/client/notifications/center.ts`）：按 id 去重、时间倒序、最多 50 条。待办只在内存保留，处理后移除；窗口预览的回复、问题和审批正文不写入 localStorage。
- 周期检查只调用 DSH PluginManager 的 `listBundles` / `listVersions`，只通知 `update: 'registry'` 的已安装插件。仅在用户确认后重新校验版本与兼容性并调用 `updateBundle`，不自行访问注册表，不代为批准构建脚本。
- 只取已声明 bundle、兼容当前 DSH、未弃用且非预发布的版本；检查失败保留通知流中的已有记录，用户可清空记录，已读或替换卡片不重复摇铃。

### 项目记忆

- 按会话项目根隔离，无法确认项目根时不读写，不回退到全局库。普通记忆直接保存，不再走铃铛确认。当前知识默认排除工作历史和已被取代的记录。
- Deep Research 只接收检索问题与当前项目候选记忆，不传主会话转录或工具。研究结果只能标记冲突，不能改写正文。主会话核对证据后按版本修正。
- `memoryResearchModelRoute` 只控制 Deep Research，默认跟随当前会话。指定线路失效时只返回本地候选，不切到会话或其他供应商。工作历史压缩仍跟随主会话。
- 测试使用临时 `DSH_HOME` 或注入临时存储目录，研究请求使用模拟模型，避免读写真实项目记忆。

### Git Bash 接管

- 不替换 `ctx.shell`。仅在 Windows 检测到 Git for Windows 时接管，排除 WSL 启动器。按 Agent 切换 `bash` / `pwsh`，执行前再次检查主 Agent 或专用顾问子代理身份和各自 Session 的 `danger-full-access` 模式。
- 只在本会话可用原生任务控制器时提供 `run_in_background`。后台任务交给 `ctx.jobs` 管理；超时转后台后从已读位置续读，不能重新执行命令。
- 保留独立启动器的构建入口和打包清单。限制 MSYS 子进程脱离时只约束启动器，不能把 DSH 宿主放入嵌套 Windows Job。

### 顾问

- 工具名固定为 `consult_advisor`，开关状态路由固定为 `/api/dsh-tools/advisor/state`（只读写 `{ sessionId, enabled }`），插件页读取思考强度档位走 `/api/dsh-tools/advisor/settings`。
- 顾问系统提示词、输出约定、工具描述和参数说明使用英文；不要把 `src/host/advisor/prompt.ts` 改回中文。
- 顾问由 subagents runtime 的独立子会话执行，固定 `name` 为 `advisor`、`label` 为「顾问」；同一父会话树至多一个，再次咨询复用已有顾问。主代理转录必须以带发言者标注的引用材料传入，不能伪装成顾问自己的原生 assistant/tool 消息。引用转录不包含主代理的 system 消息和 reasoning 块，只保留可见文字、工具调用与结果、图片等。
- 顾问专用预设 `dsh-tools-advisor` 仅在创建或恢复子代理的瞬间临时注册到 `agentPresets`，随后注销；不要写进 `cordis.patch.yml`，也不要提供用户可选的预设入口。
- 顾问专用预设挂载原生 PTC 注册表，不启用 `persona.complete`。模型只能直接调用 `run_code`，该保留入口不能写入 `tools.restrict`。程序内工具白名单固定在 `advisorSubagentAllowedToolNames()`：`read`、`read_image`、`glob`、`grep`、`web_search`、`web_fetch`、终端和只用于顾问文档的 `apply_patch`；不要启用 `write` / `edit`。全局注册工具会通过 own scope 注入漏进来，所以 `advisorSubagentToolRestriction()` 的 allow-only 限制、SDK 与装配后的 `filterAdvisorSubagentTools` 过滤和 `tools.guard` 三处都必须保留。
- 顾问开关按 Session 覆盖，不继承祖先会话；没有显式选择时使用插件配置的「默认开启顾问」开关（默认关闭）。模型和思考强度所有会话共用插件配置页的 `advisorModelRoute`（`{ provider, model, reasoningEffort? }`），旧版的 `advisorProvider` / 字符串 `advisorModel` / `advisorReasoningEffort` 只作读取回退，插件页保存时会原子清理并写入 `advisorModelRoute`。开启后才会把该对话和工具交互作为引用材料发给顾问模型，并产生独立用量。
- 状态修改必须走 `isSameOriginMutation`；不要把凭据、原始 token 或未脱敏的上游错误写进浏览器 DTO。
- 顾问历史最多 8 条，建议截到 6000 字符，问题和详情各 1000 字符；不要把完整对话投影或 `evidence` 写入状态文件。

### 提示词优化

- `src/host/prompt-optimizer.ts` 的 `SYSTEM` 提示词保持英文。区分咨询与实施，复杂任务可补充排查方法、条件判断和结果验证。目标、约束和授权以用户提供的信息为准，不编造需求、决定、示例或事实。

### 精简思考

- 只修改本次请求的 `messages` 副本，不写会话、不进系统提示、不 append 事件。
- 示范正文是前缀缓存的一部分，没有明确理由不要改字；改字会让所有已开启 Session 的前缀缓存失效一次。
- Session 覆盖保存在 `$DSH_HOME/storages/dsh-tools-reasoning-seed.json`，路由是 `/api/dsh-tools/reasoning-seed`。
- 插入按原始消息位置和固定节奏进行，不要改成“每次都插在最新消息前”，否则旧示范会移动。
- 精简思考始终跳过 ID 中含 `GPT` 的模型（不区分大小写），不能从共享目录中移除这些模型或影响优化器、顾问。其他模型默认勾选，只保存用户停用的 ID 集合，同一 ID 跨线路共用勾选。目录必须从当前 `ctx.llm.listProviders()` / `listModels()` 读取，不要扫描 multi-provider 的私有存储文件。
- 模型菜单的「精简思考」行在当前模型被过滤时（ID 含 GPT 或未在生效范围勾选）返回 `null` 隐藏，切回未过滤模型再显示；过滤判断统一用 `isSeedModelFiltered`，配置页保存范围通过 `src/client/seed/model-filter-store.ts` 同步给菜单。
- 精简思考默认关闭；插件配置的「默认开启精简思考」开关（默认关闭）只决定新 Session 的默认值，Session 覆盖优先。Session 的显式选择必须持久保存，不能因为值等于当前插件默认就删除，否则改默认会重新开启用户已经关掉的 Session。
- 监听器缺省不能注入：`installReasoningSeed` 未提供 `enabled` 读取器时必须视为关闭。

### 文案与标识

- 插件显示名是 `工具箱`（英文 `Toolbox`），包名保持 `@alm-allen/dsh-tools`。改名只动显示名、描述和文档，不要改包标识。
- 客户端文案必须走 locale 命名空间：`dsh-tools-advisor`、`dsh-tools-seed`、`dsh-tools-notifications`、`dsh-tools-memory`。新增文案同时补 `zh` 与 `en`。
- 源文件、配置和文档使用 UTF-8，不带 BOM。

## 兼容性

- 不为旧 DSH 版本保留兼容层、本地平台类型补丁或回退分支；插槽与服务直接使用 `@deepseek-ai/dsh-*` 开发依赖的类型。
- 不要在清单里重新加入 DSH 版本限制：`engines.dsh` 和 `@deepseek-ai/dsh-*` 的 `peerDependencies` 版本范围都会被 DSH 当作加载门槛。
- 新 API 的行为以当前安装的 DSH 源码或 `../deepseek-harness` 中的对应版本为准；不要凭记忆猜 slot props。
- 当前桌面 profile 通过 Junction 指向本目录：`C:\Users\alm\.dsh\profiles\desktop\node_modules\@alm-allen\dsh-tools`。改完执行 `npm run build`，刷新页面或重载插件即可；不需要重新安装。
- 本机同时使用 `dsh-agent-preset`：它必须把 `dsh-tools-advisor` 排除在子代理按模型自动选预设及汉化、引导注入之外，否则顾问会被切回 `ptc` 或其提示词被改写。相关豁免在它的 `plugins/agent-preset.mjs` 与 `plugins/zh-common.mjs`。
- `lib/` 是构建产物，已被 gitignore；不要提交 `lib/`、`node_modules/` 或临时 tarball。

## 开发与验证

```powershell
npm install
npm run typecheck
npm test
npm run build
npm pack --dry-run
```

- 改 Host 配置、顾问请求或 seed 插入规则后，至少跑 typecheck、test、build。
- 改 Git Bash 任务或进程管理后，在 Windows 运行 `test/git-bash-jobs.windows.mjs`；桌面版和 Web 版命令见 [Git Bash 验收记录](./docs/git-bash-shell-takeover-todo.md#二期实施和验证记录2026-12-21)。
- 改客户端后必须重新 build；当前没有浏览器自动化测试，UI 需要真实打开 DSH 页面确认。
- 提交前检查 `git status` 和 `git diff --check`，不要把 `lib/`、`node_modules/`、临时 `.tgz` 或无关文件带进提交。
- 推送 `vX.Y.Z` tag 会触发 `.github/workflows/release.yml`；tag 必须与 `package.json` 的 version 完全一致。工作流只创建 GitHub Release，不发布 npm。已有 tag 可用 workflow_dispatch 填写 tag 重跑。
- 发版按 [发布流程](./docs/release.md) 使用仓库工作流：同步 `package.json` 和 `package-lock.json` 的根版本，更新 `CHANGELOG.md`，通过上述检查后提交。推送前确认目标 tag 尚未占用，推送后核实 Actions 结果和 GitHub Release。仅在用户单独要求时发布 npm；默认用户已配置好 `NPM_TOKEN`，未配置直接请用户配置，发布命令成功即视为完成、不轮询 registry。

## 代码风格

- 跟随仓库现状：2 空格缩进、无分号、ESM、TypeScript 严格模式。
- 注释只写读代码读不出来的约束、坑和兼容性事实；不要复述代码。
- 不为了抽象而抽小函数；只在有真实复用、边界或生命周期需求时抽取。
- 不顺手改与当前任务无关的格式、命名或依赖。

## 资料

这里有dsh官方git仓库源码：`../deepseek-harness`
