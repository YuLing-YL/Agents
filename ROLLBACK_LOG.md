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
| `rb-001` | `33fbe06` (`33fbe061ff343b8f5e67c1d8e2c88baf2d959db1`) | 2026-12-13 03:34:53 -0800 | Phase 0 + Phase 1 MVP 架构、本机 AI 软件扫描与免密接入、统一动态模型选择器、后台免密 Gemini 与默认静默引擎收敛 | 仅本地提交（未配置 `origin` 远端） |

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
