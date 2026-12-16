# 工具箱

为 DeepSeek Harness 提供两项主要能力，另带一个插件页显示偏好。会话级开关在 Composer 的模型菜单里，精简思考的模型过滤在插件管理页：

- **思考种子**：在带工具的对话请求前插入固定的精简思考示范，按 Session 开关，并可在插件管理页按模型 id 过滤，不写会话记录。默认关闭，可在插件管理页设为新 Session 默认开启。
- **顾问**：注册 `consult_advisor` 工具，把当前对话投影后交给独立的「顾问」子代理评审；点模型菜单里的「顾问」可开关、选模型和推理等级。每个 Session 可单独开关，默认关闭；插件管理页可设为新 Session 默认开启。顾问有独立子会话和固定专用预设，可用文件、搜索、网络与终端工具核实事实，也可用 `apply_patch` 为主代理写方案或审阅文档。
- **插件页文档**：默认隐藏插件管理页所有插件的 README / 详细介绍；开关在工具箱配置页，关掉即可重新查看。

安装：在 DSH 的 Plugins 页面选择 Add plugin，指向本目录。

## 配置

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `reasoningSeed` | `false` | 新 Session 是否默认插入思考示范；模型菜单可按 Session 覆盖 |
| `hidePluginReadme` | `true` | 在插件管理页隐藏所有插件的 README / 详细介绍 |
| `advisorFeatureEnabled` | `true` | 是否注册顾问工具 |
| `advisorDefaultEnabled` | `false` | 新 Session 是否默认开启顾问；模型菜单可按 Session 覆盖 |
| `advisorProvider` / `advisorModel` | 空 | 新 Session 的默认顾问线路与模型 |
| `advisorReasoningEffort` | `auto` | 顾问推理等级 |
| `advisorMaxTokens` | `4096` | 顾问单次回复上限 |
| `advisorTimeoutMs` | `540000` | 顾问单次咨询总超时 |
| `advisorContextTokenBudget` | `100000` | 投影给顾问的对话预算 |
| `advisorSessionTokenBudget` | `1000000` | 单对话累计顾问 token 上限，`0` 不限 |

在 **设置 → 插件 → 工具箱 → 配置** 里可以打开「默认开启精简思考」和「默认开启顾问」两个开关（都默认关闭），也可以按供应商查看当前模型目录，并勾选精简思考对哪些模型生效。列表来自当前模型选择器，包含已启用线路的模型；默认全部生效。
在某个 Session 的模型菜单里拨动过精简思考开关后，该 Session 以自己保存的选择为准；之后再改变插件页的默认开关不会改写它。Session 开关不继承到子会话（例如子智能体）。

顾问会把当前对话、截断后的工具结果和受支持的图片发送给所选模型，并产生独立用量。

顾问是独立的 DSH 子代理（固定名称 `advisor`，显示名「顾问」），使用不在 Agent 预设选择器中显示、也不能由用户选用的专用预设 `dsh-tools-advisor`。每个父会话树最多有一个顾问子代理，后续咨询会继续同一个子会话，且只追加此前尚未注入的对话文字、工具调用与结果和受支持的图片；已注入的消息不会重复发送，续聊产生的顾问结算通知也不会重复进入主会话。它可用的工具固定为 `read`、`read_image`、`glob`、`grep`、`web_search`、`web_fetch`、`apply_patch` 和当前平台终端（`bash`/`pwsh`），其他全局注册工具不会暴露给顾问；提示词要求它不得修改实现代码、配置或测试。顾问的引用材料只包含主代理可见的对话文字、工具调用与结果和受支持的图片，不包含主代理的 system 提示词或 reasoning 内容。顾问对话在 DSH 原生子智能体界面中查看。

## 发布

推送与 `package.json` 版本一致的 tag（例如 `v0.1.5`）会触发 `.github/workflows/release.yml`：先运行 typecheck、测试、构建和打包预检，再创建 GitHub Release。当前流程不发布 npm；已有 tag 可以在 Actions 中手动运行 Release 工作流并填写 tag，例如 `v0.1.4`。

版本变化见 [CHANGELOG.md](./CHANGELOG.md)。
