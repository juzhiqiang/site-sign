# SiteSign

基于 **Electron + React + TypeScript** 构建的桌面端自动化每日签到控制台，面向多站点日常打卡、第三方 OAuth 登录态托管、Cloudflare 安全检查应对与本地定时常驻。

## 核心特性

- **多认证模式与身份门禁**
  - 支持 **Linux.do OAuth**、**GitHub OAuth**（含弹窗授权与反点击劫持激活）、**本地加密账号密码**、**纯手动签到**与**自动登录后手动接力**；并支持为 OAuth 与账密登录配置可视化 **登录前动作链（`loginRule.preLoginSteps`）**，在未登录或退登重进时自动展开折叠登录区、切换 Tab 或关闭弹窗后再继续认证。
  - 批量执行前自动预检所需 OAuth 平台登录态；若已掉登则跳过依赖站点、不浪费请求，并在重新登录后支持一键补跑。
  - 支持后台静默身份保活与系统休眠唤醒恢复。
- **多模式执行引擎与闭环校验**
  - 支持 `click`（原生输入事件 + DOM 降级 + 瞬态 Toast 观察）、`fetch`（页内上下文请求 / New-API `New-Api-User` 提取 / HTTP 直连快路径自动降级）、`visit`、`steps`（支持 `extract_text` 与 `{{var}}` 插值的 Recipe DSL）以及 `manual`。
  - 支持同站多账号分区串行执行（`accounts[]`）、退登重进（`requireFreshLogin`）、登录即奖励（`rewardOnLogin`）以及 `balance-delta` 余额差验账。
- **Cloudflare 三段式应对**
  - 响应头 `cf-mitigated` 追踪、Closed Shadow DOM Turnstile subframe 检测、Soft / Hard / Idle 三段超时。
  - 支持静默等待自动过盾、人工确认弹窗、批量延后汇总至人工队列以及过盾后 `cf_clearance` 跨分区复用。全局或站点启用延后即可让批量任务进入人工队列。现场验证弹窗只占所属任务的执行槽，其他有可用槽位的站点继续执行。
- **融合式内置浏览器与桌面常驻**
  - 基于 `WebContentsView` 的内置持久化浏览器，共享站点会话分区并支持手动签到关键词自动识别。
  - 系统托盘最小化常驻、每日多时间点定时触发、启动/休眠唤醒漏签补跑、当日幂等跳过、跨午夜自动刷新与实时执行日志流。
- **本地安全与持久化**
  - 渲染进程严格开启 `contextIsolation` + `sandbox` + 禁用 `nodeIntegration`。
  - 密码优先通过 Electron `safeStorage` 加密存储（不可用时降级为每机独立随机密钥 `aes-256-gcm`），前端与导出 JSON 永不包含明文或密文密码。
  - 新凭证采用异步系统存储接口，兼容已有 `safe:`/`aes:`/`aes2:` 密文；随机本机密钥创建失败会明确报错，不用固定密钥创建新密文。
  - JSON 原子替换、有限重试与最近有效 `.bak`；损坏主文件或错误数据形状隔离保留，恢复和写入失败在界面提示，退出等待全部待写入完成。

## 减少日常介入（1.13.0）

- **自动恢复**。对定时、漏签补跑和一键全部签到中尚未提交的任务，页面加载超时后 30 秒重试一次，临时网络异常分别等待 30 秒、120 秒，最多重试两次。等待期间不占执行槽。沿用每 30 秒一次的调度，正常批次优先，到期后在空闲轮询中执行。按本地日期和账号保存进度，重启继续，跨天失效。修改规则后旧重试失效，修复后可单独重跑。
- **桌面提醒**。在「设置 → 托盘与通知」按需开启「身份恢复后自动补跑」和「仅异常时通知」，两项默认关闭。前者仅补跑当日因基础身份失效跳过的启用账号，每个账号至多自动恢复一次。后者在批次有异常时汇总，现场验证仍遵循关键事件提醒设置。
- **今日待办**。在工作台点击「处理今日待办」，逐个打开待处理账号。确认会自动前进，录制时暂停前进。可暂停、稍后处理、跳过或返回未完成的上一项。跳过仅影响本轮顺序。安全验证由本人完成。手动页只认点击后 15 秒内新增的结果词，失败词优先。页面跳转或结果不明确时，请核对当前账号后标记。
- **半自动转自动**。对自动登录后手动签到的站点，在内置浏览器展开「将本次操作录制为自动签到」，登录后开始录制。只勾选必要的点击，补充成功提示、已签提示或余额选择器。保存后次日起，指定账号首次符合条件的正常签到会试一次。只有明确验证成功后，才能由用户确认将本站所有账号切换为自动签到。普通编辑会清除候选，请先处理候选。录制会过滤密码、验证码等敏感字段，请在保存前检查步骤。
- **动作与调试**。登录前链可以为空。签到链的必选点击最多等 6 秒，依次检查选择器、精确文案、备用选择器数组 `alternatives`。多个可操作目标转人工。公告按钮可设 `optional: true`，未出现直接跳过。可设置 `signedSelector`，该元素文字与已签关键词完全匹配时结束。内置浏览器可检查目标、单步真实点击、替换步骤和复用仅含点击、等待、文字断言的签到链。单步点击可能产生真实提交，其他步骤需在页面手动完成。
- **核对结果**。站点编辑中的「只读签到状态查询」可配置无副作用的同源 GET 地址、JSON 字段和期望值，例如 `/api/status`、`data.signedToday`、`true`。状态与余额核对禁止跟随重定向、携带 URL 身份凭据或使用已知 GET 签到路径。旧配置请检查验账地址。程序无法推断任意 GET 是否有副作用，请仅配置确实只读的接口。已提交结果未知时，重新执行只核对状态或已记录基线的余额，无法核实时请人工确认。
- **诊断和统计**。在日志的「站点健康 (7天)」查看近七日与前七日自动完成率、业务确认率、人工介入、手动确认、异常和按站点与单位汇总的正收益。「故障诊断」可对比同一账号最近成功与异常步骤，打开页面重新拾取目标。修改前可预览规则变化，在内置浏览器恢复上一份有成功证据的规则。统计口径及验收流程见[测试矩阵](docs/testing/2026-12-24-autonomy.md)。

## 可靠结果、批量操作与安全迁移（1.1.0）

- **业务确认**：HTTP 200 或 Recipe 步骤完成不再等同于签到成功。失败关键词和 JSON `success:false` 优先；可在编辑抽屉配置响应 JSON 路径与标量期望值，例如 `data.success` / `true`。没有业务确认信号显示“结果未验证”。
- **严格验账**：“余额必须增加”要求签到前后余额都可读取且差值大于零。首次登录无法取得基线时，不会因后余额存在而误报已验账。
- **多账号真实状态**：健康趋势先取每个启用账号当天最新结果，连败独立计算；A 失败不会被 B 成功掩盖。工作台支持勾选站点执行、批量启停，以及仅重试失败账号或指定账号。
- **中断恢复**：定时时刻忙碌时，启用漏签补跑后在空闲轮询中补跑；重启恢复未开始目标和人工队列。已开始但结果未知的目标只通过配置的只读状态或余额接口核对，无法确认则转人工，不自动重复提交。后续重试未知结果也先核对。
- **模板与草稿**：记录模板来源、版本和安全基线；编辑时检查更新并预览字段差异，只更新未被用户修改的非敏感字段。关闭、Escape、背景点击和切换预设均保护未保存修改，可继续编辑、保存后继续或明确放弃。
- **预览后迁移**：设置页可备份站点与设置；选择导入文件只预览，不写入。确认后可更新或保留已有站点，失败回滚，支持恢复迁移前本机检查点。

> 可移植备份不含密码、登录态、URL 中的凭证、请求体、固定填写值和非白名单请求头；Recipe 变量引用保留。迁移后请补充必要配置并重新登录。迁移检查点仅保存在本机，可能保留原有密码密文，不能当作可移植备份分享。

> 未验证结果不是已签到。没有只读验账接口或历史基线时，请通过内置浏览器人工确认，而不是反复提交。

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

# 实际启动未安装程序，核查资源、React 界面、IPC 和正常退出
node scripts/package-smoke.mjs

# 构建 Windows 安装包（NSIS Setup）与绿色便携版（Portable）
pnpm run package:win

# 构建 macOS DMG（需在 macOS 环境执行）
pnpm run package:mac

# 构建 Linux AppImage 与 deb（需在 Linux 环境执行）
pnpm run package:linux
```

> 注：三端均默认关闭代码签名（`forceCodeSigning: false`、Windows `signExecutable: false`、macOS `identity: null` + `notarize: false` + `dmg.sign: false`），无需任何 Windows/Apple 签名证书即可在本地或 GitHub Actions 直接打包产出安装包。首次在 macOS 上打开未签名应用时，可通过「右键 -> 打开」或在终端执行 `xattr -cr /Applications/SiteSign.app` 放行。

## GitHub Actions 自动打包与发布 Releases

仓库已配置自动化发布工作流 [`.github/workflows/release.yml`](.github/workflows/release.yml)，仅在推送至 `main` 分支且变更了 `package.json`（或手动触发 `workflow_dispatch`）时自动执行：

非 `main` 开发分支推送与 PR 由 [`.github/workflows/ci.yml`](.github/workflows/ci.yml) 独立执行 `verify`，并在 Windows 执行 E2E、未安装目录构建与真实启动冒烟，避免与 `main` 发布流水线重复运行。发布流程在 `verify` 后执行 E2E，每个平台安装包生成后再执行原生启动冒烟；Linux 保持 Chromium 沙箱开启。若某次新版本打包失败后仅修复了代码而未改动 `package.json`，可在 GitHub Actions 页面手动触发 `Release Desktop Packages`（`workflow_dispatch`）重跑。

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
- `recovery.json`：账号级未完成目标、执行阶段与人工队列
- `migration-checkpoint.json`：本机迁移前恢复检查点（可能含本机密码密文，不导出）
- `*.bak` / `*.corrupt-*`：最近有效备份与隔离保留的损坏文件

本轮验收矩阵与限制见 [`docs/testing/2026-12-11-reliability.md`](docs/testing/2026-12-11-reliability.md)。
