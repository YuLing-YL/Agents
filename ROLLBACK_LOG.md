# WeAgent 回滚与变更记录 (Rollback Log)

本文件记录 `/Users/yuling/code/Agents` 仓库每次代码修改对应的 **Git 回滚编号（Tag）**、**不可变 Commit Hash**、**变更内容** 以及 **远端同步状态**。

---

## 使用说明 / 回滚方法

1. **仅查看某次版本的代码状态（临时只读检出，不修改分支）**：
   ```bash
   git checkout <commit或tag>
   # 查看完成后回到 main 分支：
   git checkout main
   ```

2. **强制将当前 `main` 分支直接回退到某个指定版本（会丢弃该版本之后的提交）**：
   ```bash
   git reset --hard <commit或tag>
   ```

3. **安全撤销某个版本之后的改动（保留 Git 历史记录，推荐用于团队协作）**：
   ```bash
   git revert --no-commit <commit或tag>..HEAD
   git commit -m "revert: rollback to <commit或tag>"
   ```

---

## 记录规范

每次在本窗口完成代码修改并验证通过后，按以下固定顺序执行：
1. 先提交本次代码改动：`git add -A && git commit -m "<描述>"`，并打上顺序回滚标签（`rb-001`、`rb-002`……）。
2. 记录该代码提交的**不可变 Commit Hash** 与变更摘要，追加写入本文件（绝不在记录后再 `git commit --amend`，以免 Hash 失效）。
3. 提交本文件更新：`git add ROLLBACK_LOG.md && git commit -m "docs: update ROLLBACK_LOG.md for rb-XXX (<hash>)"`。
4. 若仓库已配置 `origin` 远端，则自动执行 `git push && git push --tags`。

---

## 回滚记录总览表

| 回滚编号 (Tag) | Git Commit (短 / 全) | 提交时间 | 修改摘要 | 远端同步状态 |
| --- | --- | --- | --- | --- |
| `rb-001` | `33fbe06` (`33fbe061ff343b8f5e67c1d8e2c88baf2d959db1`) | 2026-12-13 03:34:53 -0800 | Phase 0 + Phase 1 MVP 架构、本机 AI 软件扫描与免密接入、统一动态模型选择器、后台免密 Gemini 与默认静默引擎收敛 | 已推送至 `origin` |
| `rb-002` | `f163d8b` (`f163d8bf0067bd74202b08666950f8d13c5b31ed`) | 2026-12-13 03:47:10 -0800 | 拆分「选择模型」与「推理强度」独立按键（通讯录默认值 + 聊天框按会话覆写），支持全引擎推理强度透传与动态能力联动 | 已推送至 `origin` |
| `rb-003` | `b6ef4a9` (`b6ef4a9115f0ea905884ade975154cd41f05c9fd`) | 2026-12-13 04:13:59 -0800 | 修复 DeepSeek Harness 临时 patch 缺少必填 `provider` 启动失败问题并补齐可选 `DEEPSEEK_API_KEY` 入口；为 WorkBuddy CLI 显式注入 `CODEBUDDY_CONFIG_DIR` 与 `/login` 引导 | 已推送至 `origin` |
| `rb-004` | `f395264` (`f39526491e2d65d1cbbbc147ef67cb53369d4c5d`) | 2026-12-13 04:31:52 -0800 | 修正 WorkBuddy CLI 优先探测独立版 `codebuddy`、移除强制覆盖 `CODEBUDDY_CONFIG_DIR` 的问题，并给出官方 `@tencent-ai/codebuddy-code` 一键登录引导 | 已推送至 `origin` |
| `rb-005` | `f92ba57` (`f92ba57d05076d6a58c964ac0417006465fa3d75`) | 2026-12-13 04:53:27 -0800 | 将 `GET /api/health` 改为非阻塞缓存模式防止探活超时，优化前端首屏启动链路并新增 `Failed to fetch` 中文提示与 Daemon 断线重连横幅 | 已推送至 `origin` |
| `rb-006` | `06295d2` (`06295d212fab79340f2a4c1140a290db55478456`) | 2026-12-13 05:04:27 -0800 | 修复群聊多 `@` 顺序接力与并发竞争错乱、精准传递前一棒真实回复上下文（含首次 CLI 会话）、新增群聊成员 `@` 自动接力与 `maxHops` 防循环保护及按需「正在思考...」动态显示 | 已推送至 `origin` |
| `rb-007` | `e3f9c4c` (`e3f9c4c5f2f211c40b607f0927b615ff8bac05a2`) | 2026-12-13 05:19:42 -0800 | Phase 2 前结构梳理与死代码清理：移除废弃路由/状态与死分支、合并 Daemon 校验 Schema、拆分 `ContactsView` 子组件、修正种子数据与 `gemini` CLI 发现文案 | 已推送至 `origin` |
| `rb-008` | `726e57a` (`726e57a43b7ff9ab9f24de54a5c14684c0a957d0`) | 2026-12-13 05:28:53 -0800 | Phase 2A：内置 `agent-hub-mcp` Hub 服务、`HandoffGate` 结构化交接审批卡、Claude/Codex 按会话 MCP 注入、群聊顶部急停与 `maxHops` 设置 | 已推送至 `origin` |
| `rb-009` | `f90dc76` (`f90dc7691a3370812b293415895fd4ef2906e612`) | 2026-12-13 05:37:00 -0800 | Phase 2B：内置 MCP 审批代理网关（`always_ask` 全覆盖）、Pure Chat 原生 MCP Function Calling 闭环、多客户端本机插件与 Skills 一键只读导入 | 已推送至 `origin` |
| `rb-010` | `9c08d68` (`9c08d6894b67201fb093ce26cc40930f2bb8f2f5`) | 2026-12-13 05:46:53 -0800 | Agent 按需自主挂载 Skill/MCP 插件（与手动预设并行）+ 通讯录 System Prompt 默认关闭与职业卡片预设 | 已推送至 `origin` |
| `rb-011` | `603e47f` (`603e47f84c1e6faaadffdaa161061670712b2a97`) | 2026-12-13 05:56:07 -0800 | 稳定性加固 + 体验打磨 + 路线图更新：审批超时自动释放写锁、MCP 45 秒提醒与本会话放行、MCP 连接池与目录去重、进程树清理测试及 Phase 3 规划更新 | 已推送至 `origin` |
| `rb-012` | `1cdf5ad` (`1cdf5ade28c137584df770684832e3e9621fe8f8`) | 2026-12-13 17:16:12 -0800 | 完整适配本机官方豆包 CLI (`@bytedance/doubao-cli` v2.40)：动态拉取 18 个模型与推理强度、修复 `stream_event` / `[cli-chat]` 日志解析、支持 `-p -` 管道传参与四档权限映射 | 已推送至 `origin` |
| `rb-013` | `dac8a57` (`dac8a576176f169fdd787bb984be26e8ce96afd0`) | 2026-12-13 17:22:02 -0800 | 群聊成员动态增删（顶栏弹窗 + 右侧栏）与行内快捷创建新成员（创建群聊 / 群成员管理通用），并在 `PROJECT_PLAN.md` 写入 Phase 2 实测验收清单 | 已推送至 `origin` |
| `rb-014` | `539d7a0` (`539d7a0bf9e96d58bd88463bd2067189750930bd`) | 2026-12-13 17:28:44 -0800 | 加固 `pnpm dev` 热重载监听与简化 `dev:desktop` 构建链路 | 已推送至 `origin` |
| `rb-015` | `b827c94` (`b827c94cb8c5db04a97cd124fab8c1ffded177c3`) | 2026-12-13 18:38:01 -0800 | 项目切换自动重置成员外部会话、WorkBuddy/Claude 错误行解析与失效 `--resume` 自动恢复 | 已推送至 `origin` |
| `rb-016` | `52f4950` (`52f4950ed93ffee0f85f22a780421d42853aed88`) | 2026-12-13 18:54:36 -0800 | Daemon 防崩溃保护与日志轮转、Desktop Watchdog 自动拉起与托盘一键重启 | 已推送至 `origin` |
| `rb-017` | `c94e172` (`c94e1724b0f4d5af803c8228d817974484a96ff9`) | 2026-12-15 03:20:48 -0800 | Phase 2 验收收口：本机 CLI 登录态实时监控、Node 内置 `node:sqlite` 兼容降级、多适配器与豆包/Gemini 稳定性加固、群聊接力/并行/消息排队及 6 项手动验收全部完成 | 已推送至 `origin` |
| `rb-018` | `2b81b19` (`2b81b193cebfa429df7186a9a34faeb8de432ea1`) | 2026-12-15 03:26:34 -0800 | Phase 3 Step 1：macOS 托盘实时角标与动态菜单、Dock 角标/弹跳、全局呼出快捷键、待审批/任务完成系统通知点击直达与前端桌面提醒配置面板 | 已推送至 `origin` |
| `rb-019` | `0d25ebd` (`0d25ebd0d2ec6fde0e3c92ea4dd0e87a80d7242d`) | 2026-12-15 04:22:36 -0800 | 全面修复 6 项实测问题：WorkBuddy/豆包升级 ACP 双向审批与防空转、快捷键键盘录制与 macOS 系统冲突标红拦截、超时/僵尸审批自动清理、会话草稿持久化与富文本内联 `@` 胶囊编辑器 | 已推送至 `origin` |
| `rb-020` | `78cfabe` (`78cfabec63cae0c93c5ea223c427857f05fb4e8f`) | 2026-12-15 04:27:27 -0800 | 修复 `@提及` 补全弹窗在松开方向键时高亮索引被重置回第一项的问题 | 已推送至 `origin` |

---

## 详细变更记录

### `rb-001` — `33fbe06` (2026-12-13 03:34:53 -0800)

- **完整 Commit Hash**: `33fbe061ff343b8f5e67c1d8e2c88baf2d959db1`
- **快速回滚命令**:
  - 查看：`git checkout rb-001` 或 `git checkout 33fbe06`
  - 回退：`git reset --hard rb-001` 或 `git reset --hard 33fbe06`
- **提交范围**: 初始基线提交（120 个文件，`main` 分支）
- **变更内容摘要**:
  1. **Phase 0 + Phase 1 MVP Monorepo 基线架构（8 个包）**：
     - `@weagent/shared`：通用数据模型、权限矩阵、插件协议、事件与前后端通信协议类型。
     - `@weagent/storage`：SQLite WAL + Drizzle ORM（9 张核心表）、路径管理、基于 Keychain / AES-256-GCM 的 `SecretStore` 密钥存储及各实体 Repository。
     - `@weagent/plugin-host`：插件清单解析、导入、配置注入与平台宿主管理（严格不篡改外部工具如 `~/.gemini` 配置）。
     - `@weagent/adapters`：适配器基类、CLI 进程封装、注册中心与各引擎适配器。
     - `@weagent/orchestrator`：Worktree 隔离、审批门控（`ApprovalGate`）、外部交接门控（`ExternalHandoffGate`）、上下文构建、产物提取与路由编排。
     - `@weagent/daemon`：Fastify HTTP 服务与 WebSocket 实时事件推送（覆盖健康检查、项目、Agent、会话、消息、审批、产物、插件、发现接口）。
     - `@weagent/web`：React 19 + Vite 6 + Tailwind v4 + Zustand 类微信三栏桌面工作台界面（聊天、联系人、插件、项目、审批卡片、工具调用卡片、转发与工作区面板）。
     - `@weagent/desktop`：Electron 35 桌面壳（主进程、Preload、系统托盘与原生通知）。
  2. **本机 AI 软件扫描与免密接入**：
     - 新增本地 AI 环境扫描器（`GET /api/discovery`），严格采用“只扫描、不自动建联系人”原则，用户确认后通过预填表单创建。
     - 集成与适配 `DeepSeek Harness (dsh)`、`WorkBuddy` 原生 CLI（`codebuddy-lite-wb.mjs`）、`豆包官方 CLI (@bytedance/doubao-cli)`、`ChatGPT.app` 内置 `Codex CLI`、`Claude CLI`、`Gemini CLI`、`LM Studio`、`Ollama`，以及可选外部桌面桥接器（`desktop-bridge`）。
  3. **统一动态模型选择器与后台静默引擎收敛**：
     - 新增 `GET /api/providers/:providerType/models`，使各 Provider 均支持动态获取与选择模型。
     - 新增 `Gemini (后台免密)` 模式（复用已登录 `agy` 只读对话模式，后台执行无外部窗口弹出）。
     - 将默认“新建联系人”引擎选择器收敛为仅展示 100% 后台静默运行引擎；桌面弹窗桥接能力统一收纳于「+ 添加更多引擎 / API」入口。

---

### `rb-002` — `f163d8b` (2026-12-13 03:47:10 -0800)

- **完整 Commit Hash**: `f163d8bf0067bd74202b08666950f8d13c5b31ed`
- **快速回滚命令**:
  - 查看：`git checkout rb-002` 或 `git checkout f163d8b`
  - 回退：`git reset --hard rb-002` 或 `git reset --hard f163d8b`
- **提交范围**: 26 个文件修改/新增（`packages/shared`, `packages/storage`, `packages/adapters`, `packages/orchestrator`, `apps/daemon`, `apps/web`）
- **变更内容摘要**:
  1. **共享模型与推理强度合并/拆分工具（`@weagent/shared`）**：
     - 新增 `ReasoningEffort`（`default` / `minimal` / `low` / `medium` / `high` / `xhigh` / `max`）与 `MemberRuntimeOverrides`，扩展 `ProviderModelOption` 携带 `supportedEfforts`、`defaultEffort`、`effortVariantIds`。
     - 新增 `packages/shared/src/reasoning.ts`：`groupAntigravityModels()` 自动将 `agy` 带后缀变体合并为基础模型并提取支持档位；`splitModelAndEffort()`、`resolveAntigravityModelId()` 与 `reconcileEffortForModel()` 兼容旧版 ID 并自动联动可用档位。
  2. **按会话持久隔离覆写与全引擎透传（`@weagent/storage`, `@weagent/adapters`, `@weagent/orchestrator`, `@weagent/daemon`）**：
     - `chat_members` 表新增 `runtime_overrides_json` 列（含对存量 SQLite 数据库的 `PRAGMA table_info` 幂等迁移 `0002_member_runtime_overrides`）。
     - 新增 `PUT /api/chats/:id/members/:agentId/runtime-overrides` 接口，在 `ChatOrchestrator` 执行前合成仅作用于当前会话成员的有效 `modelId` 与 `reasoningEffort`，不改写通讯录默认配置。
     - 全量适配推理强度参数：`Antigravity` 自动拼接变体后缀、`Codex` 从 `~/.codex/models_cache.json` 读取支持档位并传 `-c model_reasoning_effort=...`、`WorkBuddy` 传 `--effort`、`DeepSeek Harness` 写入临时 patch `reasoningEffort`、`Claude` 传 `--effort`、`Gemini SDK` 传 `thinkingConfig.thinkingBudget`、`OpenAI 兼容` 传 `reasoning_effort`。
  3. **前端双按键完全分离（`@weagent/web`）**：
     - 通讯录编辑器（`ContactsView`）将「选择模型」与「默认推理强度」拆分为两个独立控件，切换模型自动联动支持的强度档位，不支持的模型自动置灰提示。
     - 聊天输入框工具栏（`Composer`）新增两个独立按钮：「模型」与「推理强度」（多人群聊时含目标成员选择按钮），仅对当前会话成员持久生效并支持一键恢复默认。

---

### `rb-003` — `b6ef4a9` (2026-12-13 04:13:59 -0800)

- **完整 Commit Hash**: `b6ef4a9115f0ea905884ade975154cd41f05c9fd`
- **快速回滚命令**:
  - 查看：`git checkout rb-003` 或 `git checkout b6ef4a9`
  - 回退：`git reset --hard rb-003` 或 `git reset --hard b6ef4a9`
- **提交范围**: 5 个文件修改（`packages/adapters`, `apps/web`）
- **变更内容摘要**:
  1. **修复 DeepSeek Harness (`dsh`) 启动校验失败（`dsh-adapter.ts`, `discovery.ts`, `ContactsView.tsx`）**：
     - 修复 `tmpModelPatch` 未填写 `provider` 导致的 Cordis Schema 报错（`$.provider missing required value`）：新增 `resolveDshDefaultProvider()` 与 `buildDshModelPatchYaml()`，确保生成的 `agent-default-model` patch 始终同时包含 `provider`（默认 `deepseek-official`）与 `model`。
     - 将 `headless` 默认模型调整为 `deepseek-flash`，并改进 `MISSING_CREDENTIAL` / `ACCOUNT_SIGN_IN_REQUIRED` 错误提示。
     - 在通讯录 `deepseek_harness` 配置区块新增可选的 `DEEPSEEK_API_KEY` 密码输入框（通过 Keychain / SecretStore 加密存储，用于无桌面凭据时的 headless 执行）。
  2. **修复 WorkBuddy CLI 配置目录与授权引导（`workbuddy-adapter.ts`）**：
     - 新增 `buildWorkBuddyEnv()`，在启动 WorkBuddy CLI 时自动注入 `CODEBUDDY_CONFIG_DIR=$HOME/.workbuddy`。
     - 细化 `Authentication required` 错误引导，提供桌面端与 CLI 登录态分离说明及一步式 `/login` 终端授权命令。

---

### `rb-004` — `f395264` (2026-12-13 04:31:52 -0800)

- **完整 Commit Hash**: `f39526491e2d65d1cbbbc147ef67cb53369d4c5d`
- **快速回滚命令**:
  - 查看：`git checkout rb-004` 或 `git checkout f395264`
  - 回退：`git reset --hard rb-004` 或 `git reset --hard f395264`
- **提交范围**: 3 个文件修改（`packages/adapters`）
- **变更内容摘要**:
  1. **优先解析独立完整版 `codebuddy` CLI（`workbuddy-adapter.ts`, `discovery.ts`）**：
     - 发现 `WorkBuddy.app` 内置的 `codebuddy-lite-wb.mjs` 为仅支持 `-p` 的无交互（Headless-only）裁剪包，无法交互执行 `/login`。
     - 新增 `resolveWorkBuddyCliPath()` 并调整 `scanLocalAiSoftware()` 探测顺序，优先检测并使用独立版 `codebuddy` CLI，未安装时回退至 `codebuddy-lite-wb.mjs`。
  2. **保留默认 CLI 登录配置目录与更新引导文案（`workbuddy-adapter.ts`）**：
     - 移除 `buildWorkBuddyEnv()` 对 `CODEBUDDY_CONFIG_DIR` 的强制覆写（避免屏蔽 `~/.codebuddy` 中的官方 CLI 登录态）。
     - 更新授权错误提示，引导通过 `npm install -g @tencent-ai/codebuddy-code && codebuddy` 完成浏览器授权。

---

### `rb-005` — `f92ba57` (2026-12-13 04:53:27 -0800)

- **完整 Commit Hash**: `f92ba57d05076d6a58c964ac0417006465fa3d75`
- **快速回滚命令**:
  - 查看：`git checkout rb-005` 或 `git checkout f92ba57`
  - 回退：`git reset --hard rb-005` 或 `git reset --hard f92ba57`
- **提交范围**: 4 个文件修改（`apps/daemon`, `apps/web`）
- **变更内容摘要**:
  1. **非阻塞健康检查（`apps/daemon/src/routes/health.routes.ts`）**：
     - 为 `GET /api/health` 增加 60 秒内存缓存与后台异步刷新机制，避免每次健康探测同步等待 `agy models` 等外部 CLI（实测从 >2s 降至 ~19ms）；`GET /api/providers/health` 保持等待最新引擎探活。
  2. **改善 `Failed to fetch` 异常提示与断线横幅（`apps/web/src/lib/api.ts`, `useAppStore.ts`, `App.tsx`）**：
     - 为统一 API 客户端捕获网络异常，将其转为明确的中文诊断提示（含 Daemon 地址与 `pnpm dev` 重启提示）。
     - 将 `bootstrap()` 拆分为核心列表秒级加载 + 模型与本机扫描异步补全。
     - 当 `daemonConnected` 为 `false` 时在页面顶部展示断线提醒与“重试连接”按钮。

---

### `rb-006` — `06295d2` (2026-12-13 05:04:27 -0800)

- **完整 Commit Hash**: `06295d212fab79340f2a4c1140a290db55478456`
- **快速回滚命令**:
  - 查看：`git checkout rb-006` 或 `git checkout 06295d2`
  - 回退：`git reset --hard rb-006` 或 `git reset --hard 06295d2`
- **提交范围**: 7 个文件修改/新增（`packages/orchestrator`, `apps/daemon`, `apps/web`）
- **变更内容摘要**:
  1. **群聊有序调度与接力识别（`packages/orchestrator/src/group-routing.ts`, `router.ts`）**：
     - 严格按 `@成员名` 在消息文本中的**出现顺序**（而非入群顺序）解析目标成员。
     - 智能区分**串行接力**（如 `@A 出个谜语然后发给@B 回答`、`@A ... -> @B ...`）与**并行提问**（如 `@A @B 分别回答`、`@A 和 @B`）：串行模式下等上一棒彻底完成后再创建下一棒气泡并启动思考，杜绝先后倒置与同时占位思考。
     - 支持 Agent 回复中主动 `@其他成员` 触发自动接力（跳过已在串行队列中的下一棒避免重复触发），受群聊 `maxHops` 上限与急停中断保护。
  2. **上下文与群聊认知注入修复（`packages/orchestrator/src/context-builder.ts`）**：
     - 修复 `createdAt <= userMessage.createdAt` 误过滤第一棒完成消息的缺陷，并在首次 CLI 会话中将历史与前一棒 `<handoff_from_collaborator>` 原文直接注入 `prompt`，确保下一棒 Agent 收到的是前一棒的真实回复。
     - 注入 `<group_chat_rules>` 群聊协同规则，防止 Agent 在本机终端执行 `which`/`ps` 试探其他成员 CLI。
  3. **按需思考动效优化（`apps/web/src/features/chat/MessageBubble.tsx`）**：
     - 优化 `ThinkingBlockView` 与空占位气泡状态文案：仅在真正轮到该 Agent 生成思考内容时显示绿圈加载动效与 `正在思考...`，输出正文或完成后切换为可折叠的 `思考过程`。

---

### `rb-007` — `e3f9c4c` (2026-12-13 05:19:42 -0800)

- **完整 Commit Hash**: `e3f9c4c5f2f211c40b607f0927b615ff8bac05a2`
- **快速回滚命令**:
  - 查看：`git checkout rb-007` 或 `git checkout e3f9c4c`
  - 回退：`git reset --hard rb-007` 或 `git reset --hard e3f9c4c`
- **提交范围**: 14 个文件修改/新增（`packages/shared`, `packages/storage`, `packages/adapters`, `apps/daemon`, `apps/web`）
- **变更内容摘要**:
  1. **清理废弃接口、状态与类型（`@weagent/shared`, `@weagent/daemon`, `@weagent/web`）**：
     - 移除仅保留兼容的旧路由 `GET /api/providers/antigravity/models`、`api.listAntigravityModels()`、未使用的 `useAppStore.agyModels` 状态，以及 `protocol.ts` 中未被引用的 `ReopenExternalHandoffRequest` 与 `AgentProfileDTO`。
  2. **去重 Daemon Zod 校验定义（`apps/daemon/src/routes/schemas.ts`）**：
     - 抽取共享枚举校验文件 `schemas.ts`，消除 `agents.routes.ts`、`chats.routes.ts` 与 `health.routes.ts` 中重复的 `providerEnum` / `tierEnum` / `reasoningEffortEnum` 等定义。
  3. **模块化拆分 `ContactsView.tsx`（1,340 行 → 4 个职责清晰组件）**：
     - 拆分为 `ContactListSidebar.tsx`、`ModelEffortSection.tsx`、`ProviderConfigSection.tsx` 与主容器 `ContactsView.tsx`，并移除 `installedReadySoftware` 渲染中的不可达 `isBridge` 死分支。
  4. **规范化种子数据、发现说明与测试隔离（`seed.ts`, `discovery.ts`, `adapters.test.ts`）**：
     - 将初始 `seed.ts` 中的 Antigravity 示例改为标准基础模型 `gemini-4-neon` + `reasoningEffort: 'high'`。
     - 更新 `gemini_cli` 发现提示为准确说明（个人账号已由 Google 迁移至 Antigravity 或 AI Studio API Key），并为 Claude / Gemini 发现模型补充 `supportedEfforts` 元数据；为 `scanLocalAiSoftware` 新增 `isolatedScan` 选项保证单元测试不受宿主机全局 CLI 干扰。

---

### `rb-008` — `726e57a` (2026-12-13 05:28:53 -0800)

- **完整 Commit Hash**: `726e57a43b7ff9ab9f24de54a5c14684c0a957d0`
- **快速回滚命令**:
  - 查看：`git checkout rb-008` 或 `git checkout 726e57a`
  - 回退：`git reset --hard rb-008` 或 `git reset --hard 726e57a`
- **提交范围**: 34 个文件修改/新增（`packages/shared`, `packages/storage`, `packages/mcp-hub`, `packages/adapters`, `packages/orchestrator`, `apps/daemon`, `apps/web`, `pnpm-lock.yaml`）
- **变更内容摘要**:
  1. **内置 `agent-hub-mcp` 包与 JSON-RPC Hub 路由（`packages/mcp-hub`, `apps/daemon/src/routes/mcp-hub.routes.ts`, `server.ts`）**：
     - 新增 `@weagent/mcp-hub` workspace 包，实现 Streamable HTTP JSON-RPC 2.0 处理器（`initialize`、`ping`、`tools/list`、`tools/call`、`notifications/*`）与 5 个群聊协同工具：`list_chat_members`、`handoff_task`、`post_message`、`list_project_artifacts`、`read_artifact`。
     - Daemon 启动时挂载 `/mcp/agent-hub` 并将动态监听地址注入 `ChatOrchestrator`，群聊会话自动为 CLI/ACP Agent 注入只允许虚拟 `agent-hub` MCP 服务。
  2. **结构化 `HandoffGate` 人工交接门控（`packages/orchestrator/src/handoff-gate.ts`, `router.ts`, `handoffs.repo.ts`, `handoffs.routes.ts`）**：
     - 每次跨 Agent 交接均在来源消息挂载结构化 `handoff_card`；当发送方启用 `handoffRequiresApproval` 时进入 `pending_approval` 挂起等待，可通过 `POST /api/handoffs/:handoffId/resolve` 确认、编辑下棒指令或拒绝交接。
     - `HandoffGate.abortAll()` 与 `ChatOrchestrator.abortAll()` 联动，服务重启时自动中止遗留未完成交接记录。
  3. **Claude & Codex 按会话 MCP 注入（`packages/adapters/src/mcp-config.ts`, `claude-adapter.ts`, `codex-adapter.ts`, `workbuddy-adapter.ts`）**：
     - 提取公共临时 MCP 配置辅助函数 `writeTempMcpConfigFile`/`cleanupTempFile` 供 WorkBuddy 与 Claude Code 复用；Claude 通过 `--mcp-config <tmp> --strict-mcp-config` 隔离注入，Codex 通过 `-c mcp_servers.<name>.*` 按回合注入。
  4. **前端交接审批卡、顶部急停与 `maxHops` 设置（`HandoffCard.tsx`, `MessageBubble.tsx`, `ChatView.tsx`, `RightPanel.tsx`, `useAppStore.ts`, `api.ts`）**：
     - 新增 `HandoffCard`（待审批支持编辑指令与放行/拒绝，其他状态支持折叠展开）；在 `ChatView` 顶栏新增实时「急停」按钮，在群聊右侧「成员与插件」面板新增 `maxHops`（2/3/5/8/10 轮）选择器。
     - 全量验证 `pnpm build && pnpm typecheck && pnpm test` 15/15 Turbo 任务通过（含 `@weagent/mcp-hub` 单测与 `phase2a-mcp-handoff.test.ts` E2E 测试）。

---

### `rb-009` — `f90dc76` (2026-12-13 05:37:00 -0800)

- **完整 Commit Hash**: `f90dc7691a3370812b293415895fd4ef2906e612`
- **快速回滚命令**:
  - 查看：`git checkout rb-009` 或 `git checkout f90dc76`
  - 回退：`git reset --hard rb-009` 或 `git reset --hard f90dc76`
- **提交范围**: 20 个文件修改/新增（`packages/shared`, `packages/mcp-hub`, `packages/orchestrator`, `packages/adapters`, `packages/plugin-host`, `apps/daemon`, `apps/web`, `pnpm-lock.yaml`）
- **变更内容摘要**:
  1. **内置 Daemon MCP 审批代理网关（`packages/mcp-hub/src/upstream-client.ts`, `proxy.ts`, `apps/daemon/src/routes/mcp-proxy.routes.ts`, `router.ts`, `server.ts`）**：
     - 实现支持 HTTP（JSON 与 SSE）及 Stdio 子进程传输的 `McpUpstreamClient`，并在 `McpProxyManager` 中复用连接与生命周期销毁。
     - `ChatOrchestrator.executeAgentTurn` 对 `trustPolicy: 'always_ask'`（或 `inherit` 且 `effectiveTier === 'ask_all_writes'`）的外部 MCP 插件自动改写为 `/mcp/proxy/:pluginId` 透明代理；调用 `tools/call` 时统一挂起弹出 `ApprovalCard`，拒绝则阻断上游调用并返回明确错误信息，放行则透传执行，覆盖全 CLI Agent 与 Pure Chat 模型。
  2. **Pure Chat 原生 MCP Function Calling 闭环（`packages/adapters/src/openai-compat/openai-adapter.ts`）**：
     - `OpenAICompatAdapter` 自动连接群聊 `agent-hub` 及所有绑定外部 HTTP/Stdio MCP 服务、发现工具列表并转换为 OpenAI `tools` 协议，实现最多 8 轮的多轮流式 Function Calling 循环与 `ToolCallCard` 实时渲染。
  3. **多客户端本机插件与 Skills 一键只读导入（`packages/plugin-host/src/importer.ts`, `apps/daemon/src/routes/plugins.routes.ts`）**：
     - 新增 `parseCodexConfigTomlMcpServers` 零依赖 TOML 解析器与 `importAllLocalPlugins()`，只读扫描 Antigravity（`~/.gemini/config`）、Claude Code（`~/.claude.json`, `~/.claude/settings.json`, `~/.claude/skills`）、Codex（`~/.codex/config.toml`, `~/.codex/skills`）、WorkBuddy/CodeBuddy（`~/.codebuddy.json`, `~/.codebuddy/mcp.json`, `~/.workbuddy/mcp.json`, skills）及通用 `~/.agents/skills`，按来源打标并去重入库。
  4. **前端审批策略与多源过滤 UI（`PluginsView.tsx`, `ContactsView.tsx`, `RightPanel.tsx`, `api.ts`）**：
     - `PluginsView` 升级为「一键导入本机插件/Skills」并增加来源徽章与类型/来源筛选栏；`ContactsView` 为每个挂载的 MCP 服务提供「继承角色权限 / 每次询问审批 / 始终放行」信任策略选择器；`RightPanel` 展示当前生效插件的信任策略角标。
     - 全量验证 `pnpm build && pnpm typecheck && pnpm test` 15/15 Turbo 任务通过（含 `@weagent/mcp-hub`、`@weagent/plugin-host` 与 `apps/daemon` 全部 5 个测试文件 13 个 E2E 用例）。

---

### `rb-010` — `9c08d68` (2026-12-13 05:46:53 -0800)

- **完整 Commit Hash**: `9c08d6894b67201fb093ce26cc40930f2bb8f2f5`
- **快速回滚命令**:
  - 查看：`git checkout rb-010` 或 `git checkout 9c08d68`
  - 回退：`git reset --hard rb-010` 或 `git reset --hard 9c08d68`
- **提交范围**: 14 个文件修改/新增（`packages/shared`, `packages/storage`, `packages/mcp-hub`, `packages/orchestrator`, `apps/daemon`, `apps/web`）
- **变更内容摘要**:
  1. **Agent 按需自主挂载 Skill 与 MCP（`packages/mcp-hub/src/tools.ts`, `server.ts`, `packages/orchestrator/src/router.ts`, `context-builder.ts`）**：
     - 在 `agent-hub-mcp` 新增 `list_available_plugins`、`mount_plugin`、`call_mounted_mcp_tool` 3 个自主挂载工具，并按会话类型（单聊仅暴露自主挂载工具、群聊叠加协同工具）与联系人 `allowSelfMountPlugins` 开关动态过滤 `tools/list`。
     - `ChatOrchestrator` 为开启自主挂载的 Agent 自动注入轻量 `<available_plugins_catalog>` 未挂载能力目录：挂载 `skill` 免审批即刻返回全文并写入当前会话 `pluginOverrides`；挂载 `mcp_server` 弹出聊天审批卡确认后持久化当前会话覆写并支持当回合通过 `call_mounted_mcp_tool` 直接调用（均不改动通讯录全局绑定）。
     - 通讯录新增「允许 Agent 按需自主挂载」开关（默认开启），右侧面板展示成员当前状态角标（`按需挂载` / `仅手动`）。
  2. **System Prompt 默认关闭 + 职业预设卡片（`packages/shared/src/role-presets.ts`, `models.ts`, `protocol.ts`, `agents.repo.ts`, `agents.routes.ts`, `ContactsView.tsx`）**：
     - 新建联系人（含本机发现导入草稿）默认关闭「附加职业人设（System Prompt）」，保持模型原生行为。
     - 手动开启后提供 6 个职业预设卡片（代码工程师、架构与代码审查、产品经理、测试与 QA 工程师、数据与研究分析、技术文档专家），选中即自动填充内置提示词，并附带可折叠的「查看 / 自定义提示词（可选）」高级编辑器；数据库持久化 `allowSelfMountPlugins` 与 `rolePresetId`。
     - 全量验证 `pnpm build && pnpm typecheck && pnpm test` 15/15 Turbo 任务通过（含新增 [self-mount-and-role-presets.test.ts](file:///Users/yuling/code/Agents/apps/daemon/test/self-mount-and-role-presets.test.ts) 与 `@weagent/mcp-hub` 自主挂载单测）。

---

### `rb-011` — `603e47f` (2026-12-13 05:56:07 -0800)

- **完整 Commit Hash**: `603e47f84c1e6faaadffdaa161061670712b2a97`
- **快速回滚命令**:
  - 查看：`git checkout rb-011` 或 `git checkout 603e47f`
  - 回退：`git reset --hard rb-011` 或 `git reset --hard 603e47f`
- **提交范围**: 17 个文件修改/新增（`PROJECT_PLAN.md`, `packages/shared`, `packages/mcp-hub`, `packages/orchestrator`, `packages/adapters`, `apps/daemon`, `apps/web`）
- **变更内容摘要**:
  1. **审批超时自愈与 MCP 会话级放行（`approval-gate.ts`, `router.ts`, `approvals.routes.ts`, `models.ts`, `protocol.ts`）**：
     - `ApprovalGate` 新增可配置超时（`WEAGENT_APPROVAL_TIMEOUT_MS`，默认 10 分钟），超时自动按拒绝中止挂起、将卡片置为 `aborted`、发布系统提示消息并释放项目写锁防止阻塞后续队列。
     - 审批卡新增 `approved_for_session` 决策路径，放行后同一聊天会话内该 MCP 插件后续调用免重复弹窗（不篡改通讯录全局绑定）。
  2. **MCP 连接池复用、目录去重与进程组清理（`packages/mcp-hub/src/client-pool.ts`, `upstream-client.ts`, `proxy.ts`, `openai-adapter.ts`, `router.ts`, `server.ts`）**：
     - 抽取 `McpClientPool`（默认 5 分钟空闲自动回收），供 `McpProxyManager`、Pure Chat `OpenAICompatAdapter` 及同回合 `call_mounted_mcp_tool` 复用持久 HTTP/Stdio 会话，并在 `McpUpstreamClient` 中启用 `detached` 进程组杀树；Daemon 关闭时统一调用 `orchestrator.dispose()`。
     - 对已绑定 `externalSessionId` 的有状态 CLI 会话，按未挂载插件目录签名去重，仅在首次或目录变更时重新注入 `<available_plugins_catalog>`。
     - 在 [adapters.test.ts](file:///Users/yuling/code/Agents/packages/adapters/src/adapters.test.ts) 补齐 `runDetachedCliProcess` 急停杀灭孙进程单测。
  3. **前端审批卡分类倒计时 & 右侧栏插件来源区分（`ApprovalCard.tsx`, `RightPanel.tsx`）**：
     - `ApprovalCard` 按 `plugin_mount`（紫色）/ `mcp_tool`（蓝色）/ 文件与命令高危（红/橙）区分图标与徽章，实时展示剩余倒计时，并在 MCP 类审批等待 ≥ 45 秒时给出外部客户端临界超时提醒，且为 `mcp_tool` 提供「本会话始终允许」按键。
     - `RightPanel` 明确区分 `手动预设` 与 `会话临时/自主` 挂载来源，支持一键点击「存为默认」将临时挂载写入通讯录默认绑定。
  4. **规划文档更新（[PROJECT_PLAN.md](file:///Users/yuling/code/Agents/PROJECT_PLAN.md)）**：
     - 勾选同步 Phase 0 / 1 / 2 实际完成状态，写入 Phase 3 五步推荐推进顺序及「7.1 后续可选拓展功能池（Post-Phase 3 Backlog）」。
     - 全量验证 `pnpm build && pnpm typecheck && pnpm test` 15/15 Turbo 任务通过（含新增 [hardening-approval-and-pool.test.ts](file:///Users/yuling/code/Agents/apps/daemon/test/hardening-approval-and-pool.test.ts) 与 `McpClientPool` / 进程树清理测试）。

---

### `rb-012` — `1cdf5ad` (2026-12-13 17:16:12 -0800)

- **完整 Commit Hash**: `1cdf5ade28c137584df770684832e3e9621fe8f8`
- **快速回滚命令**:
  - 查看：`git checkout rb-012` 或 `git checkout 1cdf5ad`
  - 回退：`git reset --hard rb-012` 或 `git reset --hard 1cdf5ad`
- **提交范围**: 5 个文件修改（`packages/adapters/src/doubao/doubao-cli-adapter.ts`, `discovery.ts`, `registry.ts`, `adapters.test.ts`, `apps/web/src/features/contacts/ContactsView.tsx`）
- **变更内容摘要**:
  1. **对齐 `@bytedance/doubao-cli` v2.40.2 真实协议（`doubao-cli-adapter.ts`）**：
     - 新增 `resolveDoubaoCliPath()` 自动探测 `~/.npm-global/bin/doubao` 等本机安装路径；使用 `buildDoubaoExecArgs()` 传入 `-C <cwd>`、`--resume <session_id>`、`-p -`（通过 `stdinText` 传递完整 Prompt 避免参数长度限制与标志注入）、`--model`、`--effort` 与四档 `--permission-mode`（`ask_always` / `ask_risky` / `always_allow`）。
     - 修复 `parseDoubaoEventLine()`：过滤 `[cli-chat]` 运行时日志避免混入对话正文，解析 `system/init`、`stream_event`（`text_delta`、`thinking_delta`、`tool_use`）、`assistant` 文本兜底去重以及对象格式 `result.content`；识别 `auth_unavailable` 登录失效并标记 `authRequired`。
  2. **动态模型与推理强度发现（`doubao-cli-adapter.ts`, `registry.ts`, `discovery.ts`, `ContactsView.tsx`）**：
     - 新增 `parseDoubaoModelListOutput()` 与 `listDoubaoCliModels()`，实时调用 `doubao model list --json` 获取当前登录账号全部 18 个模型与各自支持的 `efforts` / `default_effort`（带 5 分钟缓存及默认兜底列表，默认模型对齐为 `seed-lite-7b`）。
     - 在 [adapters.test.ts](file:///Users/yuling/code/Agents/packages/adapters/src/adapters.test.ts) 新增豆包 CLI 模型列表、事件流及启动参数单元测试；全量 `pnpm build && pnpm typecheck && pnpm test` 15/15 Turbo 任务通过，且实测本机 `/Users/yuling/.npm-global/bin/doubao`（`doubao 2.40.2`）成功读取 18 个模型。

---

### `rb-013` — `dac8a57` (2026-12-13 17:22:02 -0800)

- **完整 Commit Hash**: `dac8a576176f169fdd787bb984be26e8ce96afd0`
- **快速回滚命令**:
  - 查看：`git checkout rb-013` 或 `git checkout dac8a57`
  - 回退：`git reset --hard rb-013` 或 `git reset --hard dac8a57`
- **提交范围**: 8 个文件修改/新增（`PROJECT_PLAN.md`, `apps/daemon`, `apps/web`）
- **变更内容摘要**:
  1. **群聊创建后增删成员与最后成员保护（`apps/daemon/src/routes/chats.routes.ts`, `GroupMembersModal.tsx`, `ChatView.tsx`, `RightPanel.tsx`）**：
     - 加固 `DELETE /api/chats/:id/members/:agentId`：校验群聊至少保留 1 位成员（否则返回 `400`），移出时同步回收对应 `adapter.disposeSession()` 与运行时隔离目录并广播 `chat_updated`。
     - 新增 [GroupMembersModal.tsx](file:///Users/yuling/code/Agents/apps/web/src/features/chat/GroupMembersModal.tsx)，点击 [ChatView.tsx](file:///Users/yuling/code/Agents/apps/web/src/features/chat/ChatView.tsx) 顶栏「`N人 · 管理成员`」即可随时查看成员、添加已有联系人、移出成员或创建新成员入群；[RightPanel.tsx](file:///Users/yuling/code/Agents/apps/web/src/features/workspace/RightPanel.tsx) 同步支持一键移出成员与「+ 创建新成员」。
  2. **添加界面行内创建新成员（[QuickCreateMemberForm.tsx](file:///Users/yuling/code/Agents/apps/web/src/features/contacts/QuickCreateMemberForm.tsx), [CreateChatModal.tsx](file:///Users/yuling/code/Agents/apps/web/src/features/sidebar/CreateChatModal.tsx)）**：
     - 抽取可复用行内建成员组件 `QuickCreateMemberForm`，自动列出本机已装免密引擎并支持手动选引擎、自定义名称、动态模型/推理强度、权限档位及可选职业人设（默认不加）；在新建对话、群聊弹窗与右侧栏中均可原地新建并立即拉入。
  3. **Phase 2 验收清单入档（[PROJECT_PLAN.md](file:///Users/yuling/code/Agents/PROJECT_PLAN.md)）**：
     - 在 Phase 2 章节补齐「Phase 2 手动实测验收清单（6 项核对表）」；在 [group-handoff.test.ts](file:///Users/yuling/code/Agents/apps/daemon/test/group-handoff.test.ts) 新增群成员动态增删与最后 1 人保护 E2E 测试，全量 `pnpm build && pnpm typecheck && pnpm test` 15/15 Turbo 任务通过。

---

### `rb-014` — `539d7a0` (2026-12-13 17:28:44 -0800)

- **完整 Commit Hash**: `539d7a0bf9e96d58bd88463bd2067189750930bd`
- **快速回滚命令**:
  - 查看：`git checkout rb-014` 或 `git checkout 539d7a0`
  - 回退：`git reset --hard rb-014` 或 `git reset --hard 539d7a0`
- **提交范围**: 2 个文件修改（`apps/daemon/package.json`, `package.json`）
- **变更内容摘要**:
  1. **加固 `pnpm dev` 热重载监听（[apps/daemon/package.json](file:///Users/yuling/code/Agents/apps/daemon/package.json)）**：
     - 将 Daemon `dev` 脚本调整为 `tsx watch --clear-screen=false --include '../../packages/*/dist/**/*.js' src/index.ts`，当底层 workspace 包重新构建产出 `dist/*.js` 时自动触发 Daemon 重载，避免因中间态崩溃导致 `tsx watch` 卡死在原地并保留完整并发日志。
  2. **简化 `dev:desktop` 构建链路（[package.json](file:///Users/yuling/code/Agents/package.json)）**：
     - 将 `dev:desktop` 统一替换为 `pnpm build && pnpm --filter @weagent/desktop dev`，补齐此前遗漏的 `@weagent/mcp-hub` 等全量 workspace 依赖构建，通过 `pnpm build && pnpm typecheck && pnpm test` 15/15 Turbo 任务验证。

---

### `rb-015` — `b827c94` (2026-12-13 18:38:01 -0800)

- **完整 Commit Hash**: `b827c94cb8c5db04a97cd124fab8c1ffded177c3`
- **快速回滚命令**:
  - 查看：`git checkout rb-015` 或 `git checkout b827c94`
  - 回退：`git reset --hard rb-015` 或 `git reset --hard b827c94`
- **提交范围**: 6 个文件修改（`packages/storage`, `apps/daemon`, `packages/adapters`）
- **变更内容摘要**:
  1. **项目切换自动重置成员外部会话（[chats.repo.ts](file:///Users/yuling/code/Agents/packages/storage/src/repositories/chats.repo.ts), [chats.routes.ts](file:///Users/yuling/code/Agents/apps/daemon/src/routes/chats.routes.ts)）**：
     - `ChatsRepository` 新增 `clearMemberSessions()`，当 `PATCH /api/chats/:id` 绑定或切换 `projectId`（工作目录 `cwd` 变更）时自动清空所有群成员的 `externalSessionId`，并在路由层顺带调用 `adapter.disposeSession?.()` 回收旧 `cwd` 下的长连接会话，避免旧会话跨目录 `--resume` 失效。
  2. **WorkBuddy CLI & Claude Code 错误行解析与失效会话自动兜底重跑（[workbuddy-adapter.ts](file:///Users/yuling/code/Agents/packages/adapters/src/workbuddy/workbuddy-adapter.ts), [claude-adapter.ts](file:///Users/yuling/code/Agents/packages/adapters/src/claude/claude-adapter.ts)）**：
     - 补全 `parseWorkBuddyEventLine()` / `parseClaudeEventLine()` 对 `{"type":"error",...}` 与 `is_error: true` 结果行的提取，防止 CLI 返回错误并以退出码 `0` 结束时气泡静默变成空白 `done`。
     - 新增失效会话识别（如 `No conversation found with session ID`）：当带 `--resume` 的首轮无正文无工具并报会话不存在时，自动剥离 `--resume` 原地重跑一次新建会话并重绑新 `external_session_id`。
  3. **测试补充（[adapters.test.ts](file:///Users/yuling/code/Agents/packages/adapters/src/adapters.test.ts), [group-handoff.test.ts](file:///Users/yuling/code/Agents/apps/daemon/test/group-handoff.test.ts)）**：
     - 补充 `error` 事件解析与假 `.mjs` CLI 失效 `--resume` 自动恢复单测，以及 `PATCH /api/chats/:id` 切换项目清空 `externalSessionId` E2E 测试，全量 `pnpm build && pnpm typecheck && pnpm test` 15/15 Turbo 任务通过。

---

### `rb-016` — `52f4950` (2026-12-13 18:54:36 -0800)

- **完整 Commit Hash**: `52f4950ed93ffee0f85f22a780421d42853aed88`
- **快速回滚命令**:
  - 查看：`git checkout rb-016` 或 `git checkout 52f4950`
  - 回退：`git reset --hard rb-016` 或 `git reset --hard 52f4950`
- **提交范围**: 6 个文件修改（`apps/daemon`, `apps/desktop`, `apps/web`）
- **变更内容摘要**:
  1. **Daemon 防崩溃保护与落盘日志轮转（[index.ts](file:///Users/yuling/code/Agents/apps/daemon/src/index.ts)）**：
     - 新增 `unhandledRejection` 与 `uncaughtException` 全局兜底捕获（仅 `EADDRINUSE` 端口冲突时退出，非致命管道/子进程异常不拖垮整个 Daemon 服务）。
     - 启动、关闭信号及异常错误自动追加写入 `~/.weagent/daemon.log`（超 5MB 自动轮转为 `daemon.log.prev`）。
  2. **Desktop 自动守护拉起（Watchdog）与托盘一键重启（[main.ts](file:///Users/yuling/code/Agents/apps/desktop/src/main.ts), [tray.ts](file:///Users/yuling/code/Agents/apps/desktop/src/tray.ts), [preload.ts](file:///Users/yuling/code/Agents/apps/desktop/src/preload.ts)）**：
     - Electron 拉起 Daemon 时将 stdout/stderr 重定向至 `~/.weagent/daemon.log`，支持 `/opt/homebrew/bin/node` / `/usr/local/bin/node` 探测与并发启动去重。
     - 运行期若 Daemon 意外退出，按指数退避（1s 起步、上限 15s、最多 10 次）自动原地重启；彻底退出软件（`Cmd + Q`）时干净结束 Daemon，不用时零内存占用。
     - 菜单栏托盘新增「重启本地 Daemon 服务」与「查看 Daemon 运行日志」，并通过 preload 暴露 `restartDaemon` / `openDaemonLog` IPC。
  3. **前端断线横幅一键重启（[desktop.d.ts](file:///Users/yuling/code/Agents/apps/web/src/types/desktop.d.ts), [App.tsx](file:///Users/yuling/code/Agents/apps/web/src/App.tsx)）**：
     - Electron 桌面模式下，当 `daemonConnected` 为 `false` 时展示「正在自动拉起并重连...」及「重启 Daemon」按键；`pnpm build && pnpm typecheck && pnpm test` 15/15 Turbo 任务通过，并用临时端口实测确认 `daemon.log` 落盘正常。

---

### `rb-017` — `c94e172` (2026-12-15 03:20:48 -0800)

- **完整 Commit Hash**: `c94e1724b0f4d5af803c8228d817974484a96ff9`
- **快速回滚命令**:
  - 查看：`git checkout rb-017` 或 `git checkout c94e172`
  - 回退：`git reset --hard rb-017` 或 `git reset --hard c94e172`
- **提交范围**: 38 个文件修改/新增（`PROJECT_PLAN.md`, `packages/shared`, `packages/storage`, `packages/adapters`, `packages/orchestrator`, `apps/daemon`, `apps/web`）
- **变更内容摘要**:
  1. **本机 CLI 登录态实时监控与诊断面板（[auth-status.ts](file:///Users/yuling/code/Agents/packages/adapters/src/auth-status.ts), [auth-status.routes.ts](file:///Users/yuling/code/Agents/apps/daemon/src/routes/auth-status.routes.ts), [AuthStatusPopover.tsx](file:///Users/yuling/code/Agents/apps/web/src/features/layout/AuthStatusPopover.tsx), [NavRail.tsx](file:///Users/yuling/code/Agents/apps/web/src/features/layout/NavRail.tsx)）**：
     - 新增 `/api/auth/status` 与 WS 事件 `cli_auth_updated`，在左栏底部提供登录状态角标与弹出面板，支持一键复制登录命令。
  2. **Node 内置 `node:sqlite` 兼容降级（[node-sqlite-compat.ts](file:///Users/yuling/code/Agents/packages/storage/src/node-sqlite-compat.ts), [db.ts](file:///Users/yuling/code/Agents/packages/storage/src/db.ts)）**：
     - 当 `better-sqlite3` 原生模块不可用时自动降级到 `node:sqlite` `DatabaseSync` 兼容层，补充对应单测验证。
  3. **多适配器协议加固与豆包/Gemini 稳定性优化（`packages/adapters`）**：
     - 加固 `antigravity`、`claude`、`codex`、`deepseek-harness`、`doubao-cli`、`gemini`、`workbuddy` 适配器错误识别、看门狗重试与失效 `--resume` 会话自动重跑。
  4. **群聊顺序/并行接力、排队发送与 Phase 2 验收收口（`packages/orchestrator`, `apps/daemon`, `apps/web`, [PROJECT_PLAN.md](file:///Users/yuling/code/Agents/PROJECT_PLAN.md)）**：
     - 完善群聊顺序/并行分发、`Composer` 运行中消息排队发送与 `ChatView` 上下文重置；Phase 2 手动实测验收清单 6 项全部勾完，全量 `pnpm build && pnpm typecheck && pnpm test` 15/15 Turbo 任务通过。

---

### `rb-018` — `2b81b19` (2026-12-15 03:26:34 -0800)

- **完整 Commit Hash**: `2b81b193cebfa429df7186a9a34faeb8de432ea1`
- **快速回滚命令**:
  - 查看：`git checkout rb-018` 或 `git checkout 2b81b19`
  - 回退：`git reset --hard rb-018` 或 `git reset --hard 2b81b19`
- **提交范围**: 17 个文件修改/新增（`PROJECT_PLAN.md`, `apps/desktop`, `apps/web`）
- **变更内容摘要**:
  1. **Electron 桌面原生偏好、托盘实时状态与全局快捷键（[settings.ts](file:///Users/yuling/code/Agents/apps/desktop/src/settings.ts), [native-helpers.ts](file:///Users/yuling/code/Agents/apps/desktop/src/native-helpers.ts), [tray.ts](file:///Users/yuling/code/Agents/apps/desktop/src/tray.ts), [main.ts](file:///Users/yuling/code/Agents/apps/desktop/src/main.ts), [preload.ts](file:///Users/yuling/code/Agents/apps/desktop/src/preload.ts)）**：
     - 新增 `desktop-settings.json` 偏好持久化与 `globalShortcut` 注册（默认 `CommandOrControl+Shift+Space` 一键显示/隐藏主窗口），实时反馈冲突状态。
     - 菜单栏托盘支持 macOS `tray.setTitle` 实时显示 `⚠待审批 / 未读 / ⏳运行中` 摘要，动态生成托盘菜单（直达待审批会话、显示/隐藏窗口、通知总开关、重启 Daemon、查看日志、退出），并同步更新 Dock 角标（`app.setBadgeCount`）与后台 Dock 弹跳（`app.dock?.bounce`）。
  2. **主动系统通知与点击直达定位（[notifications.ts](file:///Users/yuling/code/Agents/apps/desktop/src/notifications.ts), [desktop-notifications.ts](file:///Users/yuling/code/Agents/apps/web/src/lib/desktop-notifications.ts), [useAppStore.ts](file:///Users/yuling/code/Agents/apps/web/src/stores/useAppStore.ts), [App.tsx](file:///Users/yuling/code/Agents/apps/web/src/App.tsx), [ChatView.tsx](file:///Users/yuling/code/Agents/apps/web/src/features/chat/ChatView.tsx)）**：
     - 待审批（`approval_required` / `handoff_created` / `external_handoff_required`）在后台或非当前会话到达时立即弹出紧急系统通知；任务完成/出错支持按后台策略触发通知（含 4 秒去重器与实例持有防 GC 丢失回调）。
     - 点击通知自动拉起并聚焦窗口、跳转至目标会话并滚动高亮定位对应消息气泡；修复窗口未聚焦时自动清零未读的问题，回到前台自动同步已读。
  3. **桌面提醒配置面板、会话列表待审批徽标与单测覆盖（[DesktopSettingsPopover.tsx](file:///Users/yuling/code/Agents/apps/web/src/features/layout/DesktopSettingsPopover.tsx), [NavRail.tsx](file:///Users/yuling/code/Agents/apps/web/src/features/layout/NavRail.tsx), [ChatList.tsx](file:///Users/yuling/code/Agents/apps/web/src/features/sidebar/ChatList.tsx), [desktop.test.ts](file:///Users/yuling/code/Agents/apps/desktop/src/desktop.test.ts), [desktop-notifications.test.ts](file:///Users/yuling/code/Agents/apps/web/src/lib/desktop-notifications.test.ts)）**：
     - 新增左下角桌面提醒与快捷键设置弹窗（支持测试通知与浏览器 Web Notification 权限引导）；左栏会话项增加琥珀色脉冲「待审批」角标。
     - `pnpm build && pnpm typecheck && pnpm test --force` 全部 15/15 Turbo 任务通过（含 `@weagent/desktop` 3 项与 `@weagent/web` 4 项新增单测）。

---

### `rb-019` — `0d25ebd` (2026-12-15 04:22:36 -0800)

- **完整 Commit Hash**: `0d25ebd0d2ec6fde0e3c92ea4dd0e87a80d7242d`
- **快速回滚命令**:
  - 查看：`git checkout rb-019` 或 `git checkout 0d25ebd`
  - 回退：`git reset --hard rb-019` 或 `git reset --hard 0d25ebd`
- **提交范围**: 26 个文件修改/新增（`packages/adapters`, `packages/storage`, `packages/orchestrator`, `apps/daemon`, `apps/desktop`, `apps/web`）
- **变更内容摘要**:
  1. **ACP 双向协议升级与豆包空转修复（[acp-client.ts](file:///Users/yuling/code/Agents/packages/adapters/src/acp-client.ts), [acp-adapter.ts](file:///Users/yuling/code/Agents/packages/adapters/src/antigravity/acp-adapter.ts), [workbuddy-adapter.ts](file:///Users/yuling/code/Agents/packages/adapters/src/workbuddy/workbuddy-adapter.ts), [doubao-cli-adapter.ts](file:///Users/yuling/code/Agents/packages/adapters/src/doubao/doubao-cli-adapter.ts)）**：
     - 抽离通用 `AcpWorkerPool`（支持 `clientInfo`、`session/load` 失效自动重建、`session/request_permission` 实时审批桥接与审批期间看门狗暂停）。
     - `WorkBuddyCliAdapter` 升级为 `codebuddy --acp`（支持 `Write`/`Bash` 在 `ask_all_writes`/`ask_high_risk` 下走实时微信风格审批卡片）；`DoubaoCliAdapter` 升级为 `doubao acp serve`（并将超时默认上调至 90s、超时重试自动清除旧会话 ID 防止重复空转），保留 `-p` 自动回退兼容。
  2. **全局快捷键键盘录制与 macOS 系统冲突标红拦截（[settings.ts](file:///Users/yuling/code/Agents/apps/desktop/src/settings.ts), [main.ts](file:///Users/yuling/code/Agents/apps/desktop/src/main.ts), [shortcut-recorder.ts](file:///Users/yuling/code/Agents/apps/web/src/lib/shortcut-recorder.ts), [DesktopSettingsPopover.tsx](file:///Users/yuling/code/Agents/apps/web/src/features/layout/DesktopSettingsPopover.tsx)）**：
     - 新增 `detectReservedShortcutConflict` 拦截 `Cmd+Shift+3/4/5/6` 截图、`Cmd+Space` 等 macOS 系统保留快捷键，命中冲突时标红提示且保留原有效快捷键不被覆盖；前端支持「点击修改快捷键」直接捕捉键盘按键，无需手打。
  3. **超时/残留僵尸审批自动收敛（[messages.repo.ts](file:///Users/yuling/code/Agents/packages/storage/src/repositories/messages.repo.ts), [server.ts](file:///Users/yuling/code/Agents/apps/daemon/src/server.ts), [router.ts](file:///Users/yuling/code/Agents/packages/orchestrator/src/router.ts), [approvals.routes.ts](file:///Users/yuling/code/Agents/apps/daemon/src/routes/approvals.routes.ts), [ApprovalCard.tsx](file:///Users/yuling/code/Agents/apps/web/src/features/cards/ApprovalCard.tsx), [useAppStore.ts](file:///Users/yuling/code/Agents/apps/web/src/stores/useAppStore.ts), [App.tsx](file:///Users/yuling/code/Agents/apps/web/src/App.tsx)）**：
     - 回合结束/异常/启动时自动清理非 `streaming` 或过期审批卡片；`/api/approvals/:id/resolve` 对历史残留卡自动返回 `staleCleared: true`；前端倒计时归零及每 10 秒自动校准并同步消除头像/列表/托盘「待审批」角标。
  4. **会话草稿持久化与富文本内联 `@` 胶囊编辑器（[chat-drafts.ts](file:///Users/yuling/code/Agents/apps/web/src/lib/chat-drafts.ts), [RichMentionInput.tsx](file:///Users/yuling/code/Agents/apps/web/src/features/chat/RichMentionInput.tsx), [Composer.tsx](file:///Users/yuling/code/Agents/apps/web/src/features/chat/Composer.tsx), [ChatList.tsx](file:///Users/yuling/code/Agents/apps/web/src/features/sidebar/ChatList.tsx)）**：
     - 按会话将输入文本、`@成员` 胶囊与串并行模式持久化到 `localStorage`，左栏展示微信风格红色 `[草稿]` 提示；`@名称` 渲染为不可拆分内联彩色胶囊，支持 `Backspace`/`Delete` 一次整块删除与完整 IME/纯文本粘贴兼容。
     - 补充全量单测与 E2E 用例，`pnpm build && pnpm typecheck && pnpm test --force` 15/15 Turbo 任务全部通过。

---

### `rb-020` — `78cfabe` (2026-12-15 04:27:27 -0800)

- **完整 Commit Hash**: `78cfabec63cae0c93c5ea223c427857f05fb4e8f`
- **快速回滚命令**:
  - 查看：`git checkout rb-020` 或 `git checkout 78cfabe`
  - 回退：`git reset --hard rb-020` 或 `git reset --hard 78cfabe`
- **提交范围**: 2 个文件修改（`apps/web/src/features/chat/RichMentionInput.tsx`, `apps/web/src/features/chat/Composer.tsx`）
- **变更内容摘要**:
  1. **修复 `@提及` 方向键选人回弹 Bug**：
     - [RichMentionInput.tsx](file:///Users/yuling/code/Agents/apps/web/src/features/chat/RichMentionInput.tsx) 在 `onKeyUp` 中跳过 `ArrowDown` / `ArrowUp` / `Enter` / `Tab` / `Escape` 触发的重复 `@` 检测；
     - [Composer.tsx](file:///Users/yuling/code/Agents/apps/web/src/features/chat/Composer.tsx) 在 `handleMentionQueryChange` 中仅当 `q !== mentionQuery` 时才重置 `mentionIdx` 为 `0`，全量 `pnpm build && pnpm typecheck && pnpm test` 15/15 Turbo 任务通过。
