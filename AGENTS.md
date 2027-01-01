# 工具箱 · dsh-tools

`@alm-allen/dsh-tools` 把几项独立能力接入 DSH。排查前先分清三件事：**谁有权操作、状态属于哪个项目或会话、用户看到的是原始数据还是临时展示。** 例如，用户在管理页能看到所有本地项目，不代表当前会话的记忆工具也有这份权限。

## 从哪一侧开始

[宿主入口](src/index.ts) 声明配置并安装服务，[客户端入口](src/client/index.tsx) 注册插槽与语言资源，`src/shared/` 放两端共用的契约。改变字段时沿调用链检查默认值、解析、传输、展示和测试。面向用户的行为看 [README](README.md) 与 [插件内说明](docs/DETAIL.md)，近期变化看 [更新记录](CHANGELOG.md)。

| 要查的行为 | 从这里开始 |
| --- | --- |
| 项目归属、目录改名、子项目登记 | [项目记忆](docs/memory.md)、[身份与标记](src/host/memory/identity.ts)、[作用域](src/host/memory/service.ts)、[登记确认](src/host/memory/registration.ts) |
| 记忆工具、提醒、历史与研究 | `src/host/memory/` 下的 `tools.ts`、`memory-overview.ts`、`memory-reminder.ts`、`work-history.ts`、`memory-research.ts` |
| 数据库、备份、导入与目录关联 | [存储](src/host/memory/store.ts)、[传输](src/host/memory/transfer.ts)、[管理接口](src/host/memory/management.ts)、[管理页](src/client/memory/MemoryManager.tsx)、[备份面板](src/client/memory/MemoryTransferPanel.tsx) |
| 配置项找不到、保存后不生效 | [配置页](src/client/seed/SeedModelFilterSettings.tsx)、[共享控件](src/client/settings-components.tsx)、[模型选择器](src/client/ModelRoutePicker.tsx) |
| 提示词优化与草稿回填 | [请求](src/host/prompt-optimizer.ts)、[选文](src/host/quoted-message.ts)、`src/client/prompt-optimizer/` |
| 精简思考、顾问、自动压缩 | `src/host/seed/`、`src/host/advisor/`、[原生压缩开关](src/host/auto-compaction.ts) |
| 铃铛、窗口通知与插件更新 | `src/client/notifications/` 的 `center.ts`、`session-notifications.ts`、`NotificationBell.tsx`、`question-replies.ts`，以及 `src/client/plugin-updates/` |
| 归档列表、恢复与删除 | [侧栏入口](src/client/archived-sessions/ArchivedSessionsHeaderAction.tsx)、[批量操作](src/client/archived-sessions/model.ts) |
| Git Bash 可见性、后台任务与终止 | `src/host/git-bash-*.ts`、[独立启动器](src/host/git-bash-launcher.js)、[Windows 验收记录](docs/git-bash-shell-takeover-todo.md) |

## 项目记忆：先确定归属，再打开数据库

1. **目录不是身份。** 从会话工作目录找到最近的项目根。`.dsh/memory-id` 只存 UUID；用本机登记信息和真实目录身份核验，库名由 UUID 派生。普通子目录沿用最近项目。根无法确认、标记异常或指定目标非法时，不能退回父库、当前库或全局库。旧路径哈希库不自动迁移或删除。
2. **可见不等于默认合并。** 默认记忆窗口只有当前项目和直接子项目（相对当前根恰好一个路径段）；父项目不能读写孙项目，也不能反向或横向访问。`memory_search` 和 `memory_vector_search` 默认覆盖这个窗口，`scope: current` 只查当前项目；`scope: subtree` 只是兼容名，不能越级。结果标来源，合并后统一限量。读取或修订命中项时带回原 `project`，副本可能有相同的记录 ID。
3. **登记和写记忆是两件事。** 只读发现不写标记。普通知识直接保存；主会话显式调用 `memory_register_projects` 时，由 AI 用 `askUser` 决定是否在铃铛中让用户勾选确认，不再有全局策略档位。确认后复核会话、项目根与候选目录。取消、关闭、过期或目录被换掉都不能先写标记。
4. **不要把索引或展示结果当备份。** `memories` 和版本快照是原始数据；全文、向量索引随事务维护。备份保留修订和软删除状态，工作历史可选，不受列表条数限制。宿主负责加解密，预览不落库；确认后只导入选中项，冲突不覆盖。导入失败不能留下错误关联。重新关联沿用原身份，复制则必须生成新身份。
5. **记忆检索只走 Deep Research。** `memory_search` 始终按项目请求记忆模型，未配置 `memoryModelRoute` 时使用当前会话模型；`memory_vector_search` 使用本地字面向量。模型只看问题和单个项目的候选，不携带转录或工具。只能标记冲突，不能改正文。模型不可用返回 `unavailable`，不回退本地全文。
6. **首轮只有一条概览。** `agent/pre-step` 等待下游后追加。`memoryResearchOnStart` 默认开启，用首条直接用户文本检索当前项目，使用配置的记忆模型或当前会话模型；只取主会话第一轮第一步，排除附件和内部提醒。未命中或模型失败时保留计数，不要让提醒单独触发模型。
7. **按预设开放。** 记忆工具、系统指引、首轮概览、启动检索、周期提醒和工作历史提示只对当前预设为 `standard` 或 `ptc` 的会话生效；工具源按会话作用域暴露，执行守卫复用同一判定，其他预设和顾问既不显示也不能调用记忆工具。管理页和后台维护不受当前会话模式限制。

## 会话开关与模型请求

- **精简思考**只改请求副本，不写历史或系统提示。固定示范的位置和文字会影响前缀缓存。缺少启用判断时按关闭处理。模型 ID 含 `GPT` 时跳过，其他模型按 ID 保存停用集合；目录取自 `ctx.llm`，不读第三方代理的私有文件，也不影响其他功能的选模。
- **精简思考和顾问**的会话选择优先于插件默认值，默认均关闭，不继承祖先会话。显式选择即使与默认相同也要保存。两行挂在 `conversation.input.model.options`，过滤掉的精简思考行隐藏，顾问读状态时保留占位。模型和思考强度在配置页选，不另建顾问面板。
- **顾问**使用 `consult_advisor` 和原生子会话，同一父会话树只保留一个 `advisor`。`dsh-tools-advisor` 只在创建或恢复时临时注册，不写进预设清单。智能体预设插件必须保留这项豁免。启动后由原生结算消息唤醒主代理，不能重复发起咨询。
- 顾问的提示词和工具说明用英文。主会话内容以注明说话人的引用传入，不伪造原生消息，不含系统提示或内部思考。状态只保存有限摘要，不落完整转录或 `evidence`。`advisorModelRoute` 是共享配置，旧字段只供读取兼容。
- 顾问只直接调用 `run_code`，不能把这个保留入口写进 `tools.restrict`。保留程序内允许列表、装配后过滤和调用守卫，防止全局工具泄漏。禁止 `write`、`edit`；`apply_patch` 只用于顾问文档。终端权限取决于顾问自己的会话，提示词约束不等于只读沙箱。
- **提示词优化**的 `SYSTEM` 保持英文。区分咨询和执行，引用不是授权。只替换草稿正文，保留引用和撤销能力，失败或取消不能丢原稿，绝不自动发送。
- **自动压缩**只在运行时覆盖原生 `auto`，包括顾问。保留 `/compact`，不修改预设；停用时恢复原设置。

## 界面与有副作用的操作

- `plugins.bundle.config` 以 `PACKAGE_ID` 注册，只处理页面视图。使用原生 UI 控件和主题变量；布局包在父元素，不给不接受 `style` 的开关或图标硬传样式。已有局部动画与弹窗样式保持局部，不引入全局主题。隐藏详情文档的规则只作用于 `[data-plugin-detail] [data-detail-document]`，覆盖所有插件，不影响聊天正文。
- 铃铛挂在 `sidebar.footer.action`。通知按 ID 去重，最多 50 条，同一批只投递一次。普通已读不等于删除，待更新事项即使已读也保留蓝点。新摘要依次展示，悬停或聚焦时暂停；不要因恢复旧记录再次摇铃。窗口通知与铃铛独立，问题、审批和回复预览不落盘。
- 普通提问只提示其他会话；**子项目登记也要提示当前会话**。两者都只用常驻气泡，不进历史列表。登记只允许选项，关闭要取消，成功回复后不能再调用取消。修改动效同步 [离线演示](demo/notification-bell.html)，兼顾减少动态效果。
- 插件更新只通过 DSH 插件管理器查已安装的注册表插件。用户确认后复核版本和兼容性，不能代批构建脚本。桌面升级走 DSH 原生更新界面。归档仅删除选中项，清空须先全选，名单有变必须重新确认；逐项复核归档状态和权限，通过原生工作区操作，确认删除后才清理本插件的会话状态。
- Git Bash 仅在 Windows 检出 Git for Windows 时按代理切换，不替换 `ctx.shell`。调用前复核主代理或专用顾问身份及其 `danger-full-access`。仅主代理有原生任务控制器时开放后台执行；超时转后台要续读，不得重跑。Windows Job 只约束独立启动器，不把宿主放进去。
- 修改状态的 HTTP 请求要校验同源。凭据、备份口令和未脱敏的上游错误不得进入日志或模型上下文。界面文案按功能命名空间同步中英文。

## 验证与发布

- 代码沿用严格 TypeScript、ESM、两空格、无分号，文件用 UTF-8 无 BOM。查平台接口用目标版本源码与实际类型，不加 DSH 版本白名单或旧版兼容补丁。
- 先跑受影响的 Vitest 用例。记忆测试隔离 `DSH_HOME`，使用临时项目和模拟模型；至少覆盖先子后父、目录改名与复制、拒绝登记、跨项目隔离、备份冲突和失败回滚。不要读写真实记忆库。
- 共享接口或宿主改动运行 `npm run typecheck`、`npm test`、`npm run build`。Git Bash 进程改动再按验收记录跑 Windows 用例。客户端改动构建后确认 profile 确实指向本地包，刷新或重载并实测；离线预览不能替代实机。
- 不提交 `lib/`、依赖目录或临时包。发版按 [发布流程](docs/release.md) 核对版本、锁文件、更新记录、打包清单和标签。工作流只建 GitHub Release，npm 需另行明确授权。
