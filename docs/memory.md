# 项目记忆与 Deep Research

AI 会直接保存值得复用的项目知识，无需用户确认。当前实现、业务决定、长期偏好与工作历史分开理解；缺乏依据的结论只记为待核实的疑点。修改保留旧版本，已被取代的结论和工作历史默认不参与当前知识检索。

项目记忆以项目身份隔离：每个项目根目录可以有自己的 `.dsh/memory-id` UUID，数据保存在 `$DSH_HOME/storages/dsh-tools-memory/` 下以该 UUID 的 SHA-256 命名的 SQLite 库。会话可以读写所属项目及其已登记的直接子项目，不能访问孙项目、父项目或兄弟项目。管理页供用户管理本机各项目，不受当前会话的项目列表限制。

## 一次纠错如何发生

1. 交接时用户说「我记得撤单都会回补库存」。AI 不把转述当成业务规则，先查项目记忆，再核对实现。如果发现值得后续验证的缺口，只记录已知范围和未解的问题。
2. 后续调查查明普通订单同步回补，预售订单由外部系统处理。主会话更新原记录及适用条件，写明证据；不把实现自动当成产品决定。
3. 如果存在同一渠道的互斥规则，`memory_search` 可同时标记两条并返回来源。主会话有证据时分别修正或将失效项标为 `superseded`，证据不足则保留疑点。无需让用户审核记忆，只有业务本身需要决定时才提问。
4. 普通检索不再返回被取代的规则，也不把工作历史当作当前规则。用 `memory_read` 可按版本追溯原说法。

## 运行时提醒

主会话第一轮第一步进入模型前，工具箱通过 `agent/pre-step` 等待宿主组装本步消息，再把一条记忆概览追加到返回列表的末尾。拒绝执行或消息为空时不追加。概览先说明默认检索范围，再以 JSON 展开当前项目和直接子项目的未被取代记忆总数、各标签计数、无标签数量及待核实数量；子项目以相对路径标识。同一记忆可有多个标签。读取不创建项目身份。

“周期性记忆与工作历史提示”默认开启，只控制每 50 步记忆回顾和每 30 步工作历史提醒，可在工具箱配置页关闭。关闭后只停止这两个周期提示，系统指引、首轮记忆概览和 `memoryResearchOnStart` 不受影响。新会话自动检索由 `memoryResearchOnStart` 控制，默认开启：取首条直接用户消息（`source.kind: user`）中的文本检索当前项目，使用记忆模型，未配置时跟随当前会话模型，排除附件、宿主提示、工作历史和子项目正文。有效结论、疑似冲突和编号来源附在同一条概览中。没有可用文本、候选、相关结果或模型调用失败时，保留计数。后续轮次和恢复已有会话不会重复检索；关闭后概览只有计数。

每 50 个模型步，`agent/pre-step` 单独提醒主会话回顾自己的理解发生了什么变化，有新证据时才核实、纠错。提醒不读写记忆，也不自动调用模型。主会话指引、概览和提醒不注入子代理或顾问，并且只对当前预设为传统模式（`standard`）或 PTC 模式（`ptc`）的会话生效；其他模式不暴露记忆工具，也不注入这些提示。指引要求按具体项目记录，不混记不同项目；优先使用概览中的直接子项目路径，概览缺失或过期时再用 `memory_projects` 查看范围，并用 `memory_register_projects` 提议子项目登记。

## 项目身份与访问范围

### 身份标记与 projectKey

1. 项目根目录的 `.dsh/memory-id` 保存一个独立的小写标准 UUID（内容可带一个尾换行）。`.dsh` 必须是目录，`memory-id` 必须是普通文件，两者都不能是符号链接。
2. 内部 `projectKey` 是 UUID 小写字符串 UTF-8 的 SHA-256 十六进制值；不是项目路径的哈希。UUID 本身保留在标记、注册表和备份中。
3. 从 Session 的当前工作目录向上寻找最近的 `.dsh/memory-id`。普通子目录因此沿用最近的项目身份；项目根的 `project` 为 `.`。
4. 注册表保存在 `$DSH_HOME/storages/dsh-tools-memory/project-identities.json`，记录 UUID、根路径及目录的设备与文件标识，不固定父子关系。只读调用不创建标记。首次写入当前项目或成功登记子项目时，才为尚未登记的当前根创建标记。
5. 新项目库的 `memories.project_key` 由 UUID 派生。若当前目录及其祖先都没有标记，首次写入以当前工作目录为根；已有所属项目时，普通子目录不会因写入自动拆成新项目。

### 可见范围与权限

- 每次访问根据真实路径、身份文件和本机登记信息判断归属，不依赖项目登记顺序。默认记忆窗口只包含当前项目和它的直接子项目：父项目可以读写自身及已登记的直接子项目，不能访问孙项目；子项目（当前最近身份）只能看到自身和它的直接子项目，不能向上访问父项目，也不能访问兄弟项目。
- 传入 `project` 时，它是相对于当前项目根的 POSIX 相对路径，只能是当前项目根下恰好一段的直接子目录；省略或 `.` 表示当前项目。绝对路径、盘符、`..`、`.dsh` 段、多段路径、符号链接或 junction 越界、非目录或不存在目标都会被拒绝。非法目标不会回退到当前项目。
- 当前项目上下文是最近的已登记项目身份；例如在父项目的一个普通子目录启动仍是父项目 `.`，要成为独立项目必须显式登记该子目录。
- `memory_projects` 只列出当前项目和核验通过的直接子项目。当前项目已登记时 `.` 排在首位，其余按相对路径排序；`count` 是未删除记录数。即使当前根尚未登记，也可以发现直接子目录中已登记的项目。列出项目本身不创建标记或空数据库。

例如，工作区内的 `app` 和 `app-old` 都已登记，`app` 内的 `web` 也已登记。以下调用从工作区发起：

```ts
await tools.memory_projects({})
await tools.memory_search({ query: '构建', project: 'app', scope: 'subtree', limit: 8 })
```

第二次调用只查 `app`，不含 `app/web` 和 `app-old`，合计最多 8 条。工作区看不到孙项目 `app/web`；在 `app` 根目录打开会话后，才可以用 `project: 'web'` 访问它。后续读取或修订命中项时要沿用返回的 `project` 和 `id`，修订还要带当前 `revision`。副本可以保留相同的记录 ID，不能只按 ID 判断归属。

### 显式子项目登记

调用 `memory_register_projects({ projects: string[], askUser?: boolean })` 提议把当前项目根下的子目录登记为独立项目范围。`projects` 是相对当前项目根的非空字符串数组。

- 是否询问用户由 AI 在每次调用时决定：`askUser: true`（省略时默认）会在铃铛显示多选确认，包括当前会话发起的申请；同一会话同时只能有一项申请，等待上限为 5 分钟。`askUser: false` 直接登记请求的目录。用户确认后，宿主复核会话、项目根与所选目录的身份，只登记仍符合申请的勾选项。
- 子代理不能登记。
- 工具结果的状态为 `registered` / `rejected` / `cancelled` / `timeout` / `unavailable` / `stale` 等，并带 `message` 与 `registeredProjects`。
- 登记会写入目标的 `.dsh/memory-id`；已登记项不会重复创建。取消、超时或无法确认时，不创建标记。只在合法、已获批范围内生效，不能通过路径逃逸或越权。

### 改名、移动、重新关联与复制

- 同卷内改名或移动后，打开新位置即可沿用原记忆。子项目在原目录下改名、旧路径已不存在时，父项目列出项目也能识别新名称；不会递归搜索移到别处的项目。跨卷等导致目录身份改变的情况需要手动重新关联。
- 直接复制整个目录会复制同一个 UUID 标记；插件会检测目录身份不同并报告重复身份冲突，不会让两个目录共用一份记忆。
- “目录关联与副本 → 重新关联目录”把既有 UUID 绑定到本机绝对目录，不复制、不删除记忆，也不覆盖目标目录里其他项目的标记。原目录的文件不变，但不再能使用这份记忆。
- “目录关联与副本 → 复制记忆”为副本生成全新 UUID，复制所选项目的记录和版本快照，原项目保持不变。此后两边独立更新，不会互相同步。

### 旧版项目库

**项目身份切换与数据库升级是两件事。** 旧版按路径哈希命名的 SQLite 文件仍在 `$DSH_HOME/storages/dsh-tools-memory/`。工具箱不把它们迁入新项目，也不删除它们。含未删除记录的旧库仍会列在管理页，但没有 `projectId`，不能直接参与 UUID 项目的导出、重新关联或复制。

打开旧项目库时会升级到 v7，**即使未开启自主维护**。旧版插件无法读取升级后的库。升级前请关闭 DSH 并备份整个存储目录；不要让新旧插件共用同一份数据。v7 会把旧版以 `kind=note` + `work-history` 标签保存的工作历史转换为 `kind=work-history`，同步修订快照和向量索引，并排队一次全量记忆维护；升级后的铃铛会显示「正在维护记忆......」，维护完成后提示「记忆维护已完成」。读取和导入仍兼容旧格式。

## 文件位置

`dshHomeDir()` 每次读 `$DSH_HOME`，空值时回退 `~/.dsh`。

| 文件 | 内容 |
| --- | --- |
| `<项目根>/.dsh/memory-id` | 该项目的独立 UUID 标记 |
| `$DSH_HOME/storages/dsh-tools-memory/project-identities.json` | 项目身份注册表：UUID、根路径、目录的设备与文件标识、登记及更新时间 |
| `$DSH_HOME/storages/dsh-tools-memory/<projectKey>.sqlite` | 一个 UUID 项目的全部记忆数据（主体库），projectKey 是 UUID 的 SHA-256 |
| `$DSH_HOME/storages/dsh-tools-memory/memory-maintenance.sqlite` | 项目记忆自主维护的持久任务、问题、发现候选与信号；不属于任何一个项目记忆库 |
| `$DSH_HOME/storages/dsh-tools-memory/projects/<旧projectKey>.json` | 旧版根路径元数据，仅兼容残留在旧库旁，不参与新身份解析 |

目录权限 0700，文件 0600（Windows 按 ACL）。每个连接设置 `PRAGMA foreign_keys = ON`、`busy_timeout = 5000`、`journal_mode = WAL`；所有写操作用 `BEGIN IMMEDIATE` 事务。`PRAGMA user_version` 是 schema 迁移版本，`migrate()` 可重复调用。

## 数据库结构

当前 `MEMORY_SCHEMA_VERSION = 7`。每个项目库包含：

| 对象 | 类型 | 作用 |
| --- | --- | --- |
| `memories` | 普通表 | **权威记录表**，保存记忆原文与元数据 |
| `memory_revisions` | 普通表 | 普通知识更新前的版本快照，按记忆 ID 和版本号追溯 |
| `memory_maintenance_changes`、`memory_maintenance_review_state` | 普通表 | 记录变更序号和项目复核游标 |
| `memory_maintenance_review_queue` | 普通表 | 持久保存待复核的记录，重启后继续分批处理 |
| `memory_maintenance_links` | 普通表 | 关联来源、目标、修订号、任务及处理依据 |
| `memory_fts` | FTS5 虚表 | 全文检索的派生索引 |
| `memory_vec` | sqlite-vec `vec0` 虚表 | 向量检索的派生索引 |
| `memory_vector_config` | 普通表，单行 | 当前向量索引的 model、dimension、version、generated_at |
| `memory_upgrade_maintenance` | 普通表，单行 | 旧版工作历史迁移后待执行的一次全量记忆维护标记 |

`memories` 的字段：`id`（稳定 UUID 主键）、`project_key`、`kind`（`fact` / `decision` / `preference` / `reference` / `note` / `work-history`）、`title`、`summary`、`content`、`tags`（JSON 字符串数组）、`source_session_id`、`created_at`、`updated_at`、`deleted_at`、`status`、`reason`、`revision`。`deleted_at` 非空表示软删除；列表、计数和检索都只读未删除记录。表上有 `(project_key, deleted_at, updated_at DESC)` 索引。

工作历史是 `kind` 为 `work-history` 的普通记忆记录：`id` 为新生成的 UUID，`title` 取正文首行（最多 80 字），`summary` 取正文前 160 字，`content` 为完整正文，`tags` 仍含 `work-history`，`source_session_id` 为原会话。旧版 `kind=note` + `work-history` 标签的记录会被兼容并迁移为 `kind=work-history`。它同样参与全文检索、向量检索、计数和项目记忆管理页。

`memory_fts` 的列是 `memory_id UNINDEXED, title, summary, content, tags`。`memory_vec` 的声明是 `vec0(memory_id TEXT PRIMARY KEY, embedding float[256] distance_metric=cosine, project_key TEXT, model TEXT, version INTEGER, kind TEXT)`。`memory_vector_config` 的 `id=1` 行记录当前向量索引的 model、dimension、version、generated_at；`searchVector()` 会先核对它与当前 store 的 embedding 配置，不一致时返回空结果，避免混查旧向量，需要 `reindexEmbeddings()` 后恢复。

`memories` 是唯一权威数据源，管理页、全文回查、向量回查和重建都以它为准。`memory_fts` 和 `memory_vec` 都只由 `memories` 派生，可以由 `memories` 重建。v1 的旧 `memory_embeddings` BLOB 向量表在 v2 迁移中删除，当前读写路径已不再使用它。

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

## 检索

### 记忆搜索 `memory_search`

`memory_search` 始终按项目执行 Deep Research：把问题和候选记忆交给记忆模型，归纳来源、标记冲突，不改写原文。所有会话共用 `memoryModelRoute`，调用时读取；未配置时使用当前会话同款模型，显式配置不可用时也回退当前会话模型。AI 只需给出关键词、标识符或具体问题，不能用参数切换检索方式。

`memoryRuntimeContextEnabled` 默认是 `true`，只控制每 50 步记忆回顾和每 30 步工作历史提醒；关闭后只停止这两个周期提示，系统指引、首轮概览及新会话自动检索不受影响。`memoryResearchOnStart` 默认 `true`：主会话首轮用首条直接用户消息检索当前项目，结果随概览注入；设为 `false` 可关闭。`memoryModelRoute` 必须同时提供 `provider` 和 `model`，省略 `reasoningEffort` 时使用所选模型的默认强度。管理页搜索和 `memory_vector_search` 使用本地索引，不调用这个模型。

**从旧版迁移**：原有脚本或提示里的 `memory_research` 改用 `memory_search`，例如 `await tools.memory_search({ query: "撤单后库存如何回补？", project: "app", includeHistory: true })`。从 `hits` 读取来源；只有实际尝试深度检索时才会附带 `reviews`。旧会话中的研究记录仍可展开查看。

`memory_search` 和 `memory_vector_search` 默认检索当前项目及直接子项目。用 `scope: current` 可只查当前项目；指定直接子项目的 `project` 并用 `scope: current` 可只查该子项目。`scope: subtree` 保留为兼容名称，但它只代表当前项目的可见窗口（当前项目及直接子项目），不能越过一层；指定 `project` 后只查该直接子项目自身。各项目分别检索、分别标记冲突，**不同项目的候选不会发进同一请求**。`kind` 和 `tag` 在选取候选前生效。`includeHistory: true` 同时搜索工作历史；显式 `tag` 优先，`tag: work-history` 只查历史。

- 输入是问题及带临时编号的候选文本、类型、标签、状态、依据和更新时间。超过 8000 字符的问题保留开头和结尾各 4000 字符。不携带主会话转录、工具、会话 ID、目录字段或旧版本快照。问题和记忆正文自身可能含路径等信息，请按所选模型服务的隐私要求使用。
- 小库直接读候选，不先按关键词淘汰同义表达。大库结合全文、字面向量、待复核项和近期记录。最多 80 条知识，可选最多 12 条工作历史；记录序列化预算约 20000 字符，正文每条最多 900 字符。`partial` 表示存在省略或截断，不保证全库召回。
- 仅接受带本次有效编号的结构化输出，最多 6 组归纳和 3 对冲突。不能用同一条、不同类型、被截断的记录或工作历史标记冲突。研究期间项目切换或取消时不交付旧结果；快照版本变化时整批放弃，避免只标记一方。每个来源含当前 ID、版本、项目相对名和短摘录，可按 ID 读取完整内容。
- `hits` 始终列出命中，跨项目共用一个 `limit`。深度检索另有 `reviews`，按 `project` 分组：`mode: research` 返回 `findings` 和 `conflicts`，其中 `refs` 对应同项目命中的 `ref`。来源因限量被省略时，不返回引用不完整的结论。
- 无候选时不调用模型。模型不可用、60 秒超时、输出异常或快照变化时，该项目返回 `mode: unavailable`，不写冲突标记，也不回退本地全文搜索。模型结果只供核实。

### 本地候选

本地向量检索和全文索引读同一批 `memories` 记录。`memory_vector_search` 使用向量索引；全文索引只用于管理页搜索和 Deep Research 的大库候选筛选，不再作为 AI 的普通搜索入口。两者都可以按 `kind`、`tag` 过滤，过滤在取 Top-K 之前生效。默认同时检索当前项目和直接子项目；传入 `project` 后只查该直接子项目自身。显式 `scope: current` 只查选定项目，`scope: subtree` 也只能到达当前项目可见窗口，不能包含孙项目。合并后的结果统一按传入的 `limit` 限制总量，每条结果带 `project`（`.` 或相对路径）。当前没有 RRF 或把两种分数融合的混合排序接口。

### 全文搜索（内部候选与管理页）

- 查询按 Unicode 字母、数字、下划线分词（`[\p{L}\p{N}_]+`），每个词加引号并追加 `*` 后以 `OR` 传给 FTS5 MATCH，按 `bm25(memory_fts)` 的排名升序返回。
- `kind` 与 `tag` 作为额外 SQL 条件过滤；`tag` 用 `json_each(memories.tags)` 精确匹配一个标签。
- FTS5 的 unicode61 把连续中文当一个 token：前缀匹配能覆盖它的前缀，不能覆盖中间子串。命中不足 `limit` 时，还会从按更新时间倒序的前 500 条记录中做字面包含（不区分大小写的全部查询词）以补中文字符串和部分标签，补入的 `score` 为 0。这个回退只扫前 500 条候选。

### 向量搜索 `memory_vector_search`

- `embedding` 是默认 256 维的 `dsh-tools-hash-embedding-v1`（version 1）确定性本地哈希向量。**它不是语义模型**，相似度只反映字面特征，不代表语义理解。
- 查询向量由同一 `embedding` 生成，在 SQLite 内用 `memory_vec` 的 `vec0` 查询：`embedding MATCH ? AND k = ?`，并限定 `project_key`、`model`、`version`，有 `kind` 时把 `kind = ?` 放进 KNN 内部过滤。
- 返回按 cosine 距离升序：`distance_metric=cosine`，`score = 1 - distance`，取值范围裁到 `[-1, 1]`。AI 工具默认返回 12 条、最大 100 条。**不设最低分阈值**，同分时按更新时间倒序、id 升序；低分或负分结果也会返回，调用方应看分数。
- 按知识范围、状态或 `tag` 过滤时不能仅用 vec0 的元数据列，改用 `vec_distance_cosine(v.embedding, ?)` + `json_each(m.tags)` 全表扫描并 `ORDER BY distance LIMIT ?`，结果仍精确且过滤先于 Top-K。没有 1000 条候选窗口或 `candidateLimit` 参数。
- 查询向量是零向量时返回空列表；当前向量配置与 store 的 embedding model/dimension 不一致时也返回空（等待 `reindexEmbeddings()`）。

服务层还提供 `getOverview()`、`clear()`、`exportData()`、`reindexEmbeddings()` 和 `migrate()`。`getOverview()` 排除已删除、已取代记录并统计各标签条数、无标签条数和待核实数量。`exportData()` 只含当前项目未删除记录（`list({ limit: 500 })`）；不含凭据，也不含索引表。

## 记忆工具

以下 AI 工具只对当前预设为传统模式（`standard`）或 PTC 模式（`ptc`）的会话暴露并可执行，其他模式和顾问既不显示也不能调用。所有 AI 工具都用调用会话工作目录的最近项目身份定位项目库。`memory_projects` 不接收参数，`memory_register_projects` 使用目录列表 `projects`，其余工具接受可选 `project` 相对路径（相对于当前项目根；省略或 `.` 为当前项目，只接受当前项目根的直接子项目，不能传多段路径）。日常列表和向量工具默认返回 12 条，最多 100 条；`memory_search` 和 `memory_vector_search` 默认跨当前项目及直接子项目检索，`memory_list` 默认仅查当前项目。传入 `project` 和 `scope: current` 可把搜索缩到单个项目，合并后的总条数仍受同一个 `limit` 限制。非法项目不会回退到当前目录。`work-history` 是保留的记忆类型（旧格式的 `work-history` 标签仍兼容），只能通过专门的工作历史工具新增，不能用普通纠错工具改写或删除。只读工具不创建 `.dsh/memory-id`。

| 工具 | 用途 | 参数 |
|---|---|---|
| `memory_projects` | 只读列出当前项目和直接子项目及计数 | 无 |
| `memory_search` | Deep Research 记忆检索 | `query`，可选 `kind`、`tag`、`includeHistory`、`limit`、`project`、`scope` |
| `memory_write` | 直接保存一句有适用范围的知识；同类型、同标题和正文复用原记录，不重新激活旧规则 | `sentence`、`reason`；可选 `kind`、`tags`、`status`（有效或待核实）、`project` |
| `memory_read` | 读取当前完整记录或旧版本 | `id`，可选旧 `revision`、`project` |
| `memory_list` | 按更新时间列出记录，可显式查已取代项 | 可选 `status`、`kind`、`tag`、`limit`、`project`、`scope`（`current` 默认 / `subtree`） |
| `memory_update` | 更新原句、适用条件或复核状态，保留原版本 | `id`、`revision`、`reason`；可选 `sentence`、`kind`、`tags`、`status`、`project` |
| `memory_delete` | 软删除重复项或明确需要移除的知识 | `id`、`revision`，可选 `project` |
| `memory_vector_search` | 本地字面相似检索 | `query`，可选 `kind`、`tag`、`limit`、`project`、`scope` |
| `work_history_write` | 记录实际改动 | `content`，可选 `project` |
| `memory_register_projects` | 提议登记显式子项目记忆范围（由通知确认或按配置自动） | `projects`（相对当前项目根的子目录字符串数组） |

所有查询结果在记录或命中上带 `project` 字段（`.` 或相对当前项目根的路径）。状态独立于知识类型与标签：`active` 是当前知识；`needs_review` 是待核实的缺口；`conflicted` 提示有互斥说法，先核实再使用；`superseded` 表示已被取代，默认检索不返回。`reason` 写依据或复核原因。若修订号不匹配，重新读取再判断，不盲目重试。

## 工作历史

工作历史是 `memories` 表中 `kind=work-history` 的普通记录，同时保留 `tags` 中的 `work-history` 标签以兼容旧格式，同样参与全文检索、向量检索、计数和项目记忆管理页。

- `work_history_write` 是唯一的工作历史写入工具，参数 `content` 必填，可选 `project` 相对路径。只在确有项目内容改动时记录：实际新增或修改了项目内容（如代码、配置、文档）时，才调用一次；只是审查、阅读、讨论、运行检查或提交已有改动等没有改变项目内容的轮次不要记录。它直接以 `work-history` 记忆类型（同时保留 `work-history` 标签）写入对应项目的 `memories` 表，不创建提案、不弹确认气泡。只记录内容所属的项目，不能跨项目混记。
- 写作要求：工作历史只写本轮实际修改的项目内容，固定格式为分点记录：每一点单独一行，以“- ”开头，每一点都是一条陈述句，可以稍长；重点写清本轮修改的内容：涉及哪些文件或功能、具体改了什么、为什么改、修改结果如何；其他工作简要带过，并写清还有什么未完成或下次要注意；不要总在结尾追加每次都会重复的验证结果、测试数量、文档或变更记录更新等例行内容，它们没有记录价值；可以多写几点，但语气冷淡、平实，不要口语化、流水账、原始日志或逐命令记录。
- 每 30 个模型步只提醒主会话检查是否有尚未记录的实际改动。跨项目时按改动归属分别记录，父项目不重复记录子项目细节。
- 写入时生成新的记录 `id`，`kind` 写 `work-history`，`title` 取正文首行（最多 80 字），`summary` 取正文前 160 字，`content` 写完整正文，`tags` 写 `[work-history]`，`source_session_id` 写原会话。

### 工作历史自动压缩

某项目的 `work-history` 记录达到 60 条后，每次成功保存一条工作历史都会在后台静默检查该项目的压缩条件：使用 `memoryModelRoute`，未配置时使用触发会话的当前模型（同 provider、model 和 reasoningEffort），发起一次独立 `ctx.llm.stream` 调用。请求带专用压缩系统提示词和现有工作历史正文的 JSON 数组，`tools: []`，不传主代理对话上下文、系统提示词或 sessionId。子项目写入的工作历史只压缩该子项目的库。

模型只返回 2 到 5 条工作历史组成的 JSON 字符串数组。解析合法后，在一个 SQLite 事务中把当前项目的旧工作历史软删除并写入新的 2 到 5 条 `work-history` 记录。记录不足 60 条、取不到记忆模型和会话模型、回复不合法或等待期间记录发生变化时保持原记录不变；压缩失败只写日志，不影响工作历史写入响应。同一项目同时只运行一个压缩任务。

## 项目记忆自主维护

`memoryMaintenanceEnabled` 默认开启。新判定使用 `memoryModelRoute`，未配置时回退默认模型，不继承主会话的转录、工具或提示。模型不可用或返回无效结果时不按该结果改写记忆。已保存的回答可以直接复核执行，无须再调用模型。旧库升级到 v7 且迁移了旧格式工作历史时，会自动排队一次全量记忆维护，不要求用户确认，铃铛显示「正在维护记忆......」，完成后提示「记忆维护已完成」。记忆复核和子项目记忆发现等后台维护运行时，也会在铃铛显示「正在维护记忆......」或「正在关联子项目记忆......」气泡。

- **候选发现**：只枚举当前项目根的直接子目录，不递归。符号链接、junction、越界目录、`.dsh`、`.git` 及 `node_modules` 等系统依赖目录跳过；候选证据只有目录名、目录身份、带类型的顶层文件名和计数，不读取文件内容。只有当前工作目录下的子目录才会触发：成功的 `read` 累计到 3 次或一次 `write`/`edit` 必须触达当前工作目录下的子目录，会话权威工作目录也只能直接切到当前项目的一级子目录；终端 workdir、用户消息、失败操作和项目根外的路径不算信号。
- **判定与登记**：发现请求只发送候选目录名和有限的目录证据。高把握的独立项目直接登记，其余通过铃铛询问。普通文件夹不登记。目录身份或顶层结构变化后可重新判定。
- **持久任务**：`memory-maintenance.sqlite` 保存任务状态（pending、running、waiting_user、completed、failed、cancelled）、按 dedupeKey 的合并、租约过期恢复和指数重试；任务与问题不随会话或插件重启丢失，也不会进入任何项目记忆库、搜索或备份。升级维护因未配置记忆模型或模型不可用而失败时，迁移留下的待维护标记不会清除；模型配置变化或下次启动时会重新排队复核。
- **复核范围和费用**：首次复核和直接子项目登记会安排全量分批检查；之后按变更游标增量检查。每批向所选模型发送项目名、直接子项目信息和最多 80 条知识的正文、修订号等必要字段，其中增量复核可含最多 20 条相关上下文。模型调用可能计费。工作历史不参与本轮复核，也不会自动提炼或拆分。
- **处理动作**：高把握时可迁入已登记的直接子项目、标记同范围的确切重复、引用另一条有效记录标记取代，或将无法裁决的双方标为冲突。迁移先写入并核对目标，再将来源标为已取代，保留原文和关联；不会永久删除来源。
- **目录确认**：铃铛按项目列出待登记目录，默认不勾选。可单独查看理由、全选当前项目的目录，或只勾选部分目录。「登记所选」和「不登记」逐项提交，未选目录保留，失败项可重试。刷新后不再展示已登记的目录及已被新候选取代的旧问题。
- **知识确认**：展开每批建议查看涉及的记忆和影响，目录全选不会选中这些建议。采用建议后重新核对项目身份和记录版本；已修改的记录会跳过。「保留原样」结束本次问题。
- **暂缓**：仅在当前页面将问题收进「已暂缓」，可点「重新查看」恢复。暂缓、关闭气泡和清除普通通知都不提交答案，也不阻塞其他批次。

## 管理页面、备份与 HTTP 接口

**设置 → 插件 → 工具箱 → 配置 → 项目记忆** 页面通过 `/api/dsh-tools/memory/management` 访问管理数据。页面按本机注册表列出已登记项目，也展示仍有未删除记录的旧库。记录包含 `work-history` 类型的工作历史；支持按项目、类型多选筛选（默认不含工作历史），全文或向量检索，展开正文，编辑 kind/title/summary/content/tags，删除单条，清空项目记忆和重建向量索引。搜索框为空时按更新时间列出；输入 query 后用全文或向量模式。记忆列表每页默认 10 条，可用上一页、下一页翻页。

- `GET /api/dsh-tools/memory/management`：返回 `{ ok: true, value: { projects: [{ projectKey, projectId, rootPath, count, updatedAt }] } }`。
- `GET /api/dsh-tools/memory/management?project=<projectKey>&mode=list|fulltext|vector&query=<q>&kind=<kind>...&tag=<tag>&limit=<n>&offset=<n>`：`kind` 可重复传多个（也支持逗号分隔）；默认 `mode=list`、`limit=10`（1–500）、`offset=0`；fulltext 与 vector 的 `query` 必填。返回 `{ projectKey, rootPath, mode, records, total }`，`records` 是当前页，`total` 是当前筛选条件下的记录总数。
- `POST /api/dsh-tools/memory/management`（同源）：body 含 `projectKey` 和 `action`。`action` 可为 `update`（`id`、`revision` + 可选 kind/title/summary/content/tags，返回 `record`）、`delete`（`id`、`revision`，返回 `deleted`）、`clear`（返回 `cleared`）、`reindex`（返回 `reindexed`）。错误统一是 `{ ok: false, error }`。

### 加密备份与迁移

导出和导入卡片并排显示，窄屏自动换行。标题旁的提示图标可查看说明。先在卡片中输入口令：点「导出」选择项目、工作历史范围并确认口令；点「导入」选择文件，自动解密预览，确认目标后才写入。「目录关联与副本」在标题行右侧。

管理页的「备份与迁移」通过同源 `POST /api/dsh-tools/memory/backup` 处理，所有请求都先经 Host 校验。备份文件是后缀 `.dshmem` 的加密信封：`format` 为 `dsh-tools-memory-transfer`、`version` 为 1，口令经 scrypt 派生密钥后使用 AES-256-GCM 加密；口令长度 8–1024 个字符。导出包含所选项目的完整记录和全部版本快照，`includeWorkHistory` 可选是否包含 `work-history` 记录。导出结果含 `fileName`、`envelope`、`projectCount`、`recordCount`、`revisionCount`。加解密在 DSH 宿主执行，不向模型发送备份或口令。备份包含项目名称（不含关联目录的完整路径）、身份、修订及软删除状态。单个加密文件最多 32 MiB。请保管口令，遗失无法恢复。

- `action: 'export'`：`projectKeys`、`includeWorkHistory`、`password`。
- `action: 'preview'`：`envelope`、`password`。在宿主解密，按来源项目返回记录数、修订数、状态计数、知识数、工作历史数，以及 `existingProject`、`newCount`、`duplicateCount`、`conflictCount` 和样例。预览不写入。
- `action: 'import'`：`envelope`、`password`、`confirmed: true` 与 `targets`。仅处理勾选的来源项目，每项指定 `mode: 'existing' | 'bind' | 'new'` 之一：`existing` 必须匹配同 UUID 的本地项目键；`bind` 把该 UUID 重新绑定到用户选择的本机绝对目录；`new` 为目标目录生成全新 UUID。导入必须先在预览确认后提交。
- 导入按项目分别处理。在目标库中按记录 ID 比较当前快照和修订历史：完全相同则跳过，同一 ID 的数据不同则报告冲突，不覆盖本地记录。结果逐项目返回 `imported` / `partial` / `unchanged` / `conflict` / `failed` 及 `added`、`skippedDuplicates`、`conflicts`。某个项目失败不会撤销其他已成功的项目，重试前请逐项查看结果。
- `action: 'rebind'`：`projectId`、`rootPath`，把既有 UUID 绑定到本机绝对目录，不复制或删除记忆，不能覆盖不同标记。
- `action: 'duplicate'`：`sourceProjectKey`、`targetRootPath`，为副本生成新 UUID 并完整复制当前项目的记录和版本快照，原项目不变。

管理页可查看全部未删除记录及其依据、状态、版本，包括工作历史与已取代项；每页默认展示 10 条。管理页的「全文」和「向量」只是同一批 `memories` 记录的两种检索方式，不是两套存储。写入或修改检索文本时，同一个 SQLite 事务会同时更新 `memory_fts` 和 `memory_vec`；不输入检索词时按更新时间列出记录。项目下拉框括号内的数字是未删除的记忆条数。刚登记的空项目和仅剩历史版本的项目仍会列出，以便备份或重新关联。

## 边界与常见问题

- **`memories` 是普通 SQLite 表，也是权威源。** 它保存可以直接展示、编辑和重放原文的完整记录；`memory_fts` 和 `memory_vec` 只是从它派生的索引。删除 `memories` 会让记录、管理和重建全部失效，不能把索引表当主表。`memory_embeddings` 是 v1 的旧 BLOB 表，已在迁移中删除。
- **向量检索不是语义检索。** 当前 256 维本地 hash embedding 是确定性的字面特征向量，同义改写通常不会因此命中；“相似”只按 cosine 距离衡量。更换真正语义的 embedding 模型和（可选的）重排序/混合检索是后续独立工作，本轮没有实现 RRF。
- **`memory_search` 的中文子串回退有上限。** 先走 FTS5 前缀匹配；候选不足时才扫描最新 500 条做字面包含。更早的条目可能只在 FTS 命中路径出现。
- **sqlite-vec 是必需运行时依赖。** 依赖固定 `sqlite-vec@0.1.9`，通过 `node:sqlite` 的 `allowExtension` 加载并立即 `enableLoadExtension(false)`。加载失败抛 `MemoryVectorExtensionError`（`listProjects()` 不会把它吞成空项目列表）；`sqlite-vec@0.1.9` 的 npm 可选包覆盖 win32-x64、darwin x64/arm64、linux x64/arm64。
- **展示接口与完整备份不同。** 普通 `exportData()` 最多包含当前项目 500 条未删除记录；管理页的加密备份 `export` 按完整版本快照导出，不受这个展示接口限制。
