# 项目记忆与 Deep Research

AI 会直接保存值得复用的项目知识，无需用户确认。当前实现、业务决定、长期偏好与工作历史分开理解；缺乏依据的结论只记为待核实的疑点。修改保留旧版本，已被取代的结论和工作历史默认不参与当前知识检索。

## 一次纠错如何发生

1. 交接时用户说「我记得撤单都会回补库存」。AI 不把转述当成业务规则，先查项目记忆，再核对实现。如果发现值得后续验证的缺口，只记录已知范围和未解的问题。
2. 后续调查查明普通订单同步回补，预售订单由外部系统处理。主会话更新原记录及适用条件，写明证据；不把实现自动当成产品决定。
3. 如果存在同一渠道的互斥规则，`memory_research` 可同时标记两条并返回来源。主会话有证据时分别修正或将失效项标为 `superseded`，证据不足则保留疑点。无需让用户审核记忆，只有业务本身需要决定时才提问。
4. 普通检索不再返回被取代的规则，也不把工作历史当作当前规则。用 `memory_read` 可按版本追溯原说法。

## 运行时提醒

主会话在 `agent/created` 时仅收到项目的标签计数、无标签数量和非零的待核实数量。排除已取代记录，工作历史按 `work-history` 标签统计。同一记忆可有多个标签。缺少可靠根目录时跳过。

每 50 个模型步，`agent/pre-step` 单独提醒主会话回顾自己的理解发生了什么变化，有新证据时才核实、纠错。提醒不读写记忆，也不自动调用模型。主会话指引、概览和提醒不注入子代理或顾问。

## 项目隔离与文件

### 项目根与 projectKey

1. 项目根优先取 `ctx.get("workingDirectory").get(session)` 的返回值；没有该服务或值无效时读 `session.header.cwd`。两者都没有就进入无项目记忆模式，相关调用抛 `MemoryProjectRootError`，不拿 `process.cwd()` 兜底。
2. 路径必须是存在的绝对目录。`realpath` 解析符号链接后，经 `path.normalize`、去尾分隔符、Windows 小写、Unicode NFC 规范化，再对 UTF-8 字节做 SHA-256，得到 64 位小写十六进制的 `projectKey`。
3. 同一个规范路径始终映射到同一个项目库；目录改名或移动会得到新的 `projectKey`，旧库留在原 key 下，不会自动迁移。指向同一 `realpath` 的符号链接视为同一项目。

### 文件位置

`dshHomeDir()` 每次读 `$DSH_HOME`，空值时回退 `~/.dsh`。

| 文件 | 内容 |
| --- | --- |
| `$DSH_HOME/storages/dsh-tools-memory/<projectKey>.sqlite` | 一个项目的全部记忆数据（主体库） |
| `$DSH_HOME/storages/dsh-tools-memory/projects/<projectKey>.json` | `{ rootPath }`，管理页显示用的根路径元数据，写失败不影响记忆读写 |

目录权限 0700，数据库文件 0600（Windows 按 ACL）。每个连接设置 `PRAGMA foreign_keys = ON`、`busy_timeout = 5000`、`journal_mode = WAL`；所有写操作用 `BEGIN IMMEDIATE` 事务。`PRAGMA user_version` 是 schema 迁移版本，`migrate()` 可重复调用。

## 数据库结构

当前 `MEMORY_SCHEMA_VERSION = 5`。每个项目库包含：

| 对象 | 类型 | 作用 |
| --- | --- | --- |
| `memories` | 普通表 | **权威记录表**，保存记忆原文与元数据 |
| `memory_revisions` | 普通表 | 普通知识更新前的版本快照，按记忆 ID 和版本号追溯 |
| `memory_fts` | FTS5 虚表 | 全文检索的派生索引 |
| `memory_vec` | sqlite-vec `vec0` 虚表 | 向量检索的派生索引 |
| `memory_vector_config` | 普通表，单行 | 当前向量索引的 model、dimension、version、generated_at |

`memories` 的字段：`id`（稳定 UUID 主键）、`project_key`、`kind`（`fact` / `decision` / `preference` / `reference` / `note`）、`title`、`summary`、`content`、`tags`（JSON 字符串数组）、`source_session_id`、`created_at`、`updated_at`、`deleted_at`、`status`、`reason`、`revision`。`deleted_at` 非空表示软删除；列表、计数和检索都只读未删除记录。表上有 `(project_key, deleted_at, updated_at DESC)` 索引。

工作历史是带 `work-history` 标签的普通记忆记录：`id` 为新生成的 UUID，`kind` 为 `note`，`title` 取正文首行（最多 80 字），`summary` 取正文前 160 字，`content` 为完整正文，`tags` 含 `work-history`，`source_session_id` 为原会话。它同样参与全文检索、向量检索、计数和项目记忆管理页。

`memory_fts` 的列是 `memory_id UNINDEXED, title, summary, content, tags`。`memory_vec` 的声明是 `vec0(memory_id TEXT PRIMARY KEY, embedding float[256] distance_metric=cosine, project_key TEXT, model TEXT, version INTEGER, kind TEXT)`。`memory_vector_config` 的 `id=1` 行记录当前向量索引的 model、dimension、version、generated_at；`searchVector()` 会先核对它与当前 store 的 embedding 配置，不一致时返回空结果，避免混查旧向量，需要 `reindexEmbeddings()` 后恢复。

`memories` 不是历史遗留：它是唯一权威数据源，管理页、全文回查、向量回查和重建都以它为准。`memory_fts` 和 `memory_vec` 都只由 `memories` 派生，可以由 `memories` 重建。v1 的旧 `memory_embeddings` BLOB 向量表在 v2 迁移中删除，当前读写路径已不再使用它。

## 写入与索引维护

| 操作 | 同一 `BEGIN IMMEDIATE` 事务内的行为 |
| --- | --- |
| `write()` | 插入 `memories` → 刷新 `memory_fts` → 生成 embedding → 写 `memory_vec` |
| `update()` | 校验版本，保存原知识快照并递增版本。仅修改状态、依据时不重建索引；正文更新时清理旧摘要、同步自动标题并刷新索引 |
| `delete()` | `memories.deleted_at` 置时间 → 删 `memory_fts` 行 → 删 `memory_vec` 行（软删除） |
| `clear()` | 删除本项目的主表、修订快照和两张索引表中的记录 |
| `reindexEmbeddings()` | 在事务内读取全部未删除记录 → 删并重建 `memory_vec` 与 `memory_vector_config` → 重新计算所有向量 |

embedding 的输入文本统一为 `title + "\n" + summary + "\n" + content + "\n" + tags.join(" ")`。向量写入先删后插；零范数（例如纯标点）没有余弦相似度，会跳过向量插入但保留原文和全文索引。embedding 抛错、维度不符、值非有限或 SQLite 写入失败都会让整个事务回滚，原文、全文索引和向量保持一致。

`reindexEmbeddings()` 不套用 `list()` 的 500 条展示上限，会重新处理全部有效记录；返回值是实际写入的向量数（零向量不计）。模型或维度的配置变化不会自动重查旧向量：在此之前 `searchVector()` 返回空，调用重建后才用新模型和维度。

### 从旧库升级到 v5

首次打开旧库时，`migrate()` 在同一事务内完成适用的升级步骤，最后将 `user_version` 设为 5。失败时整批回滚。旧版插件不能打开升级后的数据库；如需保留回退能力，请在升级前关闭 DSH 并备份项目记忆目录。

- v1 库删除旧的 `memory_embeddings` 表，保留 `memories` 原文和 `memory_fts`。
- 早于 v4 的库删除废弃的独立 `work_histories` 表，不迁移该表内容，并根据未删除的记忆重建向量。
- v4 库保留现有全文和向量索引，以及 `memories` 中的知识和工作历史。原有记录初始状态为 `active`，版本为 1，依据为空；旧版本快照从升级后的首次修订开始保留。
- 原先未确认的提案不自动导入，也不删除旧提案文件。

## 检索

### 语义整理 `memory_research`

在 **设置 → 插件 → 工具箱 → 配置 → 项目记忆 → Deep Research** 中，可单独选择供应商、模型和思考强度。默认跟随当前会话，点「重置」可恢复。指定的模型供所有会话使用，不影响工作历史压缩。

`memory_research`（Deep Research）只把检索问题和当前项目的候选记忆发给所选模型，产生额外用量。它不读取代码、不搜索网页、不携带主会话转录，也不执行工具。归纳附带来源；疑似冲突只标记、不改原文，由主会话核实。指定的模型或思考强度不可用、请求失败或回复无效时，只返回本地候选，不会改用其他供应商。

插件配置 `memoryResearchModelRoute` 由所有会话共用，每次调用时读取。默认值 `{ provider: '', model: '' }` 跟随会话的供应商、模型与思考强度。指定线路必须同时提供 `provider` 和 `model`，并在 DSH 模型目录中可用；省略 `reasoningEffort` 时使用该模型的默认强度，不继承主会话的档位。管理页的全文和向量检索始终在本地运行。

- 由主会话按问题调用，不在每次写入后运行。输入是最长 1000 字符的问题以及带临时编号的候选文本、类型、标签、状态、依据和更新时间；不发送项目路径、会话 ID 或旧版本快照作为额外字段。记忆正文自身可能含路径等信息，仍须遵循所用模型服务的隐私要求。
- 小库直接读候选，不先按关键词淘汰同义表达。大库结合全文、字面向量、待复核项和近期记录。最多 80 条知识，可选最多 12 条工作历史；记录序列化预算约 20000 字符，正文每条最多 900 字符。`partial` 表示存在省略或截断，不保证全库召回。
- 仅接受带本次有效编号的结构化输出，最多 6 组归纳和 3 对冲突。不能用同一条、不同类型、被截断的记录或工作历史标记冲突。研究期间项目切换或取消时不交付旧结果；快照版本变化时整批放弃，避免只标记一方。每个来源含当前 ID、版本和短摘录，可按 ID 读取完整内容。
- 模型结果只是线索，不是事实凭证。没有候选时返回 `mode: empty`，不调用模型。60 秒超时、无可用模型、输出异常或记录版本变化时返回 `mode: local` 本地候选，不写冲突标记。正常返回 `mode: research`。

### 本地候选

两种检索读同一批 `memories` 记录，不是两套存储：全文用 `memory_search`，向量用 `memory_vector_search`。两者都可以按 `kind`、`tag` 过滤，过滤在取 Top-K 之前生效。当前没有 RRF 或把两种分数融合的混合排序接口。

### 全文搜索 `memory_search`

- 查询按 Unicode 字母、数字、下划线分词（`[\p{L}\p{N}_]+`），每个词加引号并追加 `*` 后以 `OR` 传给 FTS5 MATCH，按 `bm25(memory_fts)` 的排名升序返回。
- AI 工具默认返回 12 条，最大 100 条。`kind` 与 `tag` 作为额外 SQL 条件过滤；`tag` 用 `json_each(memories.tags)` 精确匹配一个标签。
- FTS5 的 unicode61 把连续中文当一个 token：前缀匹配能覆盖它的前缀，不能覆盖中间子串。命中不足 `limit` 时，还会从按更新时间倒序的前 500 条记录中做字面包含（不区分大小写的全部查询词）以补中文字符串和部分标签，补入的 `score` 为 0。这个回退只扫前 500 条候选。

### 向量搜索 `memory_vector_search`

- `embedding` 是默认 256 维的 `dsh-tools-hash-embedding-v1`（version 1）确定性本地哈希向量。**它不是语义模型**，相似度只反映字面特征，不代表语义理解。
- 查询向量由同一 `embedding` 生成，在 SQLite 内用 `memory_vec` 的 `vec0` 查询：`embedding MATCH ? AND k = ?`，并限定 `project_key`、`model`、`version`，有 `kind` 时把 `kind = ?` 放进 KNN 内部过滤。
- 返回按 cosine 距离升序：`distance_metric=cosine`，`score = 1 - distance`，取值范围裁到 `[-1, 1]`。AI 工具默认返回 12 条、最大 100 条。**不设最低分阈值**，同分时按更新时间倒序、id 升序；低分或负分结果也会返回，调用方应看分数。
- 按知识范围、状态或 `tag` 过滤时不能仅用 vec0 的元数据列，改用 `vec_distance_cosine(v.embedding, ?)` + `json_each(m.tags)` 全表扫描并 `ORDER BY distance LIMIT ?`，结果仍精确且过滤先于 Top-K。没有 1000 条候选窗口或 `candidateLimit` 参数。
- 查询向量是零向量时返回空列表；当前向量配置与 store 的 embedding model/dimension 不一致时也返回空（等待 `reindexEmbeddings()`）。

服务层还提供 `getOverview()`、`clear()`、`exportData()`、`reindexEmbeddings()` 和 `migrate()`。`getOverview()` 排除已删除、已取代记录并统计各标签条数、无标签条数和待核实数量。`exportData()` 只含当前项目未删除记录（`list({ limit: 500 })`）；不含凭据，也不含索引表。

## 记忆工具

所有 AI 工具都用调用会话的工作目录定位项目库，不接收跨项目参数。日常列表、全文和向量工具默认返回 12 条，最多 100 条。`work-history` 是保留标签，只能通过专门的工作历史工具新增，不能用普通纠错工具改写或删除。

| 工具 | 用途 | 参数 |
|---|---|---|
| `memory_research` | 按语义整理、引用来源，必要时标记冲突 | `query`，可选 `includeHistory` |
| `memory_write` | 直接保存一句有适用范围的知识；同类型、同标题和正文复用原记录，不重新激活旧规则 | `sentence`、`reason`；可选 `kind`、`tags`、`status`（有效或待核实） |
| `memory_read` | 读取当前完整记录或旧版本 | `id`，可选旧 `revision` |
| `memory_list` | 按更新时间列出记录，可显式查已取代项 | 可选 `status`、`kind`、`tag`、`limit` |
| `memory_update` | 更新原句、适用条件或复核状态，保留原版本 | `id`、`revision`、`reason`；可选 `sentence`、`kind`、`tags`、`status` |
| `memory_delete` | 软删除重复项或明确需要移除的知识 | `id`、`revision` |
| `memory_search` / `memory_vector_search` | 本地全文或字面相似检索 | `query`，可选 `kind`、`tag`、`limit` |
| `work_history_write` | 记录实际改动 | `content` |

状态独立于知识类型与标签。`active` 是当前知识；`needs_review` 是待核实的缺口；`conflicted` 提示有互斥说法，先核实再使用；`superseded` 表示已被取代，默认检索不返回。`reason` 写依据或复核原因。若修订号不匹配，重新读取再判断，不盲目重试。

## 工作历史

工作历史是 `memories` 表中的普通记录，只通过 `tags` 中的 `work-history` 标签区分，同样参与全文检索、向量检索、计数和项目记忆管理页。

- `work_history_write` 是唯一的工作历史写入工具，参数 `content` 必填，工具描述只介绍工具用途。只在确有项目内容改动时记录：实际新增或修改了项目内容（如代码、配置、文档）时，才调用一次；只是审查、阅读、讨论、运行检查或提交已有改动等没有改变项目内容的轮次不要记录。它直接以 `work-history` 标签写入 `memories` 表，不创建提案、不弹确认气泡。
- 写作要求：工作历史只写本轮实际修改的项目内容，固定格式为分点记录：每一点单独一行，以“- ”开头，每一点都是一条陈述句，可以稍长；重点写清本轮修改的内容：涉及哪些文件或功能、具体改了什么、为什么改、修改结果如何；其他工作简要带过，并写清还有什么未完成或下次要注意；不要总在结尾追加每次都会重复的验证结果、测试数量、文档或变更记录更新等例行内容，它们没有记录价值；可以多写几点，但语气冷淡、平实，不要口语化、流水账、原始日志或逐命令记录。
- 每 30 个模型步，`agent/pre-step` 会单独注入一条「Did you actually add or modify project content this turn? If so and you have not recorded it yet, use work_history_write to save a work-history entry; otherwise ignore this reminder.」的提醒；仅主会话生效，子代理和顾问不触发。不再通过 `agent/turn-stopping` 在每轮结束时提醒。
- 写入时生成新的记录 `id`，`kind` 写 `note`，`title` 取正文首行（最多 80 字），`summary` 取正文前 160 字，`content` 写完整正文，`tags` 写 `[work-history]`，`source_session_id` 写原会话。

### 工作历史自动压缩

某项目的 `work-history` 记录达到 60 条后，每次成功保存一条工作历史都会在后台静默检查压缩条件：取该会话主代理当前选择的同款模型（同 provider、model 和 reasoningEffort），发起一次独立 `ctx.llm.stream` 调用。请求带专用压缩系统提示词和现有工作历史正文的 JSON 数组，`tools: []`，不传主代理对话上下文、系统提示词或 sessionId。

模型只返回 2 到 5 条工作历史组成的 JSON 字符串数组。解析合法后，在一个 SQLite 事务中把当前项目的旧工作历史软删除并写入新的 2 到 5 条 `work-history` 记录。记录不足 60 条、取不到主代理模型、回复不合法或等待期间记录发生变化时保持原记录不变；压缩失败只写日志，不影响工作历史写入响应。同一项目同时只运行一个压缩任务。

## 管理页面与 HTTP 接口

**设置 → 插件 → 工具箱 → 配置 → 项目记忆** 页面通过 `/api/dsh-tools/memory/management` 访问管理数据。页面列出 `$DSH_HOME/storages/dsh-tools-memory/` 下的项目库（根路径元数据在第一次写入时记录），也包含带 `work-history` 标签的工作历史记录；支持按项目、类型筛选，全文或向量检索，展开正文，编辑 kind/title/summary/content/tags，删除单条，清空项目记忆和重建向量索引。搜索框为空时按更新时间列出；输入 query 后用全文或向量模式。

- `GET /api/dsh-tools/memory/management`：返回 `{ ok: true, value: { projects: [{ projectKey, rootPath, count, updatedAt }] } }`。
- `GET /api/dsh-tools/memory/management?project=<projectKey>&mode=list|fulltext|vector&query=<q>&kind=<kind>&tag=<tag>&limit=<n>`：默认 `mode=list`、`limit=100`（1–500）；fulltext 与 vector 的 `query` 必填。返回 `{ projectKey, rootPath, mode, records, total }`，`total` 是该项目未删除总数（不是本页或过滤后的数量）。
- `POST /api/dsh-tools/memory/management`（同源）：body 含 `projectKey` 和 `action`。`action` 可为 `update`（`id`、`revision` + 可选 kind/title/summary/content/tags，返回 `record`）、`delete`（`id`、`revision`，返回 `deleted`）、`clear`（返回 `cleared`）、`reindex`（返回 `reindexed`）。错误统一是 `{ ok: false, error }`。

管理页可查看全部未删除记录及其依据、状态、版本，包括工作历史与已取代项。管理页的「全文」和「向量」只是同一批 `memories` 记录的两种检索方式，不是两套存储。写入或修改检索文本时，同一个 SQLite 事务会同时更新 `memory_fts` 和 `memory_vec`；不输入检索词时按更新时间列出记录。项目下拉框选择的是项目根哈希对应的独立 SQLite 库，括号后的数字是该项目未删除的记忆条数。

## 边界与常见问题

- **`memories` 是普通 SQLite 表，也是权威源。** 它保存可以直接展示、编辑和重放原文的完整记录；`memory_fts` 和 `memory_vec` 只是从它派生的索引。删除 `memories` 会让记录、管理和重建全部失效，不能把索引表当主表。`memory_embeddings` 是 v1 的旧 BLOB 表，已在迁移中删除。
- **向量检索不是语义检索。** 当前 256 维本地 hash embedding 是确定性的字面特征向量，同义改写通常不会因此命中；“相似”只按 cosine 距离衡量。更换真正语义的 embedding 模型和（可选的）重排序/混合检索是后续独立工作，本轮没有实现 RRF。
- **`memory_search` 的中文子串回退有上限。** 先走 FTS5 前缀匹配；候选不足时才扫描最新 500 条做字面包含。更早的条目可能只在 FTS 命中路径出现。
- **sqlite-vec 是必需运行时依赖。** 依赖固定 `sqlite-vec@0.1.9`，通过 `node:sqlite` 的 `allowExtension` 加载并立即 `enableLoadExtension(false)`。加载失败抛 `MemoryVectorExtensionError`（`listProjects()` 不会把它吞成空项目列表）；`sqlite-vec@0.1.9` 的 npm 可选包覆盖 win32-x64、darwin x64/arm64、linux x64/arm64。
- **导出不全量。** `exportData()` 最多包含当前项目 500 条未删除记录；不是完整备份，也不含 FTS/向量索引。
