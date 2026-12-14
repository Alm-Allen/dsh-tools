# 工具箱

为 DeepSeek Harness 提供两项独立能力，入口都在 Composer 的模型菜单里：

- **思考种子**：在带工具的对话请求前插入固定的精简思考示范，按 Session 开关，不写会话记录。
- **顾问**：注册 `consult_advisor` 工具，把当前对话投影后发给另一个模型评审；点模型菜单里的「顾问」可开关、选模型和推理等级。

安装：在 DSH 的 Plugins 页面选择 Add plugin，指向本目录。

## 配置

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `reasoningSeed` | `true` | 新 Session 是否插入思考示范；模型菜单可按 Session 覆盖 |
| `advisorFeatureEnabled` | `true` | 是否注册顾问工具 |
| `advisorEnabled` | `false` | 新 Session 是否默认开启顾问 |
| `advisorProvider` / `advisorModel` | 空 | 新 Session 的默认顾问线路与模型 |
| `advisorReasoningEffort` | `auto` | 顾问推理等级 |
| `advisorMaxTokens` | `4096` | 顾问单次回复上限 |
| `advisorTimeoutMs` | `540000` | 顾问单次咨询总超时 |
| `advisorContextTokenBudget` | `100000` | 投影给顾问的对话预算 |
| `advisorSessionTokenBudget` | `1000000` | 单对话累计顾问 token 上限，`0` 不限 |

顾问会把当前对话、截断后的工具结果和受支持的图片发送给所选模型，并产生独立用量。
