# WeAgent 项目规划与阶段性目标（暂定名）

> **定位**：类微信体验的桌面端多 Agent & Chat 协同工作台（macOS 优先，Electron 桌面壳 + 解耦本地 Node.js Daemon）。
> **更新日期**：2026-12-10

---

## 1. 项目愿景与核心场景

### 1.1 我们要解决什么问题
目前使用多个 Coding Agent（如 Antigravity、Codex、Claude Code）和纯 Chat 模型（如 Gemini、GPT、DeepSeek）时，往往需要在多个终端窗口、IDE 和网页标签页之间反复切换并手动复制粘贴上下文。**WeAgent** 把所有 Agent 与 Chat 统一收敛到一个“类微信”桌面界面中：

- **类微信多对话并行**：左侧会话列表实时呈现所有单聊与群聊，支持未读红点、运行状态动效、置顶与快速切换；一边让某个 Agent 跑任务，一边切到另一个对话框下达新指令。
- **跨 Agent 自动接力（Handoff）**：支持在对话中让 `Codex` 完成代码编写后，自动携带摘要、变更文件与产物卡片交给 `Antigravity` 继续审查或联调。
- **Chat 与 Agent 混编协作**：纯问答 Chat（如 Gemini）与具备工程能力的 Agent 同处一个工作台——可以单聊问完 Gemini 后一键把结论转发给 Antigravity，也可以在同一输入框用链式指令或群聊直接串联。
- **多实例角色化与精细分权**：同一底层引擎可创建多个互不干扰的联系人实例（如 `Codex-主力开发` 与 `Codex-代码审查`），各自拥有独立的人设提示词、模型与权限等级；不同对话间上下文严格隔离，同时同项目对话可共享右侧“项目产物库”。
- **按需插件化与平台可扩展**：不同 Agent 实例可自由挂载/卸载 MCP 工具与 Skill 技能包互不冲突（且支持单个对话临时开关），平台本身亦支持扩展自定义适配器、消息卡片与生命周期钩子。

---

## 2. 已敲定的核心设计决策汇总

| 维度 | 最终设计决策 |
| :--- | :--- |
| **接入策略** | **官方 CLI / 本地协议优先**（复用现有桌面端订阅账号）+ **官方 API**（纯 Chat），并预留实验性桥接扩展口 |
| **软件形态** | **独立 Electron 桌面端**（托盘、未读角标、系统通知、快捷键）+ **独立本地核心引擎 Daemon**（支持未来浏览器/局域网访问） |
| **协作与群聊** | 默认按 **`@提及` + 内置本地 `agent-hub-mcp` + 快捷转发/链式语法（`@A ... -> @B ...`）** 运行；每个群聊可独立开关 **“群主自动调度（Orchestrator）”** |
| **隔离模型（双层）** | **底层引擎模板 + 独立联系人实例（Agent Profile）**：同一引擎可建多个不同角色/权限的实例，跨对话隔离且支持同群协作 |
| **记忆与产物边界** | 对话历史与底层 Session 严格按 **`(chat_id, agent_profile_id)`** 双维隔离；绑定同一个本地目录（`project_id`）的多个对话共享右侧 **项目产物库（Project Artifact Library）**；并发写代码支持串行写锁 + 可选 Git Worktree 隔离 |
| **安全与权限** | 每个 Agent 实例独立配置 **四档执行权限** + **独立交接审核开关**；对话/群聊可设置 **权限上限（仅向下收紧，不向上放宽）**；默认 `maxHops = 5` 防死循环 + 全局急停按钮；需审批操作在聊天流内弹出微信风格确认卡片 |
| **插件体系** | 双层插件架构：**Agent 能力插件**（MCP Server + Markdown Skill + 本机原生插件桥接）+ **平台扩展插件**（自定义适配器、自定义消息卡片、生命周期 Webhook/钩子）；按 Agent 实例动态隔离注入 + 支持单会话临时覆写（不污染本机全局配置）；支持本机配置导入、本地目录/JSON 表单及 Git/NPM 安装；统一接入四档权限网关并支持单插件独立信任策略（`inherit` / `always_allow` / `always_ask`） |
| **技术栈** | **全栈 TypeScript Monorepo**：`pnpm` + `Turborepo` + Electron + React/Vite/Tailwind + Fastify/WebSocket Daemon + SQLite/Drizzle ORM |
| **V1 首批接入** | **Antigravity (`agy`)**、**Codex (`codex`)**、**Claude Code (`claude`)**、**Gemini（API + CLI）**、**通用 OpenAI 兼容 Chat**（GPT / DeepSeek / Ollama 等） |

---

## 3. 可行性分析与本机环境基线

### 3.1 总体可行性评估：**高度可行，无底层硬阻塞**
主流 Coding Agent CLI 均已原生提供机器可读的流式协议（JSON-RPC / NDJSON / ACP）与会话续聊能力，既可以直接复用用户的订阅账号，又不需要依赖脆弱的桌面 GUI 模拟。核心工程工作量集中在**异构事件流归一化**、**内置 MCP 协同网关**与**跨 Agent 审批状态机**。

### 3.2 本机环境检查基线（2026-12-10 实测）

| 工具 / 运行时 | 本机状态 | 备注与实测能力 |
| :--- | :--- | :--- |
| 工作区 `/Users/yuling/code/agents` | 空目录 | 全新起步，无历史代码冲突 |
| `agy` (Antigravity CLI) | **已安装** (`/Users/yuling/.local/bin/agy`) | 实测支持 `acp` 子命令、`--input-format stream-json`、`--output-format stream-json`、`--resume`/`--conversation`、`mcp`、`--mode`、`--dangerously-skip-permissions` |
| `node` | **已安装** (`/usr/local/bin/node`) | 满足 TypeScript Daemon 与前端开发基础环境 |
| `python3` / `uv` | **已安装** | 备用（如后续需要辅助脚本） |
| `pnpm` | **未安装** | Phase 0 需安装（可通过 `corepack enable` 或 `npm i -g pnpm`） |
| `codex` / `claude` / `gemini` CLI | **未安装** | Phase 2 / 随环境体检向导提示安装与账号登录 |

### 3.3 V1 五类接入方协议可行性矩阵

| 接入对象 | 推荐接入协议 | 订阅账号复用 | 流式与会话隔离 | 权限审批映射 | 工程注意点 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Antigravity** | 首选 `agy acp`（Agent Client Protocol stdio JSON-RPC），备选 `agy -p --input-format stream-json --output-format stream-json` | 直接复用本机登录态、插件与技能 | 支持按 `(chat_id, agent_profile_id)` 绑定独立 `conversationId` 续聊 | 支持 ACP 权限回调及 `--mode` / `--dangerously-skip-permissions` | 需通过 MCP 注入 `agent-hub-mcp` 并显式传递工作区目录 |
| **Codex** | `codex app-server`（JSON-RPC）或 `codex exec --json` | 支持 ChatGPT 订阅账号 OAuth 登录 | 支持独立线程/会话恢复与结构化事件流 | 支持 sandbox 模式与审批回调映射 | 需在环境体检中检查 CLI 安装与 OAuth 登录状态 |
| **Claude Code** | `claude -p --input-format stream-json --output-format stream-json --resume <id>` | 支持 Claude 订阅账号登录 | 通过 `--resume <external_session_id>` 严格按成员维度隔离 | 支持 `--permission-mode` 与 `--mcp-config` | 注意按项目与成员隔离 `cwd` 与 `session_id` |
| **Gemini** | 双轨：`@google/genai` 官方 SDK（纯问答低延迟）+ `gemini` CLI（如需复用 Google 账号或本地读写） | CLI 可复用账号；SDK 走 API Key | 原生 SSE 流式 / CLI 流式 | 纯 Chat 默认 `read_only`，不直接改本地文件 | 最适合“先问 Gemini 出方案，再转交 Antigravity/Codex 落地” |
| **OpenAI 兼容 Chat** | 官方 `openai` SDK（自定义 `baseURL` + `apiKey`） | 走 API Key 或本地 Ollama | 原生 SSE 流式 + Function Calling | 纯 Chat 默认 `read_only`（可选开放部分只读 MCP 检索） | 一套适配器兼容 GPT、DeepSeek、Kimi、Qwen、本地 Ollama |

---

## 4. 核心架构与模型设计

### 4.1 整体四层架构

```text
+-----------------------------------------------------------------------+
|                       Electron Desktop Shell                          |
|   原生窗口托管 | macOS 菜单栏托盘 | 未读红点角标 | 系统通知 | 快捷键    |
+-----------------------------------------------------------------------+
                                   | (HTTP / WebSocket on 127.0.0.1)
+----------------------------------v------------------------------------+
|                    Renderer UI (React + Tailwind)                     |
|  [左栏: 单聊/群聊/状态] [中栏: 流式消息/审批卡片/链式输入] [右栏: 产物库/Diff] |
+-----------------------------------------------------------------------+
                                   | (WebSocket 实时事件 + REST API)
+----------------------------------v------------------------------------+
|                  Local Core Daemon (Node.js + TS)                     |
|  +-------------------------+   +-----------------------------------+  |
|  |   Orchestrator Router   |   |      Built-in agent-hub-mcp       |  |
|  |  - @提及 / 链式 A -> B  |<->|  (供底层 Agent 主动呼叫并交接任务)  |  |
|  |  - 可选群主自动调度      |   +-----------------------------------+  |
|  |  - 权限上限网关 / 急停   |   +-----------------------------------+  |
|  +------------+------------+   |  Plugin Host (能力注入 + 平台扩展) |  |
|               |                +-----------------------------------+  |
|               |                |  SQLite (WAL) + Git Worktree 管理  |  |
|               |                +-----------------------------------+  |
|  +------------v----------------------------------------------------+  |
|  |                 Unified Agent Adapter Manager                   |  |
|  |   [agy ACP]   [Codex CLI]   [Claude CLI]   [Gemini]   [OpenAI]  |  |
|  +-----------------------------------------------------------------+  |
+-----------------------------------------------------------------------+
```

**为什么把 Local Core Daemon 与 Electron 主进程解耦？**
1. 前端窗口关闭、刷新或重启时，后台正在长跑的 Codex / Antigravity 任务不断线；
2. 开发调试期可直接在浏览器打开 React 前端，热更新反馈极快；
3. 未来扩展“手机/远程浏览器局域网访问”时无需重写核心调度引擎。

---

### 4.2 双层 Agent 实例模型与多维隔离

系统将“底层能用什么模型/CLI”与“通讯录里的联系人是谁”拆分为两层：

1. **Provider 引擎模板层（内置能力）**：`antigravity`、`codex`、`claude`、`gemini`、`openai_compat`。
2. **Agent Profile 联系人实例层（通讯录实体）**：用户可基于任意 Provider 创建多个独立实例，例如：
   - `Codex-主力开发`（Provider: `codex`，人设：专注实现与测试，执行权限：`full_auto`，交接无需审核）
   - `Codex-安全审查`（Provider: `codex`，人设：只做漏洞与边界审查，执行权限：`read_only`，交接需审核）
   - `Antigravity-架构师`（Provider: `antigravity`，人设：统筹模块设计与最终联调，执行权限：`ask_high_risk`）

**三重隔离与共享规则：**
- **对话内多同源实例隔离**：`Codex-主力开发` 与 `Codex-安全审查` 可同时拉进同一个群聊，各自拥有独立的 `external_session_id`、独立的 `@名称` 和独立的权限策略，互不覆盖。
- **跨对话上下文隔离**：即使同一个 `Codex-主力开发` 同时存在于“对话 A”和“对话 B”（即便两个对话绑定同一项目目录），系统严格按 `(chat_id, agent_profile_id)` 维护各自的底层会话与增量游标，绝不串上下文。
- **同项目产物共享**：当“对话 A”和“对话 B”绑定到同一个 `project_id`（同一本地工作区路径）时，两边的对话流依然完全隔离，但右侧面板均展示该项目的 **项目产物库（Project Artifact Library）**，支持用户一键引用或让 Agent 读取同项目下其他对话产出的文档/Diff 卡片。

---

### 4.3 权限分级矩阵与有效权限计算

每个 `AgentProfile` 独立拥有两项权限配置：
1. **四档执行权限（`permission_tier`）**：
   - `read_only`：只读（允许读文件、搜索、思考；禁止写文件、禁止执行改状态的 Shell 命令；纯 Chat 固定为此档）。
   - `ask_all_writes`：写文件与执行命令全审（每次文件修改或命令执行均弹出聊天审批卡片）。
   - `ask_high_risk`：仅高危操作需审（普通文件读写/常规单测放行，删除文件、网络外发、破坏性命令如 `rm -rf` / `git reset --hard` 弹窗审批）。
   - `full_auto`：完全权限自动放行（该 Agent 实例拥有完全修改与执行权，不拦截常规及命令操作，仅保留全局急停与 `maxHops` 保护）。
2. **独立交接审核开关（`handoff_requires_approval`）**：
   - `false`：该 Agent 调用 `handoff_task` 把成果交给下一个 Agent 时自动流转（附带交接卡片通知用户）。
   - `true`：该 Agent 发起交接前，先在聊天框生成“待审核交接单卡片”，等用户点击批准（或微调 Prompt）后再唤醒目标 Agent。

**群聊/对话级安全收紧公式（仅收紧、不放宽）：**
每个对话可配置 `permission_ceiling`（默认 `full_auto`，不限制成员自身权限）。实际生效权限计算如下：

$$\text{effective\_tier} = \min(\text{agent.permission\_tier},\ \text{chat.permission\_ceiling})$$

> **示例**：`Codex-主力开发` 本身是 `full_auto`，在普通开发群里可以放手全自动修改；如果把它拉进一个重要生产配置仓库群，只需把该群的 `permission_ceiling` 设为 `ask_all_writes`，它在该群内就会自动降级为每次写文件都弹窗审核，而离开该群后依然保持 `full_auto`。

| `effective_tier` | `agy` CLI 映射 | `codex` CLI 映射 | `claude` CLI 映射 | Daemon 审批网关行为 |
| :--- | :--- | :--- | :--- | :--- |
| `read_only` | `--sandbox` + 只读策略拦截 | `read-only` sandbox | 禁用 Edit/Write/Bash 或全拒写入 | 任何写操作/非只读命令直接拦截或拒绝 |
| `ask_all_writes` | ACP 权限回调桥接 | `on-request` 审批模式 | `default` 交互审批桥接 | 所有文件写入与命令执行全部挂起等前端卡片确认 |
| `ask_high_risk` | ACP + 风险命令规则引擎 | workspace-write + 高危命令拦截 | 自动放行安全工具 + 高危命令拦截 | 低风险放行，命中高危规则表弹出审批卡片 |
| `full_auto` | `--dangerously-skip-permissions` / auto | `danger-full-access` / never ask | 跳过工具权限确认 | 全部自动放行（仍受 `maxHops` 与全局急停约束） |

---

### 4.4 跨 Agent 交接协议与群聊编排

1. **内置协同 MCP（`agent-hub-mcp`）**：
   Daemon 启动时挂载本地 MCP 服务并注入到各 CLI Agent 中，暴露以下工具：
   - `list_chat_members()`：获取当前会话内所有 Agent/Chat 联系人及其专长描述。
   - `handoff_task(to_agent_id, summary, artifact_ids, next_prompt)`：将阶段成果正式交接给指定目标 Agent。
   - `post_message(content, artifact_ids?)`：向当前对话补充中间结果。
   - `list_project_artifacts(filter?)` / `read_artifact(artifact_id)`：读取同项目产物库中的共享产物。

2. **两种群聊协作模式（群聊设置可一键切换）**：
   - **默认模式（`@提及` + MCP + 链式指令）**：
     - 在群里发消息只有被 `@` 的成员会响应，避免全员抢答。
     - 支持输入框链式编排：`@Gemini 先对比两种缓存方案 -> @Antigravity 按推荐方案重构 cache.ts`。
     - 任意消息气泡支持“一键转发 / 转交给指定 Agent”。
   - **群主自动调度模式（`orchestrator_agent_id` 非空时激活）**：
     - 用户直接在群里发需求，不需手动 `@`；由指定的“群主 Agent”拆解任务并依次调用 `handoff_task` 指派给其他成员执行与验收。

3. **上下文防膨胀与防死循环**：
   - **三层消息结构**：原始工具调用日志折叠存储于单条消息详情中；群聊主线只广播精简文本结论与产物卡片引用；每个成员按 `last_seen_message_id` 增量读取群消息。
   - **循环与并发控制**：每次用户发起任务生成唯一 `run_id`，`hop_index` 达到 `maxHops`（默认 `5`）自动暂停等待人工确认；顶部常驻 **急停（Abort All）** 按钮；同项目多 Agent 默认启用目录串行写锁，开启并发模式时自动分配临时 **Git Worktree**。

---

### 4.5 插件体系设计（Agent 能力插件 + 平台扩展插件）

系统提供双层插件体系，既支持按 Agent 实例精细挂载工具与技能，也支持扩展 WeAgent 平台本身的能力：

1. **两类插件分工**：
   - **Agent 能力插件（`scope = agent_capability`）**：
     - `mcp_server`：标准 MCP 工具服务（stdio / Streamable HTTP），不仅可挂给 `agy` / `codex` / `claude`，也可通过 Function Calling 桥接给纯 Chat（Gemini / OpenAI 兼容模型）。
     - `skill`：通用 Markdown Skill 技能包（`SKILL.md` 及关联引用文件），在会话注入时按需装配到提示词或工作目录技能根路径。
     - `native_bridge`：桥接查看/启停本机已有引擎原生插件（如 `agy plugin`）。
   - **平台扩展插件（`scope = platform_extension`）**：
     - `adapter_ext`：扩展新的 Agent 引擎适配器或实验性桌面/浏览器桥接器。
     - `ui_card_ext`：自定义消息流交互卡片渲染器（如代码预览、测试报告、工单卡片）。
     - `hook_ext`：平台生命周期钩子与外部 Webhook（任务完成通知、审批拦截外部推送等）。

2. **动态隔离注入与生效优先级（不污染全局配置）**：
   - **生效链**：`AgentProfile 默认绑定列表（agent_plugin_bindings）` $\rightarrow$ 叠加 `chat_members.plugin_overrides_json` 会话级临时增删。
   - **隔离运行**：Daemon 在启动当前 `(chat_id, agent_profile_id)` 底层进程时，在应用私有临时目录动态合成隔离的 MCP 配置与 Skill 注入段，通过会话级 CLI 参数（如 `--mcp-config` / `--settings`）传入，**绝不改写本机全局 `~/.gemini`、`~/.claude` 等配置**。对于少数底层不支持会话级覆盖的原生全局插件，UI 中明确标注“全局生效”。

3. **多渠道安装与权限联动**：
   - **安装来源**：支持一键扫描导入本机已有 `agy` / `claude` / `codex` 的 MCP 与 Skill 配置、本地目录/JSON 表单直填，以及通过 Git 仓库 / NPM 包安装。
   - **权限网关联动**：所有插件工具调用统一经过 `ApprovalGate`，先遵循会话有效权限上限 `effective_tier = min(agent.permission_tier, chat.permission_ceiling)`，再结合单插件独立信任策略 `trust_policy`：
     - `inherit`：跟随当前 Agent 生效的 `effective_tier` 规则判定；
     - `always_allow`：信任该插件工具并自动放行（但当会话或 Agent 处于 `read_only` 时，写操作仍受只读上限拦截）；
     - `always_ask`：无论 Agent 是否处于 `full_auto`，每次调用该插件均弹出微信风格审批卡片。

---

## 5. 推荐项目目录结构（TypeScript Monorepo）

```text
/Users/yuling/code/agents/
├── PROJECT_PLAN.md                 # 本规划文档
├── package.json
├── pnpm-workspace.yaml
├── turbo.json
├── apps/
│   ├── desktop/                    # Electron 桌面壳（轻量原生容器）
│   │   ├── src/
│   │   │   ├── main.ts             # 窗口管理、托管拉起 Daemon、safeStorage 密钥桥
│   │   │   ├── tray.ts             # macOS 菜单栏托盘、未读角标
│   │   │   ├── notifications.ts    # 任务完成 / 待审批系统通知
│   │   │   └── preload.ts          # 选目录、打开 Finder/IDE 安全 IPC
│   │   └── electron-builder.yml
│   │
│   ├── web/                        # 类微信前端界面（React + Vite + Tailwind + Zustand）
│   │   └── src/
│   │       ├── features/
│   │       │   ├── sidebar/        # 左栏：单聊/群聊列表、运行动效、未读红点、置顶
│   │       │   ├── contacts/       # 通讯录：创建/管理多实例 Agent Profile 与独立权限
│   │       │   ├── chat/           # 中栏：消息流、@补全、链式输入 A -> B、转发/引用
│   │       │   ├── cards/          # 审批卡片、交接单卡片、折叠工具日志、Git Diff 视图
│   │       │   ├── workspace/      # 右栏：绑定目录文件树、同项目共享产物库、Worktree
│   │       │   ├── plugins/        # 插件中心：能力插件库、本机一键导入、平台扩展管理与启停
│   │       │   ├── group-settings/ # 群成员、权限上限、群主开关、最大接力轮次
│   │       │   └── onboarding/     # 本机 CLI 与订阅登录态体检向导
│   │       └── stores/             # WebSocket 实时事件同步与状态管理
│   │
│   └── daemon/                     # 独立本地核心引擎（Fastify + WebSocket）
│       └── src/
│           ├── server.ts           # REST API + WS 实时通道
│           ├── runtime/            # 子进程生命周期池、孤儿进程清理、急停控制器
│           └── routes/             # agents / projects / chats / messages / approvals / artifacts / plugins
│
└── packages/
    ├── shared/                     # 前后端与适配器共享强类型契约
    │   └── src/
    │       ├── events.ts           # UnifiedEvent 统一流式事件定义
    │       ├── permissions.ts      # 权限枚举、降级计算 min(agent, ceiling) 与风险规则
    │       ├── plugins.ts          # PluginManifest / AgentPluginBinding / PlatformExtensionAPI 类型
    │       ├── models.ts           # Project / AgentProfile / Chat / Handoff / Artifact 类型
    │       └── protocol.ts         # REST & WebSocket DTO
    │
    ├── adapters/                   # 插件化 Agent & Chat 适配器层
    │   └── src/
    │       ├── base.ts             # AgentAdapter 抽象契约（start/send/abort/approve/healthCheck）
    │       ├── registry.ts         # 适配器注册表与 CLI 探测器
    │       ├── antigravity/        # agy ACP / stream-json 适配器
    │       ├── codex/              # Codex CLI 适配器
    │       ├── claude/             # Claude Code CLI 适配器
    │       ├── gemini/             # Gemini API + Gemini CLI 适配器
    │       ├── openai-compat/      # 通用 OpenAI 兼容 Chat 适配器
    │       └── bridge-ext/         # 预留：未来实验性 GUI/浏览器桥接扩展口
    │
    ├── orchestrator/               # 编排与交接核心
    │   └── src/
    │       ├── router.ts           # 单聊 / @提及 / 链式语法 / 群主自动调度分发
    │       ├── handoff.ts          # 交接单状态机与 maxHops 防循环
    │       ├── context-builder.ts  # 增量上下文裁剪与产物引用注入
    │       ├── approval-gate.ts    # 权限计算、高危规则判定与挂起审批队列
    │       └── worktree.ts         # 目录写锁与 Git Worktree 并发隔离/合并
    │
    ├── mcp-hub/                    # 内置本地 MCP Server
    │   └── src/
    │       ├── server.ts           # Streamable HTTP / stdio MCP 服务端
    │       └── tools.ts            # list_chat_members / handoff_task / read_artifact 等工具
    │
    ├── plugin-host/                # 插件宿主与动态隔离注入引擎
    │   └── src/
    │       ├── manifest.ts         # 插件清单解析、版本与权限声明安全校验
    │       ├── injector.ts         # 按 (chat_id, agent_profile_id) 动态合成 MCP/Skill 配置
    │       ├── importer.ts         # 扫描导入本机 agy / claude / codex 已有插件与技能
    │       └── platform-host.ts    # 平台扩展插件加载器（自定义适配器、UI 卡片、生命周期钩子）
    │
    └── storage/                    # 本地持久化（SQLite WAL + Drizzle ORM）
        └── src/
            ├── schema.ts           # 9 张核心表结构
            ├── migrations/         # 数据库版本迁移
            └── repositories/       # 数据访问层
```

---

## 6. 核心数据模型设计（SQLite + Drizzle ORM）

1. **`projects`（项目工作区）**
   - `id`, `name`, `root_path`（唯一本地目录路径）, `is_git_repo`, `created_at`
2. **`agent_profiles`（独立联系人实例）**
   - `id`, `name`, `avatar`, `kind` (`agent` | `chat`), `provider_type` (`antigravity` | `codex` | `claude` | `gemini` | `openai_compat`)
   - `model_id`, `system_prompt`, `permission_tier` (`read_only` | `ask_all_writes` | `ask_high_risk` | `full_auto`)
   - `handoff_requires_approval` (boolean), `config_json`（CLI 路径、baseURL、API Key 引用 ID 等）, `created_at`
3. **`chats`（单聊 / 群聊会话）**
   - `id`, `type` (`direct` | `group`), `title`, `project_id`（可空，关联本地项目）, `permission_ceiling`（默认 `full_auto`）
   - `orchestrator_agent_id`（为空走默认 `@`+MCP 模式，非空则开启群主自动调度）
   - `max_hops`（默认 `5`）, `concurrency_mode` (`serial_lock` | `git_worktree`), `pinned`, `unread_count`, `updated_at`
4. **`chat_members`（会话成员与独立上下文游标）**
   - `chat_id`, `agent_profile_id`, `external_session_id`（严格按 `(chat_id, agent_profile_id)` 隔离的底层会话 ID）
   - `last_seen_message_id`, `worktree_path`（可选，并发分支目录）, `plugin_overrides_json`（会话内针对该成员临时启用/禁用的插件覆写）, `joined_at`
   - 联合唯一键：`(chat_id, agent_profile_id)`
5. **`messages`（消息流）**
   - `id`, `chat_id`, `sender_type` (`user` | `agent` | `system`), `sender_agent_id`, `reply_to_id`, `run_id`
   - `blocks_json`（结构化块：`text` / `thinking` / `tool_call` / `approval_card` / `handoff_card` / `artifact_ref`）
   - `status` (`streaming` | `done` | `aborted` | `error`), `created_at`
6. **`handoffs`（跨 Agent 交接单）**
   - `id`, `run_id`, `source_chat_id`, `target_chat_id`, `from_agent_id`, `to_agent_id`, `hop_index`
   - `summary`, `prompt`, `artifact_ids_json`, `status` (`pending_approval` | `running` | `completed` | `rejected` | `aborted`), `created_at`
7. **`artifacts`（项目共享产物库）**
   - `id`, `project_id`（关联项目实现同项目多对话共享）, `source_chat_id`, `creator_agent_id`
   - `type` (`markdown_doc` | `file_list` | `git_diff` | `quote`), `title`, `payload_json`, `visibility` (`project` | `chat_only`), `created_at`
8. **`plugins`（插件注册表：能力插件 + 平台扩展插件）**
   - `id`, `name`, `version`, `scope` (`agent_capability` | `platform_extension`)
   - `kind` (`mcp_server` | `skill` | `native_bridge` | `adapter_ext` | `ui_card_ext` | `hook_ext`)
   - `source_type` (`local_dir` | `json_form` | `imported` | `git` | `npm`), `source_uri`, `manifest_json`, `enabled`, `secret_refs_json`, `created_at`
9. **`agent_plugin_bindings`（Agent 实例插件挂载关系）**
   - `agent_profile_id`, `plugin_id`, `enabled` (boolean), `trust_policy` (`inherit` | `always_allow` | `always_ask`)
   - `config_override_json`, `updated_at`
   - 联合主键：`(agent_profile_id, plugin_id)`

---

## 7. 分阶段实施目标与验收清单

### Phase 0：环境准备与 Monorepo 脚手架（已完成 `rb-001`）
**阶段目标**：搭建可编译、可启动、前后端类型共享的工程骨架与数据库基线。

- **关键交付项**：
  - [x] 安装 `pnpm`，初始化 `pnpm-workspace.yaml` 与 `turbo.json`
  - [x] 建立 `packages/shared`，定义 `UnifiedEvent`、权限枚举、`plugins.ts` 契约、DTO 与核心模型类型
  - [x] 建立 `packages/storage`，完成 SQLite (WAL) + Drizzle 9 张表 Schema（含 `plugins` 与 `agent_plugin_bindings`）与初始迁移脚本
  - [x] 搭建 `apps/daemon`（Fastify + WebSocket 健康检查与基础 CRUD 路由）
  - [x] 搭建 `apps/web`（React + Vite + Tailwind 类微信三栏布局静态骨架）与 `apps/desktop`（Electron 拉起并托管本地 Daemon）
- **验收标准（Acceptance Criteria）**：
  - 执行一键开发启动命令后，Electron 窗口正常弹出，状态栏显示本地 Daemon 已连接且 WebSocket 心跳正常；SQLite 自动建表成功。

---

### Phase 1：MVP 闭环 — 类微信界面 + 双层实例模型 + 首批双通道接入（已完成 `rb-001` ~ `rb-007`）
**阶段目标**：跑通“多窗口并行对话 + 同一引擎多实例隔离 + 本地 AI 软件免密扫描接入 + 同项目产物共享”。

- **关键交付项**：
  - [x] **通讯录与多实例创建**：支持基于 `Antigravity`、`WorkBuddy`、`DeepSeek Harness`、`Doubao CLI`、`Claude`、`Codex`、`Gemini`、`OpenAI 兼容 Chat` 创建多个不同名字/人设/权限的 `AgentProfile`；支持本机 AI 软件自动扫描发现与免密一键添加、分离的模型选择器与推理强度选择器
  - [x] **适配器接入（第一批）**：实现 `Antigravity`（`agy acp` / `stream-json`）、`WorkBuddy CLI`、`DeepSeek Harness`、`Doubao CLI`、`Gemini`、`OpenAI 兼容 Chat` 与桌面桥接适配器，完成 `UnifiedEvent` 流式输出归一化
  - [x] **类微信单聊与群聊**：左栏未读角标与按需「正在思考...」动态提示；中栏流式气泡、思考过程与工具调用折叠卡片；支持群聊 `@提及` 补全、顺序多 `@` 接力与前序上下文精准传递
  - [x] **双维隔离验证**：同一 `AgentProfile` 在两个绑定不同或相同目录的对话中各自保留独立 `external_session_id`；同群内可拉入两个不同人设的同源实例
  - [x] **项目目录绑定与共享产物库**：对话绑定本地 `project_id`，右栏展示当前项目目录与跨对话共享的 `Project Artifact Library`；消息气泡支持“一键引用/转发给指定 Agent”
  - [x] **插件注入基础能力（第一批）**：上线 `packages/plugin-host` 基础实现，支持通过 JSON 表单/本地目录添加插件及一键导入本机 `agy` MCP/Skills；支持按 `AgentProfile` 勾选增删并在启动时动态隔离注入，且支持单会话内临时开关覆写
- **验收标准（Acceptance Criteria）**：
  1. 在界面中同时创建两个对话并分别向不同 Agent 发送任务，两者后台并发流式返回且切换会话无卡顿、上下文不串台；
  2. 在单聊向 `Gemini` 提问后，一键将其回答转发给 `Antigravity` 并在本地绑定项目目录中成功执行代码修改；
  3. 两个绑定同一项目的对话，能够在右侧面板看到并引用对方生成的产物卡片；
  4. 同源两个 `Antigravity` 实例挂载不同插件后在同一项目/群聊运行互不干扰，且本机全局 CLI 配置文件保持未被污染。

---

### Phase 2：跨 Agent 自动交接 + 独立权限审批 + 全量 V1 适配器 + 自主按需挂载（已完成 `rb-008` ~ `rb-011`）
**阶段目标**：实现“A 做完自动交给 B”、全 V1 引擎接入、细粒度独立权限审批闭环，以及 Agent 按需自主挂载能力。

- **关键交付项**：
  - [x] **内置 `agent-hub-mcp`**：Daemon 内置 `@weagent/mcp-hub` 服务端并在启动 `agy` / `codex` / `claude` / `workbuddy` / `Pure Chat` 时按需注入，提供成员查询、结构化交接、读取项目产物与按需自主挂载工具
  - [x] **跨 Agent 自动交接与链式语法**：支持 `handoff_task` 状态机、结构化 `HandoffCard` 审批与改写下棒指令、链式语法（`@A ... -> @B ...`）、`maxHops` 群聊设置与顶栏“急停”按钮
  - [x] **独立权限与审批网关**：落地上线四档 `permission_tier`、独立 `handoff_requires_approval` 开关、对话 `permission_ceiling` 收紧计算；需审操作在聊天流生成“拒绝 / 本会话始终允许 / 允许执行”交互卡片，并具备 10 分钟超时自动释放项目写锁与 MCP 客户端 45 秒临界提醒
  - [x] **插件审批代理网关与纯 Chat MCP 桥接**：上线 `/mcp/proxy/:pluginId` 网关与连接池复用（`McpClientPool`），打通单插件 `inherit` / `always_allow` / `always_ask` 实时拦截；支持 `agy` / `Claude Code` / `Codex` / `WorkBuddy` / `~/.agents/skills` 一键只读导入与 Pure Chat（OpenAI 兼容）多轮原生 Function Calling 闭环
  - [x] **自主按需挂载与职业人设预设**：支持手动预设与 Agent 按需自主挂载并行（Skill 免审批即刻生效、MCP 挂载审批确认后当回合直接可用）；通讯录新建默认不附带 System Prompt，开启后支持 6 类内置职业卡片快速选配
  - [x] **补齐 V1 剩余适配器与稳定加固**：完善 `Codex CLI`、`Claude Code CLI` 隔离注入与进程组树级清理、有状态会话目录去重及环境变量体检
- **验收标准（Acceptance Criteria）**：
  1. 群内存在 `Codex-开发 [full_auto]` 与 `Antigravity-审查 [ask_all_writes]`：下达任务让 Codex 完成后交给 Antigravity，Codex 自动改文件不弹窗，交接至 Antigravity 后在其执行修改时弹出审批卡片，点击批准后继续完成任务；
  2. 为 Agent 挂载一个标记为 `always_ask` 的 MCP 插件，在调用该插件时正确拦截并弹出审批卡片，放行后完成调用；支持点击「本会话始终允许」减少重复确认，未处理审批超时后自动释放写锁；
  3. 执行超过 `maxHops` 的循环交接时自动挂起暂停；点击顶部“急停”按钮能在 1 秒内终止活跃进程组。

#### Phase 2 手动实测验收清单（6 项核对表）
> 后端与编排自动化 E2E 用例已全部通过，实机人工完成以下 6 项核对即可正式收口进入 Phase 3：

- [ ] **1. 多引擎真实接入 + 职业人设默认不干扰**：通讯录新建任意引擎默认不附带 System Prompt、回答保持原生风格；开启职业人设并选择预设（如「代码工程师」）后生效；聊天下方支持独立切换模型与推理强度。
- [ ] **2. 跨 Agent 自动交接 + `HandoffCard` 审批与改写**：打开发送方「交接前需人工审核」后，交接前出现黄色审批卡片且接收方暂不启动；支持修改下棒指令后「确认并交接」或「拒绝交接」。
- [ ] **3. `maxHops` 防死循环 + 顶栏「急停」**：群聊右侧将 `maxHops` 设为 `2` 或 `3` 后自动接力达上限时停下并提示；长任务进行中点击顶栏红色「急停」按钮 1–2 秒内终止且无残留进程。
- [ ] **4. 多客户端插件导入 + `always_ask` 倒计时与「本会话始终允许」**：插件中心「一键导入本机插件/Skills」只读导入且不污染原配置；设为 `always_ask` 的 MCP 拒绝后不执行，待批时显示倒计时（超 45s 给出临界提醒），点「本会话始终允许」后同会话后续免弹窗。
- [ ] **5. Agent 按需自主挂载 Skill / MCP**：单聊/群聊下未预绑定的 Skill 可免审批自主挂载并生效，MCP 申请弹出紫色审批卡且放行后当回合可用；右侧栏区分 `手动预设` 与 `会话临时/自主` 并支持一键「存为默认」。
- [ ] **6. Pure Chat 原生 MCP 工具调用闭环**：OpenAI 兼容（DeepSeek / Ollama / 方舟 / GPT）联系人调用内置 `agent-hub` 或外部 MCP 工具时，气泡展示 `ToolCallCard` 并自动综合工具返回给出最终回答。

---

### Phase 3：桌面原生体验 -> 并发 Worktree -> 群主调度 -> 平台扩展（建议推进顺序）
**阶段目标**：按“体感优先级最高、改动耦合最小”的顺序逐项推进，先解决多任务日常提醒与审批响应，再放开高并发代码协同与生态扩展。

- **建议实施顺序（5 步走）**：
  1. [ ] **Step 1：macOS 桌面原生体验与主动提醒（最优先）**
     - Electron 菜单栏托盘常驻、Dock/托盘未读数同步、全局呼出快捷键
     - 任务完成 / **待审批卡片到达** 时推送 macOS 原生系统通知（点击直达对应会话），直接降低审批等待超时率
  2. [ ] **Step 2：Git Worktree 并发隔离与 Diff 对比卡片**
     - 将同项目当前“串行目录写锁”升级为 `git worktree` 并发模式，让多 Agent 并发写代码互不覆盖
     - 产物库新增可视化 `Git Diff` 卡片，支持按文件审查差异并一键合并回主分支或一键丢弃
  3. [ ] **Step 3：群主自动调度开关（`orchestrator_agent_id`）**
     - 在现有 `agent-hub` + `handoff_task` + `maxHops` 基础上增加群主统筹角色：收到复合需求后无需人工逐条 `@`，由群主自动拆解子任务、串/并行分派给成员并在 Worktree 上汇总结算
     - 建议默认配合“分派前/交付前人工审批”开关使用，防止多 Agent 无约束发散
  4. [ ] **Step 4：平台扩展插件宿主（Platform Extension Host）**
     - 支持通过本地目录 / Git / NPM 安装平台扩展插件（自定义 Agent 适配器、UI 消息卡片、Webhook 生命周期钩子）
     - 配套 `manifest` 权限声明校验与用户显式授权弹窗，确保未授权脚本不执行
  5. [ ] **Step 5：可选局域网 / Tailscale 安全访问**
     - Daemon 支持 Bearer Token 鉴权、局域网/Tailscale Web 访问开关与操作审计，便于在手机或副屏远程处理聊天与审批
- **验收标准（Acceptance Criteria）**：
  1. 桌面挂在后台时收到审批卡或长任务完成信号能触发系统通知并点击跳转定位；
  2. 两个 `full_auto` Agent 在同一 Git 仓库并发改代码时通过独立 Worktree 互不覆盖，完成后可通过 Diff 卡片清晰预览并合并；
  3. 开启“群主自动调度”的群聊收到复合需求后，无需人工逐条 `@`，能自主完成多角色分工、产物汇总与交付；
  4. 安装一个示例平台扩展插件（如自定义消息卡片或完成通知 Webhook Hook）并启用后，可在对话流程中正常触发并渲染生效。

---

### 7.1 后续可选拓展功能池（Post-Phase 3 Backlog）
> 以下能力可随时作为独立增强项穿插或延后纳入迭代：

- [ ] **任务模板 / 预设工作流**：将“需求拆解 -> 代码实现 -> 审查验证 -> 测试回归”保存为群聊工作流模板，一键复用
- [ ] **定时与文件变更自动触发**：支持 Cron 定时巡检（如每日代码变更汇总）及监听项目文件改动自动唤醒指定审查 Agent
- [ ] **跨会话长期记忆（Project / Agent Memory）**：为每个项目与联系人沉淀代码约定、历史踩坑与用户偏好，经 MCP 按需读写
- [ ] **成本、耗时与额度统计面板**：统计每轮回复耗时、工具调用次数与 Pure Chat Token 消耗，并在 CLI 订阅额度临近上限时预警
- [ ] **自定义职业预设与提示词市场**：在内置 6 个职业人设基础上，支持新增、编辑、导入导出个人常用职业模板
- [ ] **前端按需懒加载与 E2E 冒烟覆盖**：拆分 Markdown 渲染与大视图分包体积（消除构建体积警告），补充 Playwright 核心交互冒烟测试

---

## 8. 关键工程风险与避坑清单

1. **子进程泄漏与孤儿进程**：CLI Agent 常派生子进程（测试、dev server）。Daemon 需使用进程组（`detached` + 进程组 kill）并在 Daemon 退出或触发急停时清理整棵进程树。
2. **敏感凭据安全**：API Key 严禁明文存入 SQLite，统一通过 Electron `safeStorage`（底层调用 macOS Keychain）加密后保存引用句柄。
3. **CLI 版本升级导致的协议漂移**：各适配器在 `packages/adapters` 内做严格的反腐层（Anti-Corruption Layer）和协议版本探测，避免 CLI 输出格式微调冲击上层 UI 与编排逻辑。
4. **审批挂起超时与断线恢复**：若 Daemon 重启或连接断开，处于 `pending_approval` 的旧任务启动时应自动置为 `aborted` 并留存系统提示卡片，防止界面出现永远点不动的僵尸审批卡。
5. **订阅登录态过期识别**：当 `agy` / `codex` / `claude` 因订阅登录过期返回鉴权错误时，Adapter 需识别常见错误特征并转化为清晰的“去终端登录 / 重新授权”操作卡片，而非抛出晦涩原始报错。
6. **插件配置隔离与平台扩展安全**：动态注入生成的临时 MCP/Skill 配置文件统一落在应用私有临时目录并在进程退出后回收，不篡改用户本机全局配置文件；平台级扩展插件加载前必须经过 `manifest` 权限声明校验与用户显式授权，防止未受控脚本执行。
