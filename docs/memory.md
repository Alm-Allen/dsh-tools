# 项目级 SQLite 记忆

项目记忆让 AI 在项目工作中保存简洁知识：普通记忆经用户确认后写入，工作历史直接写入。记忆按项目根隔离：每个项目根对应一个本地 SQLite 数据库，不依赖网络或外部服务。数据库里有一张权威记录表和两张派生索引表：FTS5 全文索引与 sqlite-vec 向量索引。工作历史也存在 `memories` 表，用 `work-history` 标签区分，同样参与检索和项目记忆管理页。

## 快速了解

- 写入入口是 `memory_write`：它只提交一条待确认提案，不直接写数据库。用户在铃铛气泡里「确认」、编辑后确认或「拒绝」，不会向会话回传确认结果。
- 读取和检索使用 `memory_list`、`memory_search`、`memory_vector_search`；修改和删除使用 `memory_update`、`memory_delete`。
- 工作历史使用独立的 `work_history_write` 工具：只在确有项目内容改动时记录，本轮实际新增或修改了项目内容（如代码、配置、文档）时，才调用；直接以 `work-history` 标签写入 `memories` 表，不弹确认气泡。
- 「设置 → 插件 → 工具箱 → 配置 → 项目记忆」提供管理页：按项目、类型筛选，全文或向量检索，编辑、删除、清空和重建向量索引。
- 普通记忆不会自动收集对话。只有 `memory_write` 提案经用户确认，或用户在管理页编辑时，才写入 SQLite。工作历史由 AI 只在确有项目内容改动时记录，需要时调用 `work_history_write` 直接以 `work-history` 标签写入 `memories`。

## 运行时记忆检查

主会话每经过 50 个模型步，会通过 `agent/pre-step` 单独注入一条 `dsh-tools:memory-reminder` 消息：「Look back at this conversation: is there anything worth leaving for your future self? Is any existing memory now out of date or in conflict with what you learned? Search first, then decide whether to write, update, or delete.」这条消息只包含这一句话，不进入 DSH 的 `runtime-context` 快照，不会夹带 DSH 原生上下文，也不附带对话转录；仅主会话生效，子代理和顾问不触发。提醒本身不读写记忆，也不改变已有提案。

每次主会话创建时，会通过 `agent/created` 调用 `agent.inject` 单独注入一条来源为 `dsh-tools-memory-overview` 的项目记忆概览：按标签分点列出各标签的记忆条数（同一条记忆有多个标签时分别计入各标签），有未打标签的记忆时另列「无标签」条数。没有记忆时注入「当前项目暂无记忆。」；取不到可靠项目根时跳过。这条概览仅主会话生效，子代理和顾问不触发。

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
| `$DSH_HOME/storages/dsh-tools-memory/proposals.json` | 待确认提案的持久化队列（所有项目共用） |

目录权限 0700，数据库文件 0600（Windows 按 ACL）。每个连接设置 `PRAGMA foreign_keys = ON`、`busy_timeout = 5000`、`journal_mode = WAL`；所有写操作用 `BEGIN IMMEDIATE` 事务。`PRAGMA user_version` 是 schema 迁移版本，`migrate()` 可重复调用。

## 数据库结构

当前 `MEMORY_SCHEMA_VERSION = 4`。每个项目库包含：

| 对象 | 类型 | 作用 |
| --- | --- | --- |
| `memories` | 普通表 | **权威记录表**，保存记忆原文与元数据 |
| `memory_fts` | FTS5 虚表 | 全文检索的派生索引 |
| `memory_vec` | sqlite-vec `vec0` 虚表 | 向量检索的派生索引 |
| `memory_vector_config` | 普通表，单行 | 当前向量索引的 model、dimension、version、generated_at |

`memories` 的字段：`id`（稳定 UUID 主键）、`project_key`、`kind`（`fact` / `decision` / `preference` / `reference` / `note`）、`title`、`summary`、`content`、`tags`（JSON 字符串数组）、`source_session_id`、`created_at`、`updated_at`、`deleted_at`。`deleted_at` 非空表示软删除；列表、计数和检索都只读未删除记录。表上有 `(project_key, deleted_at, updated_at DESC)` 索引。

工作历史是带 `work-history` 标签的普通记忆记录：`id` 为新生成的 UUID，`kind` 为 `note`，`title` 取正文首行（最多 80 字），`summary` 取正文前 160 字，`content` 为完整正文，`tags` 含 `work-history`，`source_session_id` 为原会话。它同样参与全文检索、向量检索、计数和项目记忆管理页。

`memory_fts` 的列是 `memory_id UNINDEXED, title, summary, content, tags`。`memory_vec` 的声明是 `vec0(memory_id TEXT PRIMARY KEY, embedding float[256] distance_metric=cosine, project_key TEXT, model TEXT, version INTEGER, kind TEXT)`。`memory_vector_config` 的 `id=1` 行记录当前向量索引的 model、dimension、version、generated_at；`searchVector()` 会先核对它与当前 store 的 embedding 配置，不一致时返回空结果，避免混查旧向量，需要 `reindexEmbeddings()` 后恢复。

`memories` 不是历史遗留：它是唯一权威数据源，管理页、全文回查、向量回查和重建都以它为准。`memory_fts` 和 `memory_vec` 都只由 `memories` 派生，可以由 `memories` 重建。v1 的旧 `memory_embeddings` BLOB 向量表在 v2 迁移中删除，当前读写路径已不再使用它。

## 写入与索引维护

| 操作 | 同一 `BEGIN IMMEDIATE` 事务内的行为 |
| --- | --- |
| `write()` | 插入 `memories` → 刷新 `memory_fts` → 生成 embedding → 写 `memory_vec` |
| `update()` | 更新 `memories` → 刷新 `memory_fts` → 删除原向量 → 写入新向量（`kind` 也随之更新） |
| `delete()` | `memories.deleted_at` 置时间 → 删 `memory_fts` 行 → 删 `memory_vec` 行（软删除） |
| `clear()` | 删除本项目的 `memory_vec`、`memory_fts` 和 `memories` 行 |
| `reindexEmbeddings()` | 在事务内读取全部未删除记录 → 删并重建 `memory_vec` 与 `memory_vector_config` → 重新计算所有向量 |

embedding 的输入文本统一为 `title + "\n" + summary + "\n" + content + "\n" + tags.join(" ")`。向量写入先删后插；零范数（例如纯标点）没有余弦相似度，会跳过向量插入但保留原文和全文索引。embedding 抛错、维度不符、值非有限或 SQLite 写入失败都会让整个事务回滚，原文、全文索引和向量保持一致。

`reindexEmbeddings()` 不套用 `list()` 的 500 条展示上限，会重新处理全部有效记录；返回值是实际写入的向量数（零向量不计）。模型或维度的配置变化不会自动重查旧向量：在此之前 `searchVector()` 返回空，调用重建后才用新模型和维度。

### v1 → v2 迁移

打开 `user_version = 1` 的库时，`migrate()` 在同一个 `BEGIN IMMEDIATE` 事务内：创建 `memory_vec` 和 `memory_vector_config`，`DROP TABLE memory_embeddings`，读取 `memories` 的未删除记录重新生成向量，并把 `user_version` 设为 2。`memories` 原文和 `memory_fts` 保留；迁移失败回滚，不会留下半套结构。

### v3 → v4 迁移

打开 `user_version = 3` 的旧库时，`migrate()` 在同一个 `BEGIN IMMEDIATE` 事务内删除已废弃的 `work_histories` 表并把 `user_version` 设为 4；旧表数据不迁移，`memories` 数据不动。从更早版本升级也不会再创建 `work_histories` 表。

## 检索

两种检索读同一批 `memories` 记录，不是两套存储：全文用 `memory_search`，向量用 `memory_vector_search`。两者都可以按 `kind`、`tag` 过滤，过滤在取 Top-K 之前生效。当前没有 RRF 或把两种分数融合的混合排序接口。

### 全文搜索 `memory_search`

- 查询按 Unicode 字母、数字、下划线分词（`[\p{L}\p{N}_]+`），每个词加引号并追加 `*` 后以 `OR` 传给 FTS5 MATCH，按 `bm25(memory_fts)` 的排名升序返回。
- 默认返回 20 条，最大 100 条。`kind` 与 `tag` 作为额外 SQL 条件过滤；`tag` 用 `json_each(memories.tags)` 精确匹配一个标签。
- FTS5 的 unicode61 把连续中文当一个 token：前缀匹配能覆盖它的前缀，不能覆盖中间子串。命中不足 `limit` 时，还会从按更新时间倒序的前 500 条记录中做字面包含（不区分大小写的全部查询词）以补中文字符串和部分标签，补入的 `score` 为 0。这个回退只扫前 500 条候选。

### 向量搜索 `memory_vector_search`

- `embedding` 是默认 256 维的 `dsh-tools-hash-embedding-v1`（version 1）确定性本地哈希向量。**它不是语义模型**，相似度只反映字面特征，不代表语义理解。
- 查询向量由同一 `embedding` 生成，在 SQLite 内用 `memory_vec` 的 `vec0` 查询：`embedding MATCH ? AND k = ?`，并限定 `project_key`、`model`、`version`，有 `kind` 时把 `kind = ?` 放进 KNN 内部过滤。
- 返回按 cosine 距离升序：`distance_metric=cosine`，`score = 1 - distance`，取值范围裁到 `[-1, 1]`。默认返回 10 条、最大 100 条。**不设最低分阈值**，同分时按更新时间倒序、id 升序；低分或负分结果也会返回，调用方应看分数。
- 带 `tag` 的过滤不能用 vec0 的元数据列，改用 `vec_distance_cosine(v.embedding, ?)` + `json_each(m.tags)` 全表扫描并 `ORDER BY distance LIMIT ?`，结果仍精确且过滤先于 Top-K。没有 1000 条候选窗口或 `candidateLimit` 参数。
- 查询向量是零向量时返回空列表；当前向量配置与 store 的 embedding model/dimension 不一致时也返回空（等待 `reindexEmbeddings()`）。

服务层还提供 `getOverview()`、`clear()`、`exportData()`、`reindexEmbeddings()` 和 `migrate()`。`getOverview()` 返回未删除记录总数、各标签条数（同一条记忆的多个标签分别累计）和无标签条数。`exportData()` 只含当前项目未删除记录（`list({ limit: 500 })`）；不含凭据，也不含索引表。

## 记忆工具

所有工具用调用 Agent 的 Session 工作目录解析项目库，没有可靠根时读写报错，不会落到全局库。工具输出里的 `score` 保留 6 位小数。`limit` 对工具输入裁到 1–100：`memory_list` 默认 100、`memory_search` 默认 20、`memory_vector_search` 默认 10。

| 工具 | 用途 | 主要参数（可选除注明外） |
| --- | --- | --- |
| `memory_write` | 提交一条待确认的记忆提案，不写数据库 | `sentence` 必填；`kind`、`tags` |
| `work_history_write` | 直接写入一条工作历史，不需要用户确认 | `content` 必填 |
| `memory_read` | 按 id 读一条 | `id` 必填；返回 `{ found, memory }` |
| `memory_list` | 按更新时间列表 | `kind`、`tag`、`limit` |
| `memory_update` | 修正一条已确认记忆 | `id` 必填；`kind`、`title`、`summary`、`content`、`tags` |
| `memory_delete` | 软删除一条记忆 | `id` 必填；返回 `{ deleted }` |
| `memory_search` | FTS5 全文检索 | `query` 必填；`kind`、`tag`、`limit` |
| `memory_vector_search` | sqlite-vec cosine 向量检索 | `query` 必填；`kind`、`tag`、`limit` |

`memory_write` 的工具描述引导把值得长期保留的项目知识留给以后没有这段对话记忆的自己：有以后还会用到的了解时主动提交，用“能不能少问一次、少踩一个坑”判断是否值得记；用户表达含糊或许愿时整理成具体、可检验的陈述，不照抄原话也不扩大要求；写入前先搜索，同主题已有记录时用 `memory_update` 补充或纠正，失效时用 `memory_delete`，冲突以最近一次明确的为准；还说明提案只待确认，不直接保存，提交后不要等待、追问或检查结果。其 `sentence` 写作规范要求一句话自包含、写清适用对象和条件，通常用陈述句，必要时用祈使句；把用户口语或许愿整理成具体、可检验的陈述，不照抄原话也不扩大要求。它成功时返回 `{ status: "awaiting_user_confirmation", proposalId, message: "已提交记忆提案。提交不等于已保存：用户可能确认、编辑或拒绝。你无需等待、追问或确认结果，也不要默认记忆已保存；继续工作即可。" }`，不会等待用户。

## 工作历史

工作历史是 `memories` 表中的普通记录，只通过 `tags` 中的 `work-history` 标签区分，同样参与全文检索、向量检索、计数和项目记忆管理页。

- `work_history_write` 是唯一的工作历史写入工具，参数 `content` 必填，工具描述只介绍工具用途。只在确有项目内容改动时记录：实际新增或修改了项目内容（如代码、配置、文档）时，才调用一次；只是审查、阅读、讨论、运行检查或提交已有改动等没有改变项目内容的轮次不要记录。它直接以 `work-history` 标签写入 `memories` 表，不创建提案、不弹确认气泡。
- 写作要求：工作历史只写本轮实际修改的项目内容，固定格式为分点记录：每一点单独一行，以“- ”开头，每一点都是一条陈述句，可以稍长；重点写清本轮修改的内容：涉及哪些文件或功能、具体改了什么、为什么改、修改结果如何；其他工作简要带过，并写清还有什么未完成或下次要注意；不要总在结尾追加每次都会重复的验证结果、测试数量、文档或变更记录更新等例行内容，它们没有记录价值；可以多写几点，但语气冷淡、平实，不要口语化、流水账、原始日志或逐命令记录。
- 每 30 个模型步，`agent/pre-step` 会单独注入一条「Did you actually add or modify project content this turn? If so and you have not recorded it yet, use work_history_write to save a work-history entry; otherwise ignore this reminder.」的提醒；仅主会话生效，子代理和顾问不触发。不再通过 `agent/turn-stopping` 在每轮结束时提醒。
- 写入时生成新的记录 `id`，`kind` 写 `note`，`title` 取正文首行（最多 80 字），`summary` 取正文前 160 字，`content` 写完整正文，`tags` 写 `[work-history]`，`source_session_id` 写原会话。

### 工作历史自动压缩

某项目的 `work-history` 记录达到 60 条后，每次成功保存一条工作历史都会在后台静默检查压缩条件：取该会话主代理当前选择的同款模型（同 provider、model 和 reasoningEffort），发起一次独立 `ctx.llm.stream` 调用。请求带专用压缩系统提示词和现有工作历史正文的 JSON 数组，`tools: []`，不传主代理对话上下文、系统提示词或 sessionId。

模型只返回 2 到 5 条工作历史组成的 JSON 字符串数组。解析合法后，在一个 SQLite 事务中把当前项目的旧工作历史软删除并写入新的 2 到 5 条 `work-history` 记录。记录不足 60 条、取不到主代理模型、回复不合法或等待期间记录发生变化时保持原记录不变；压缩失败只写日志，不影响工作历史写入响应。同一项目同时只运行一个压缩任务。

## 记忆确认网关

`memory_write` 的提案保存在 `$DSH_HOME/storages/dsh-tools-memory/proposals.json`（`proposals` 数组）。记忆提案字段含 `id`、`sessionId`、`projectKey`、`sentence`、`kind`、`tags`、`createdAt`，`sentence` 会折叠空白并 trim，未指定 kind 时默认 `note`。

1. 客户端每 2 秒轮询 `GET /api/dsh-tools/memory/proposal`（返回 `{ ok: true, value: { proposals } }`），把每个 `memory_write` 提案发布成同一个铃铛气泡队列里的提问：题目「要记录这条记忆吗？」旁有提示图标，悬停可在 Tooltip 中查看编辑说明；下方直接显示预填原句的多行编辑器，修改后点「确认」保存，点「拒绝」不写。点右上角 × 与「拒绝」同效：不写记忆并移除提案；记忆确认只以铃铛气泡展示，不进入通知中心消息卡片。
2. `POST /api/dsh-tools/memory/proposal`（同源）接受 `{ id, action: "accept" | "skip" | "dismiss", sentence?: string }`：`accept` 按原句或编辑后的句子写当前项目的 SQLite；`skip` 不写；`dismiss` 与 `skip` 一样不写并移除提案，重复调用幂等。最终 `sentence` 与提案相同时 outcome 为 `accepted`，改过则为 `edited`，skip 为 `rejected`，dismiss 为 `dismissed`。写入的 `title`/`content` 都是这句话，`summary` 为空，记录 id 复用提案 id；同 id 已存在时跳过写库（幂等）。成功返回 `{ ok: true, value: { id, action, outcome } }`。
3. 确认、拒绝或关闭提案都不向会话回传结果；SQLite 写入失败或提案失效时接口报错，提案保留可重试。
4. 没有 `turn/end` 的「是否让 AI 判断本轮」询问，也没有记忆维护回合或维护消息。

默认不保存完整转录、原始 tool 输出、凭据、token、未脱敏错误或短期过程状态。

## 管理页面与 HTTP 接口

**设置 → 插件 → 工具箱 → 配置 → 项目记忆** 页面通过 `/api/dsh-tools/memory/management` 访问管理数据。页面列出 `$DSH_HOME/storages/dsh-tools-memory/` 下的项目库（根路径元数据在第一次写入时记录），也包含带 `work-history` 标签的工作历史记录；支持按项目、类型筛选，全文或向量检索，展开正文，编辑 kind/title/summary/content/tags，删除单条，清空项目记忆和重建向量索引。搜索框为空时按更新时间列出；输入 query 后用全文或向量模式。

- `GET /api/dsh-tools/memory/management`：返回 `{ ok: true, value: { projects: [{ projectKey, rootPath, count, updatedAt }] } }`。
- `GET /api/dsh-tools/memory/management?project=<projectKey>&mode=list|fulltext|vector&query=<q>&kind=<kind>&tag=<tag>&limit=<n>`：默认 `mode=list`、`limit=100`（1–500）；fulltext 与 vector 的 `query` 必填。返回 `{ projectKey, rootPath, mode, records, total }`，`total` 是该项目未删除总数（不是本页或过滤后的数量）。
- `POST /api/dsh-tools/memory/management`（同源）：body 含 `projectKey` 和 `action`。`action` 可为 `update`（`id` + 可选 kind/title/summary/content/tags，返回 `record`）、`delete`（`id`，返回 `deleted`）、`clear`（返回 `cleared`）、`reindex`（返回 `reindexed`）。错误统一是 `{ ok: false, error }`。

管理页的「全文」和「向量」只是同一批 `memories` 记录的两种检索方式，不是两套存储。写入或修改一条记忆时，同一个 SQLite 事务会同时更新 `memory_fts` 和 `memory_vec`；不输入检索词时按更新时间列出记录。项目下拉框选择的是项目根哈希对应的独立 SQLite 库，括号后的数字是该项目未删除的记忆条数。

## 边界与常见问题

- **`memories` 是普通 SQLite 表，也是权威源。** 它保存可以直接展示、编辑和重放原文的完整记录；`memory_fts` 和 `memory_vec` 只是从它派生的索引。删除 `memories` 会让记录、管理和重建全部失效，不能把索引表当主表。`memory_embeddings` 是 v1 的旧 BLOB 表，已在迁移中删除。
- **向量检索不是语义检索。** 当前 256 维本地 hash embedding 是确定性的字面特征向量，同义改写通常不会因此命中；“相似”只按 cosine 距离衡量。更换真正语义的 embedding 模型和（可选的）重排序/混合检索是后续独立工作，本轮没有实现 RRF。
- **`memory_search` 的中文子串回退有上限。** 先走 FTS5 前缀匹配；候选不足时才扫描最新 500 条做字面包含。更早的条目可能只在 FTS 命中路径出现。
- **sqlite-vec 是必需运行时依赖。** 依赖固定 `sqlite-vec@0.1.9`，通过 `node:sqlite` 的 `allowExtension` 加载并立即 `enableLoadExtension(false)`。加载失败抛 `MemoryVectorExtensionError`（`listProjects()` 不会把它吞成空项目列表）；`sqlite-vec@0.1.9` 的 npm 可选包覆盖 win32-x64、darwin x64/arm64、linux x64/arm64。
- **导出不全量。** `exportData()` 最多包含当前项目 500 条未删除记录；不是完整备份，也不含 FTS/向量索引。
