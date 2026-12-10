# SiteSign

基于 **Electron + React + TypeScript** 构建的桌面端自动化每日签到控制台，面向多站点日常打卡、第三方 OAuth 登录态托管、Cloudflare 安全检查应对与本地定时常驻。

## 核心特性

- **多认证模式与身份门禁**
  - 支持 **Linux.do OAuth**、**GitHub OAuth**（含弹窗授权与反点击劫持激活）、**本地加密账号密码**、**纯手动签到**与**自动登录后手动接力**。
  - 批量执行前自动预检所需 OAuth 平台登录态；若已掉登则跳过依赖站点、不浪费请求，并在重新登录后支持一键补跑。
  - 支持后台静默身份保活与系统休眠唤醒恢复。
- **多模式执行引擎与闭环校验**
  - 支持 `click`（原生输入事件 + DOM 降级 + 瞬态 Toast 观察）、`fetch`（页内上下文请求 / New-API `New-Api-User` 提取 / HTTP 直连快路径自动降级）、`visit`、`steps`（支持 `extract_text` 与 `{{var}}` 插值的 Recipe DSL）以及 `manual`。
  - 支持同站多账号分区串行执行（`accounts[]`）、退登重进（`requireFreshLogin`）、登录即奖励（`rewardOnLogin`）以及 `balance-delta` 余额差验账。
- **Cloudflare 三段式应对**
  - 响应头 `cf-mitigated` 追踪、Closed Shadow DOM Turnstile subframe 检测、Soft / Hard / Idle 三段超时。
  - 支持静默等待自动过盾、人工确认弹窗、批量延后汇总至人工队列（不阻塞其他自动站）以及过盾后 `cf_clearance` 跨分区复用。
- **融合式内置浏览器与桌面常驻**
  - 基于 `WebContentsView` 的内置持久化浏览器，共享站点会话分区并支持手动签到关键词自动识别。
  - 系统托盘最小化常驻、每日多时间点定时触发、启动/休眠唤醒漏签补跑、当日幂等跳过、跨午夜自动刷新与实时执行日志流。
- **本地安全与持久化**
  - 渲染进程严格开启 `contextIsolation` + `sandbox` + 禁用 `nodeIntegration`。
  - 密码优先通过 Electron `safeStorage` 加密存储（不可用时降级为每机独立随机密钥 `aes-256-gcm`），前端与导出 JSON 永不包含明文或密文密码。

## 环境要求

- Node.js >= 20（当前开发验证版本：Node 24 + pnpm 12）
- 包管理器：`pnpm`

## 常用命令

```bash
# 安装依赖
pnpm install

# 启动开发模式（热重载）
pnpm run dev

# 类型检查
pnpm run typecheck

# 代码规范检查与格式化
pnpm run lint
pnpm run lint:fix
pnpm run format:check
pnpm run format

# 运行单元测试（Vitest）
pnpm test

# 构建生产包（electron-vite）
pnpm run build

# 一键验证（typecheck + lint + test + build）
pnpm run verify

# 运行 Electron 端到端与视觉规范测试（Playwright）
pnpm run test:e2e
```

## 桌面安装包打包分发

项目使用 `electron-builder`（配置见 `electron-builder.yml`），构建产物默认输出至 `release/<version>/`：

```bash
# 仅生成免打包目录（用于本地冒烟验证）
pnpm run package:dir

# 构建 Windows 安装包（NSIS Setup）与绿色便携版（Portable）
pnpm run package:win

# 构建 macOS DMG（需在 macOS 环境执行）
pnpm run package:mac

# 构建 Linux AppImage 与 deb（需在 Linux 环境执行）
pnpm run package:linux
```

> 注：三端均默认关闭代码签名（`forceCodeSigning: false`、Windows `signExecutable: false`、macOS `identity: null` + `notarize: false` + `dmg.sign: false`），无需任何 Windows/Apple 签名证书即可在本地或 GitHub Actions 直接打包产出安装包。首次在 macOS 上打开未签名应用时，可通过「右键 -> 打开」或在终端执行 `xattr -cr /Applications/SiteSign.app` 放行。

## GitHub Actions 自动打包与发布 Releases

仓库已配置自动化发布工作流 [`.github/workflows/release.yml`](.github/workflows/release.yml)，在推送至 `main` 分支（或手动触发 `workflow_dispatch`）时自动执行：

1. **新版本号门禁检查**：自动读取 `package.json` 的 `version` 并与仓库已有 Git Tag 对比，仅当版本号为合法 SemVer、对应标签 `v<version>` 尚未存在且严格高于仓库最新历史版本标签时，才触发后续构建与打包；若未升级版本号，将直接跳过打包。
2. **代码校验与跨平台免签名构建**：通过 `pnpm run verify`（类型检查、Lint、单元测试、生产构建）后，免签名并行打包 Windows（NSIS 安装包 + 绿色便携版）、macOS（arm64 / x64 DMG）与 Linux（x64 AppImage + deb）安装包，并生成 `SHA256SUMS.txt`。
3. **成功后再打 Tag 并发布 Release**：仅在全部平台打包及产物上传均成功后，自动推送附注标签 `v<version>`，提取 `CHANGELOG.md` 对应版本变更日志并发布 GitHub Release（若任一平台构建失败，不会创建 Tag 或 Release）。

> 提示：如需启用自动打 Tag 与发布 Release，请确保 GitHub 仓库的 `Settings -> Actions -> General -> Workflow permissions` 允许工作流读写权限（工作流内已显式声明 `contents: write`）。

## 目录结构

```text
src/
  main/
    engine/        # 编排器、站点执行器、Recipe 解释器、Cloudflare 监测、余额验账、内置浏览器
    ipc/           # Electron IPC 处理器注册
    scheduler/     # 每日定时与漏签补跑调度器
    session/       # 会话分区隔离、UA 规范化、OAuth 身份检查与保活
    storage/       # 原子 JSON 存储、站点/日志仓库、本地凭证加密
    tray/          # 系统托盘与桌面通知管理
  preload/         # contextBridge 安全桥接脚本与类型声明
  renderer/        # React 19 前端控制台（工作台、抽屉表单、内置浏览、实时/历史日志、设置）
  shared/          # 共享类型、预设模板、日期/分区/多账号状态聚合工具
resources/         # 应用窗口图标与系统托盘图标
tests/
  unit/            # Vitest 单元测试
  e2e/             # Playwright Electron 端到端测试与模拟站点服务
```

## 数据存储位置

应用配置、每日状态账本与执行日志均保存在 Electron `userData/data/` 目录下的独立 JSON 文件中（可通过环境变量 `SITESIGN_USER_DATA_DIR` 覆盖，便于测试或便携隔离）：

- `sites.json`：站点与多账号配置（密码密文存储）
- `settings.json`：定时、Cloudflare、托盘与通知设置
- `daily-status.json`：按自然日记录的签到状态账本
- `runs.json`：历史执行批次与步骤日志
