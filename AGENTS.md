# AGENTS.md

## 项目概述

SiteSign 是基于 **Electron + React 19 + TypeScript + electron-vite** 的桌面端自动化每日签到控制台，核心职责包括：
- 统一管理多站点与同站多账号（`accounts[]`）的每日自动/半自动签到任务；
- 托管 Linux.do / GitHub OAuth 登录态，提供执行前身份预检门禁、掉登跳过与一键补跑、后台静默保活；
- 应对 Cloudflare JS Challenge / Turnstile（静默过盾、人工接力弹窗、批量延后入人工队列、`cf_clearance` 跨分区复用）；
- 提供内置持久化浏览器（`WebContentsView`）、每日定时调度与漏签补跑、余额差验账、系统托盘常驻与实时/历史执行日志。

## 唯一事实来源

- 共享契约与领域模型：`src/shared/types.ts`、`src/shared/ipc.ts`、`src/shared/site-utils.ts`、`src/shared/session-utils.ts`
- 项目说明与使用方式：`README.md`
- 变更记录：`CHANGELOG.md`
- 打包与构建配置：`electron.vite.config.ts`、`electron-builder.yml`、`package.json`

## 任务执行流程

1. 从 `pending` 任务中选择依赖均已完成的任务；优先选择编号较小者。
2. 修改代码前，先阅读任务文件、基线计划和产品规格书，并确认任务记录了负责人、依赖和文件范围。
3. 按 TDD 执行：先新增或更新失败测试，确认失败，再实现最小且合理的方案，并运行相关验证命令。
4. 允许最多 4 个互不冲突的任务同时处于 `in_progress`；只有依赖已完成、文件所有权不重叠且接口约定明确时才可并行。
5. 每个并行任务必须指定唯一负责人；负责人只修改分配的文件，并独立更新该任务状态、复选项和验证结果。
6. 发现文件冲突或接口不一致时暂停冲突部分，由集成负责人协调，不得互相覆盖修改。
7. 标记 `done` 前，必须在任务文件中记录实际执行的验证命令和结果。
8. 凡涉及对外可见的新增功能（`feat`）或缺陷修复（`fix`），只要改动达到触发升级版本的条件，必须自动按规则升级版本号：使用 `npm version <x.y.z> --no-git-tag-version` 并更新 `CHANGELOG.md`，单独作为 `chore: 升级版本号至 x.y.z` 提交，无需用户逐次提醒。
9. 如果当前目录是 Git 仓库，在每个任务边界创建聚焦提交。
10. 不得重写已完成任务的历史记录；返工应创建新的按日期追踪任务。

## 不可违反的约束

- **安全边界**：所有 `BrowserWindow` 与 `WebContentsView` 必须开启 `contextIsolation: true`、`sandbox: true` 且 `nodeIntegration: false`；严禁向渲染进程或导出 JSON 暴露明文/密文密码。
- **URL 协议限制**：持久化站点配置与导入流程仅允许 `http://` 和 `https://` URL，禁止 `javascript:`、`file:` 等危险协议。
- **离线可用性**：渲染进程不依赖外链字体或远程静态资源，离线环境必须零阻塞渲染。
- **视觉规范底线**：UI 必须通过 E2E 视觉规范断言（无横向溢出、单行顶栏 <= 62px、可见正文/标签字号 >= 13px、不使用 em-dash `—` 或空格 en-dash ` – `、深浅主题完整适配）。
- **状态真实性**：多账号站点的聚合状态与调度判定必须覆盖全部启用子账号，严禁后续成功账号覆盖掩盖先前失败账号。

## 核心架构约束

- **分层职责**：
  - `src/main/`：Electron 主进程，负责会话分区、自动化引擎、调度器、原子存储、IPC 与系统托盘；
  - `src/preload/`：仅通过 `contextBridge` 暴露最小且强类型的 `window.siteSignApi`；
  - `src/renderer/`：React UI 与状态消费层，不直接访问 Node/文件系统；
  - `src/shared/`：主进程与渲染进程共享的类型定义与纯函数逻辑（严禁引入 Electron/Node 专属 API）。
- **会话分区隔离**：Linux.do、GitHub、共享普通站、独立隔离站与多账号自定义分区由 `src/shared/session-utils.ts` 统一映射；清除缓存必须覆盖所有已配置分区。
- **原子持久化**：所有本地 JSON 写入均通过 `src/main/storage/json-store.ts` 的临时文件原子替换机制，避免异常退出损坏数据。
- **打包资源路径**：图标等静态资源通过 `electron-builder.yml` 的 `extraResources` 输出，运行时优先按 `process.resourcesPath` 解析并兼容开发目录。

## 规则按需读取

- 代码规范检查：`.oxlintrc.json`、`.prettierrc.json`
- TypeScript 编译配置：`tsconfig.json`、`tsconfig.node.json`、`tsconfig.web.json`
- 测试配置：`vitest.config.mts`、`playwright.config.ts`

## 验证要求

每次功能开发、缺陷修复或构建配置调整后，按改动范围执行以下验证并确认全部通过：
- 静态检查与构建：`pnpm run verify`（等价于 `typecheck` + `lint` + `test` + `build`）
- 端到端与视觉规范回归：`pnpm run test:e2e`
- 涉及打包配置或主进程资源路径变更时：`pnpm run package:dir`（或对应平台打包脚本）验证打包产物可正常生成

## 文档与规则维护

- 用户确认的产品行为变更先更新产品规格和受影响的任务文件，再实施代码变更。
- 对外可见行为、平台支持范围、配置格式或交付格式变化后，同步更新规格、测试矩阵和必要的发布说明。
- 规则放在 `rules/` 中按主题维护；`AGENTS.md` 保留入口和不可违反的核心约束，避免多处复制详细规则。
- `CLAUDE.md` 等工具专属入口只维护工具特有约定，并引用本文件，不复制项目通用规则。
- 新源码必须放入职责对应目录，不在仓库根目录随意添加源码文件。

## Git 提交规范

- **行尾统一**：仓库通过 `.gitattributes`（`* text=auto eol=lf`）把入库行尾归一化为 LF；不得删除或绕过该配置，也不要把工作区行尾差异当作改动提交。
- **分支命名**：Bug 修复使用 `fix/<问题描述>`，新功能使用 `feat/<功能描述>`，遵循仓库现有约定。
- **Commit Message**：必须使用中文，说明修改内容与目的。推荐格式：`<类型>: <修改目的>`，例如 `feat: 增加单实例唤醒`、`fix: 修复跨平台配置路径解析`。
- **分批提交**：按独立功能、Bug 修复或子任务拆分 commit；每个 commit 对应一个明确目的，避免混入无关修改。
- **自动升级版本号**：只要修改内容包含对外的实质性功能新增（`feat`）或缺陷修复（`fix`），达到触发发布的条件时，必须自动按语义化版本规则递增版本号（当前 1.x 阶段兼容功能新增递增 MINOR，修复递增 PATCH；执行 `npm version <x.y.z> --no-git-tag-version` 并同步 `CHANGELOG.md`），独立成一个 `chore: 升级版本号至 x.y.z` 提交，无需用户逐次提醒。
- **并行协作**：并行任务在独立分支或 worktree 中实施；合并前检查文件冲突、接口一致性和完整验证结果。
- **AI 提交权限**：任务或子任务完成且相关验证通过后，可以主动执行 `git add` 和 `git commit`，无需逐次征求用户同意。
- **暂存与安全**：提交前检查 `git status`、`git diff` 和暂存区；优先明确指定文件，禁止混入用户已有修改。不得提交用户数据、密钥、`.env`、`*.local` 或其他敏感数据。
- **Push 授权**：任何 `git push`（包括新建远程分支、推送标签及推送已有提交）都必须先获得用户明确授权，不得默认执行。
- **其他操作边界**：未经用户明确授权，不执行合并、强制推送、重置、清理工作区等可能覆盖或丢失用户修改的操作；不得绕过 Git hooks。
- **结果报告**：每次提交后报告 commit hash、提交目的及验证结果；任务结束时汇总提交记录和未完成事项。
