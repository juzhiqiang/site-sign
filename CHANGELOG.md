# Changelog

All notable changes to SiteSign are documented in this file.

## [1.24.3] - 2027-01-02

- 修复设置页数值项在输入过程中逐字保存的问题，改为失焦或回车后一次提交；调低日志与每日状态保留天数前先确认再清理。
- 修复站点动作链保存时拒绝 `run_workflow` 步骤、导致无法调用当前账号流程的问题；步骤必须指定 `login`、`checkin` 或 `balance` 流程。
- 修复同站多账号中单个账号重跑成功后会清除其他仍掉登账号的自动补跑标记；批量签到中单个任务意外异常不再中断整批，并记为该账号失败。
- 修复漏签补跑只记录最后时段、较早时段仍会再次触发补跑的问题；一次补跑覆盖当日全部已过未触发的时段。
- 修复仅修改站点网址大小写或末尾斜杠时清空已有账号流程和资源的问题。
- 多账号站点的验证级别改为取全部已完成账号中最弱的一级。
- 「设为签到按钮」同时切换为点击模式；修复内置浏览器右键菜单在站外页面开启拾取时的未处理错误。

## [1.24.2] - 2026-12-31

- 修复资源管理未识别账号自定义查余额流程、仍提示设置验账规则的问题。显示流程配置状态并提供打开入口，按账号隔离。

## [1.24.1] - 2026-12-30

- 流程编辑器页头分别显示已生效的签到来源、未保存模式和自动签到调度状态。站点抽屉明确说明共享签到规则、Recipe DSL 与账号流程的作用范围。

## [1.24.0] - 2026-12-30

- 「资源中心」并入「站点工作台」。启动时默认打开「签到管理」，切换到「资源管理」可按账号查看、刷新余额或打开网站。两个视图共享搜索词，保留各自的筛选条件和站点勾选。
- 在签到列表点击余额或「登记余额」即可编辑对应账号的资源资料。两个视图统一展示最近的余额记录，按账号提示余额不足、即将到期、过期和长期未更新。登记与刷新不影响签到结果。

## [1.23.0] - 2026-12-29

- 账号流程的「条件判断」新增「弹窗是否出现」。标记弹窗内固定可见的元素后，自动弹出时可直接处理，超时仍未出现时可按「不满足」路径点击打开。支持页内对话框和同源多层嵌入页，列表和蓝图均可配置。已有判断方式保持不变。
- 页面未响应、嵌入页无法读取或匹配到多个页面时，流程会停止并提示原因。修复弹窗内容动态加载后，后续步骤因沿用旧缓存而找不到目标的问题。

## [1.22.0] - 2026-12-29

- 内置浏览器的「快速设置」支持手动拾取并高亮 Turnstile 验证组件。检查结果仅供查看，录制和自动签到仍不会操作验证组件。账号流程继续限定在同源页面。
- 修复「完整测试」沿用当前网页状态，导致列表重新打开站点后执行结果不同的问题。两者现在从同一起始页执行签到。单步和从此步测试保留当前页面。
- 修复弹窗或按钮文案尚未加载时条件判断立即走入「不满足」分支的问题。条件判断默认最多等待 2 秒，可在步骤属性中修改。执行记录显示可见数和符合数，页面没有响应时不会按未命中继续操作。

## [1.21.0] - 2026-12-29

- 流程步骤新增「高亮目标」，可查看可见数量、符合条件的数量和所在页面。调试失败后自动选中出错步骤。在蓝图里拾取、录制、高亮或测试时会切回网页。
- 修复「今日已签」和「确认成功」在多个按钮中只有一个符合文字时仍报目标不唯一的问题。两种确认步骤都需要状态文字。旧配置保留，缺少文字时会在执行前提示补充。
- 新拾取和录制的步骤记录完整的同源嵌入页层级，支持多层弹窗内的开放 Shadow DOM。指定页面缺失时不会改用其他页面，多个页面无法区分时会提示冲突。旧版未限定页面的目标可通过重新标记缩小范围。
- 页面动画导致目标短暂重复时会在超时内重新检查。点击前检查外层遮罩，页面切换不回复时可取消或按时结束。提交后没有确认结果的操作保留待核实状态，避免重复提交。

## [1.20.1] - 2026-12-29

- 修复蓝图节点拖动时停在原地、松手后才跳到目标位置的问题。节点与相邻连线实时跟随，松手后将坐标写入草稿，切换步骤操作保留位置。
- 画布只渲染视口附近的节点与连线，小地图保留全图。实线表示指定路径，虚线表示按顺序继续，空闲时停止连线动画。自动布局后适应全图，添加节点时定位到新节点。
- 修复分支标签重叠及断线后属性栏仍显示“下一步”的问题。断开的路径显示为“结束当前路径”，可重新连线或选择“下一步”恢复顺序执行。

## [1.20.0] - 2026-12-28

- 重构自动化工作区，明确全局设置、本站共享规则和当前账号流程的作用范围。流程模式下的拾取结果只会创建或更新当前账号流程，不再显示可能误改共享签到规则的操作入口。
- 将流程图升级为蓝图式节点画布，支持节点添加、拖动、自动布局、缩放、平移、小地图、条件分支端口和连线断开。画布与列表、属性面板共享同一份流程草稿。
- 流程控制流改为完整无环图校验，支持连回前面节点的合法路径和显式结束路径，并保留旧版未显式连线流程的顺序执行兼容。

## [1.19.1] - 2026-12-28

- 修复同一按钮变灰或禁止鼠标交互后无法再次拾取的问题。判断、提交和确认步骤可以分别标记同一按钮。拾取时拦截鼠标松开事件，避免误触网页操作。
- 流程点击会等待临时遮罩消失，按钮仍被遮挡时不预记提交。支持响应按下或松开的按钮，控件自行触发点击或切换状态后停止后续点击。
- 修复提交型输入按钮被识别为填写步骤的问题，优先使用稳定的按钮定位，减少文案变化导致的匹配失败。

## [1.19.0] - 2026-12-28

- 流程编辑器显示配置站点与当前页面的来源。首页或同源签到页发生符合条件的服务器重定向时，可以核对地址并确认更新，保留各账号流程、资源和当前草稿。更新不会触发签到。
- 统一流程拾取、录制、调试和正式执行的同源校验，避免误选跨域子页面的同名按钮。页面或配置在确认期间发生变化时取消更新。

## [1.18.1] - 2026-12-28

- 修复录制导入的点击步骤携带多余字段，导致签到流程无法保存或测试的问题。
- 流程超时输入离开焦点时自动调整到 0.1 至 300 秒，分别提示超时与重试次数错误。

## [1.18.0] - 2026-12-27

### Fixed

- 余额读取改为只保存当前余额，不再因为余额不变、增加或减少判定签到失败。日志、签到列表、流程测试和资源中心统一展示当前余额。
- 余额读取失败时保留已有业务签到结果，避免把“余额未增加”误报为签到失败。

## [1.17.0] - 2026-12-26

### Added
- Recipe 动作链可调用当前账号的登录、签到或查余额流程，并沿用取消、日志和提交保护；调用结果未验证时停止后续动作。

### Fixed
- 修复流程成功标记只能读取普通元素文本的问题，支持读取按钮 input value 与 ARIA 标签；成功和已签标记现在需要匹配明确状态文案。

## [1.16.0] - 2026-12-26

### Added
- 流程编辑器统一当前账号的拾取与录制草稿入口，支持流程图视图和已签到分支模板。录制的填写值不会导入账号流程。
- 保留本站共享规则的快速设置入口，并明确流程草稿与共享规则的作用范围。

## [1.15.0] - 2026-12-25

### Added
- 内置浏览器新增「流程」。按账号主动标记网页元素，分别编排登录、签到和查余额步骤，支持条件分支、调用流程、重新标记、拖动排序、复制和分步测试。
- 每个账号可独立选择内置或自定义自动化。自定义签到接入日常调度和执行日志，可记录签到前后余额变化。独立运行查余额会更新资源中心。
- 账号密码步骤只引用本机保存的凭据。流程仅保存在本机，自动操作限同源网页。测试会实际操作网页，请将领取动作设为「提交签到」以便追踪提交状态。

### Fixed
- 修复内置浏览器视图尚未显示时，单步调试能检测到目标却无法点击的问题。
- 区分用户指定的失败分支和提交后结果未知。明确失败时记录对应步骤，结果未知时阻止重复提交。

## [1.14.1] - 2026-12-24

### Fixed
- 修复网页拾取余额后资源中心未记录金额的问题。保存时重新核对标签页、账号和目标，将可识别的当前余额与验账规则一并写入本机。
- 修复深层相似卡片容易同时命中的问题。目标缺失或重复时保留原配置并提示重拾，签到验账也会跳过歧义读数。

## [1.14.0] - 2026-12-24

### Added
- 资源中心按站点和账号展示余额、来源、采集时间以及今日和近七天已验账收益。支持登记用途、低余额预警和到期日，按用途搜索，按账号打开站点。
- 已配置同源只读 GET 余额接口的账号可主动刷新余额。手录和查询仅更新本机资源信息。
- 工作台新增「演示接入」。用网址创建独立会话，本人登录后演示本站点击，可选择必要步骤，拾取成功提示或余额。次日起在正常执行时验证一次，成功并确认后切换为自动签到。

## [1.13.1] - 2026-12-24

### Fixed
- **修复源站 IP 地区封锁页被误判为 Cloudflare 验证并弹窗空等的问题**：在 [cloudflare.ts](src/main/engine/cloudflare.ts) 与 [site-executor.ts](src/main/engine/site-executor.ts) 中新增地区封锁页识别（覆盖 `Service Unavailable in Your Region`、`IP Geolocation by DB-IP` 及常见中英文地区限制文案），命中后不再静默等待或弹出 Cloudflare 人工验证窗，直接快速失败并明确提示切换代理节点。

## [1.13.0] - 2026-12-24

### Added
- 签到和登录前点击支持等待唯一可操作目标、精确文字与备用定位。内置浏览器新增录制检查、单步点击、重新拾取、动作复用及恢复上一份已确认规则。
- 批量任务按账号保存当日重试状态。提交前的网络中断和页面超时可在空闲时自动重试。设置中新增「身份恢复后自动补跑」和「仅异常时通知」，均默认关闭。
- 工作台新增「处理今日待办」。半自动站点可录制签到点击，次日起在正常签到时验证一次，验证通过后由用户确认切换。
- 站点健康面板新增同账号七日对照、异常诊断、成功与失败步骤对比、业务确认率及已验账收益。

### Fixed
- 排除点击前已有的提示和延迟加载的规则说明，明确失败优先。手动确认只影响当前账号，未完成的账号不会被另一账号的成功掩盖。
- 提交后结果未知时仅核对状态或余额，保留中断前的余额基线。查询限制为同源，禁止重定向、带身份凭据的 URL 和已知 GET 签到路径。使用异源余额接口的旧配置需调整。

## [1.12.2] - 2026-12-24

### Fixed
- **修复只录制签到动作链时，站点掉线后回放提示「未找到点击目标」的问题。** 登录前步骤可以留空。若首个录制目标未出现且页面有可见的登录入口，程序会按站点配置先登录，再执行签到动作链。启用余额验账时，会在补登录后读取签到前余额。

## [1.12.1] - 2026-12-23

### Fixed
- **修复批量签到偶发卡在单站、后续站点无法继续执行的问题**：人工验证只占所属任务的执行槽，批量延后进入人工队列，OAuth 预检等待不再占用执行槽。浏览器页面长时间无进展时会自动结束并释放窗口，已可能提交的任务记录为待确认并保留余额基线，恢复流程可继续只读核对。

## [1.12.0] - 2026-12-23

### Added
- **内置浏览器工具栏新增一键「自动登录」与即时中止能力**：
  - 新增 [embedded-browser-login.ts](src/main/engine/embedded-browser-login.ts) 并在 [embedded-browser.ts](src/main/engine/embedded-browser.ts) 集成 `autoLoginActiveTab()` / `cancelAutoLogin()`：将当前 `WebContentsView` 无缝适配至现有 `performOAuthLogin`、`performPasswordLogin` 与 Cloudflare 过盾逻辑，完整复用协议框勾选、折叠账密展开、OAuth 弹窗授权及主进程密码解密（严禁向渲染进程暴露密码）；
  - 新增 `EMBEDDED_BROWSER_AUTO_LOGIN` IPC 通道（[ipc.ts](src/shared/ipc.ts)、[register-handlers.ts](src/main/ipc/register-handlers.ts)）及 [EmbeddedBrowserView.tsx](src/renderer/components/EmbeddedBrowserView.tsx) 工具栏「自动登录 / 停止登录」按钮与状态提示条，仅对非纯手动站点显示，并在切换标签或关闭浏览器时自动中止在途登录。

## [1.11.0] - 2026-12-22

### Added
- **新增全局 AI 提示词库（Prompt Vault）与站点关联提示词管理**：
  - **独立原子存储与安全契约（[types.ts](src/shared/types.ts)、[prompt-utils.ts](src/shared/prompt-utils.ts)、[repository.ts](src/main/storage/repository.ts)）**：提示词作为独立于站点的全局实体持久化在 `<dataDir>/prompts.json`（沿用临时文件原子替换与 `.bak` 损坏恢复机制），支持标题、正文、多标签、置顶与可选 `siteId` 关联；删除关联站点时自动保留提示词并解除关联，防止误删；
  - **侧边栏独立「提示词库」视图（[PromptsView.tsx](src/renderer/components/prompts/PromptsView.tsx)、[PromptEditorDialog.tsx](src/renderer/components/prompts/PromptEditorDialog.tsx)、[prompts.css](src/renderer/styles/prompts.css)）**：左侧导航新增懒加载「提示词库」入口与顶栏「新建提示词」按钮，提供 `Ctrl+K` 全文搜索、范围（全部/全局通用/已置顶）与标签胶囊筛选、置顶切换及醒目的一键复制（带「已复制」状态反馈）；
  - **站点编辑抽屉联动、搜索与完整备份迁移（[SiteDrawer.tsx](src/renderer/components/site-drawer/SiteDrawer.tsx)、[SitesWorkspace.tsx](src/renderer/components/sites/SitesWorkspace.tsx)、[backup-utils.ts](src/shared/backup-utils.ts)）**：编辑站点抽屉底部新增可折叠「关联提示词」分区，支持一键复制与快捷新增；站点工作台 `Ctrl+K` 可检索关联提示词内容；完整备份导出、导入预览、冲突策略与迁移前检查点回滚全面覆盖 `prompts.json`。

## [1.10.0] - 2026-12-22

### Added
- **新一代 HTTP-First 高性能签到引擎、双通道调度器、WAL 日志持久化与低内存托盘常驻**：
  - **自动协议学习与自愈降级（[fast-path-learner.ts](src/main/engine/fast-path-learner.ts)、[dom-inspect.ts](src/main/engine/dom-inspect.ts)、[site-executor.ts](src/main/engine/site-executor.ts)）**：点击签到成功后自动识别同源确定性非验证码签到接口并缓存为 HTTP 快路径，次日起免开 `BrowserWindow` 直接经 `ses.fetch` 执行；命中登录失效或 Cloudflare 质询时自动清理缓存并降级浏览器窗口自愈；
  - **双通道并发池与懒预检门禁（[concurrency-utils.ts](src/shared/concurrency-utils.ts)、[checkin-orchestrator.ts](src/main/engine/checkin-orchestrator.ts)）**：批量签到拆分为 HTTP 通道（跨域名最高 16 路并发）与 Browser 通道（1..3 路并发），同域名保持严格串行；Stage-0 OAuth 预检改为按 Provider 维度的懒门禁 Promise，独立的账密与 HTTP 站点零等待立即起飞；
  - **批内 Append-Only WAL 持久化与事件驱动唤醒（[run-wal.ts](src/main/storage/run-wal.ts)、[repository.ts](src/main/storage/repository.ts)、[cloudflare.ts](src/main/engine/cloudflare.ts)）**：批跑中以单行 NDJSON 追加替代每站 3 次全量 JSON 原子重写，批末统一原子压实并清理，重启自动重放并容忍断电截断尾行；`smartSettleWait`、点击结果等待与 Cloudflare 清除检测全面转为 0ms 预检 + 页内 `MutationObserver` / 导航事件即时唤醒，消除固定 `sleep` 空转；
  - **托盘常驻内存按需回收（[index.ts](src/main/index.ts)）**：批跑后默认将闲置执行窗口池缩容至 0；开机 `--hidden` 静默启动免建主窗口，关闭最小化到托盘空闲 30 秒后自动回收主窗口渲染进程，点击托盘即时重建。

## [1.9.0] - 2026-12-22

### Added
- **更新说明可读排版渲染与跨版本中间历史汇总**：
  - 新增纯离线、零外链依赖的安全 Markdown 解析器 [release-notes-parser.ts](src/shared/release-notes-parser.ts) 与展示组件 [ReleaseNotesView.tsx](src/renderer/components/settings/ReleaseNotesView.tsx)，将 GitHub Releases 更新日志中的 `### Added / Fixed / Changed` 标题自动本地化为中文分区标题，并将嵌套列表、加粗、行内代码与相对/外链文本渲染为清晰可读的界面元素（不再直接暴露原始 Markdown 语法）；
  - 在 [app-updater.ts](src/main/utils/app-updater.ts) 与 [update-utils.ts](src/shared/update-utils.ts) 中新增跨版本历史汇总：当用户跳过多个版本升级时，自动补充拉取 `/releases` 列表并筛选出 `当前版本 < v <= 最新版本` 的全部正式中间版本（过滤草稿与预发布、按新到旧排序），在 [UpdateSettingsSection.tsx](src/renderer/components/settings/UpdateSettingsSection.tsx) 与 [ActionBanner.tsx](src/renderer/components/ActionBanner.tsx) 中完整呈现最新版本及全部中间版本的历史更新记录；单补丁相邻升级自动跳过多余列表请求且在接口受限时优雅降级。

## [1.8.4] - 2026-12-22

### Fixed
- **修复程序卡住时点击系统托盘「退出 SiteSign」无法退出进程的问题**：
  - 新增退出协调器 [app-shutdown.ts](src/main/utils/app-shutdown.ts) 并接入 [index.ts](src/main/index.ts)：将优雅等待任务停机超时由 30 秒收敛至 3 秒，超时后主动强毁卡住的执行/登录/内置浏览子窗口，并对 `flushAsync()` 增加 3 秒超时与同步刷盘降级，彻底消除原逻辑在超时或异常时回滚退出状态导致程序关不掉的死锁；
  - 退出阶段主动销毁系统托盘与主窗口（绕过卡死渲染页的 `beforeunload`），并新增托盘二次点击立即强制退出（`app.exit(0)`）及常规退出 1.5 秒硬退出兜底；
  - [identity-manager.ts](src/main/session/identity-manager.ts) 新增 `abortAllChecks()`，退出时同步中止在途身份检测与后台保活探测；[embedded-browser.ts](src/main/engine/embedded-browser.ts) 销毁内置标签页时传入 `{ waitForBeforeUnload: false }` 避免第三方网页拦截退出。

## [1.8.3] - 2026-12-21

### Changed
- **全链路性能优化（渲染进程、内置浏览器与主进程磁盘 I/O）**：
  - **渲染进程减负与 memo 修复（[App.tsx](src/renderer/App.tsx)、[SitesWorkspace.tsx](src/renderer/components/sites/SitesWorkspace.tsx)、[LogsView.tsx](src/renderer/components/logs/LogsView.tsx)、[health-utils.ts](src/shared/health-utils.ts)）**：收敛 `App.tsx` 中 `useMemo` 细粒度依赖并将 7 天健康聚合合并为单次计算下发；修复 `TopBar` 回调击穿 `memo`、`AppSidebar` 改订阅已完成账本、`SitesWorkspace` 在隐藏态跳过重渲染；复用模块级 `Intl.Collator('zh-CN')` 与 OAuth 故障正则；日志列表增加分页加载及 `content-visibility: auto`；
  - **内置浏览器后台节流与零闲置轮询（[embedded-browser.ts](src/main/engine/embedded-browser.ts)、[useAppStore.ts](src/renderer/hooks/useAppStore.ts)、[dom-helpers.ts](src/main/engine/dom-helpers.ts)、[app-updater.ts](src/main/utils/app-updater.ts)）**：隐藏标签页自动启用 `setBackgroundThrottling(true)`，为下载进度 IPC 增加 150ms 节流并将拾取/录制兜底轮询放宽至 400ms；午夜跨日刷新改为指向次日 `00:00:01` 的单次定时器，`waitForIdle` 改为事件唤醒，减少空 Shadow DOM 全树扫描频率；旧安装包延迟清理改为 `fs/promises` 异步执行；
  - **消除重复写盘与快照 IPC 瘦身（[repository.ts](src/main/storage/repository.ts)、[checkin-orchestrator.ts](src/main/engine/checkin-orchestrator.ts)、[register-handlers.ts](src/main/ipc/register-handlers.ts)）**：跟踪在途写入版本以消除 `addRun() + flushAsync()` 及 `daily-status.json` 重复双写，跳过未变化的 `recovery.json` 写入；对单站落盘日志设界（最多 80 条、单条 500 字符），`GET_SNAPSHOT` 仅对最近 20 条记录携带完整步骤日志，更早记录按需通过新增 `GET_RUN_DETAIL` IPC 懒加载详情。

## [1.8.2] - 2026-12-21

### Fixed
- **站点工作台点击站点地址进入内置浏览器后返回，搜索、筛选、勾选与滚动位置被重置**：[App.tsx](src/renderer/App.tsx) 让 [SitesWorkspace.tsx](src/renderer/components/sites/SitesWorkspace.tsx) 切换页面时保持挂载仅隐藏（`Ctrl+K` 在隐藏期间不再抢焦点），并记录与恢复工作台滚动位置；E2E 新增搜索词跨页面保留断言。

## [1.8.1] - 2026-12-21

### Fixed
- **修复点击「停止任务」无法立即中断任务且缺少状态反馈的问题**：
  - 在 [concurrency-utils.ts](src/shared/concurrency-utils.ts) 新增 `raceWithAbort`，并在 [runner-window.ts](src/main/engine/runner-window.ts)、[cloudflare.ts](src/main/engine/cloudflare.ts)、[balance-verifier.ts](src/main/engine/balance-verifier.ts)、[identity-manager.ts](src/main/session/identity-manager.ts) 与 [site-executor.ts](src/main/engine/site-executor.ts) 中全面透传 `AbortSignal`，取消时立即调用 `webContents.stop()` 并释放窗口租约，解决页面加载（30s 超时）或 `executeJavaScript` 挂起期间无法立即停止的问题；
  - 修复 `navigate()` 因中止触发 `ERR_ABORTED` 被错误吞掉、以及 Stage-0 身份预检或试运行取消时误记状态的问题；
  - 在 [types.ts](src/shared/types.ts) 与 [checkin-orchestrator.ts](src/main/engine/checkin-orchestrator.ts) 新增 `ActiveRunState.cancelling` 并在点击停止时即时广播，[TopBar.tsx](src/renderer/components/TopBar.tsx)、[ActionBanner.tsx](src/renderer/components/ActionBanner.tsx)、[LiveLogsPanel.tsx](src/renderer/components/logs/LiveLogsPanel.tsx) 同步展示「停止中...」状态并防重复点击，[SiteDrawer.tsx](src/renderer/components/site-drawer/SiteDrawer.tsx) 在试运行期间新增「停止试运行」按钮。

## [1.8.0] - 2026-12-17

### Changed
- **全界面重构为 macOS 原生质感侧边栏桌面控制台**：
  - **经典桌面双栏骨架（[AppSidebar.tsx](src/renderer/components/AppSidebar.tsx)、[TopBar.tsx](src/renderer/components/TopBar.tsx)、[App.tsx](src/renderer/App.tsx)）**：将原先顶部堆叠的全宽导航栏与横向身份长条重构为左侧固定 macOS 侧边栏（`236px` / 窄窗 `206px`，内聚主导航、Linux.do / GitHub 紧凑身份状态卡与今日完成进度）+ 右侧 `52px` 精简毛玻璃统一顶栏，显著释放主工作台首屏视野；进入「内置浏览」时左侧栏自动收窄为 `64px` 图标轨以最大化网页宽度；
  - **温润瓷白浅色与细腻石墨深色分层（[tokens.css](src/renderer/styles/tokens.css)、[base.css](src/renderer/styles/base.css)）**：引入浅色瓷白（`#f2f3f6` 侧栏 / `#f7f8fa` 画布 / `#ffffff` 卡片）与深色石墨黑（`#141518` / `#191a1e` / `#202227` / `#2e3139`）分层质感与标准化柔和投影 Token，告别生硬纯黑对比；修复 Windows 中文字体在负字距与全列加粗下的厚重黏连；
  - **站点列表去后台表格化精修（[SitesWorkspace.tsx](src/renderer/components/sites/SitesWorkspace.tsx)、[SiteTableRow.tsx](src/renderer/components/sites/SiteTableRow.tsx)、[workspace.css](src/renderer/styles/workspace.css)）**：新增纯离线 30px 域名首字母徽章、柔和绿紧凑开关（让 Apple Blue 专注主 CTA）、无硬边框圆点状态指示（`● 已签到`）、精简网址展示与悬停亮起的静默次级操作图标；
  - **全子视图细节统一（[LogsView.tsx](src/renderer/components/logs/LogsView.tsx)、[SettingsView.tsx](src/renderer/components/settings/SettingsView.tsx)、[drawer.css](src/renderer/styles/drawer.css)、[browser.css](src/renderer/styles/browser.css)）**：执行日志历史列表新增批次语义状态点与时间线详情；设置页取消重复双侧边栏，改为顶部单行 macOS 偏好标签条 + 与副标题同行对齐的实时搜索框；编辑抽屉升级为圆角悬浮 macOS 面板并支持渐进式 `base-select` 品牌下拉菜单；内置浏览器升级为悬浮标签胶囊与自定义箭头下拉选择器。

## [1.7.2] - 2026-12-17

### Fixed
- **更新完成后自动安全清理历史安装包与残留临时文件**：
  - 在 [update-utils.ts](src/shared/update-utils.ts) 新增 `extractInstallerVersionFromFileName`，采用严格文件名白名单仅匹配 `SiteSign-<semver>-*.{exe,dmg,AppImage,deb}` 安装包，彻底跳过站点配置、备份 JSON、普通文件及子目录；
  - 在 [app-updater.ts](src/main/utils/app-updater.ts) 新增 `cleanupStaleInstallers()` 与启动延迟清理 `scheduleStartupCleanup()`（[index.ts](src/main/index.ts) 启动后 5 秒执行，避开 Windows NSIS 安装器退出瞬间的文件锁，且不依赖「启动自动检查更新」开关），自动删除 `userData/updates/` 目录下版本号 `<=` 当前运行版本的历史安装包及非活跃残留 `.part` 文件；
  - 在检查更新及新版本下载校验落盘完成后同步清理被取代的旧缓存安装包，仅保留尚未安装的最新版缓存，且全程严禁触碰 `userData/` 下的任何站点配置、日志、Cookie 与会话数据。

## [1.7.1] - 2026-12-17

### Fixed
- **严格遵循 [design.md](design.md) 重塑全界面视觉体系并建立静态与运行时防回归守卫**：
  - **纯正中性材质与色彩对齐**：将全站 Token（[tokens.css](src/renderer/styles/tokens.css)）重构为两层语义体系，浅色模式对齐 Parchment 画布（`#f5f5f7`）+ Pure White 卡片（`#ffffff`）+ Pearl 按钮（`#fafafc`）+ Hairline（`#e0e0e0`），深色模式对齐 Pure Black 画布（`#000000`）+ 中性深灰微阶瓦片（`#252527` / `#272729` / `#2a2a2c`），移除偏蓝灰背景色调；单品牌交互色严格收敛为 Action Blue（`#0066cc`）、Focus Blue（`#0071e3`）与仅用于深色表面的 Sky Link Blue（`#2997ff`），同时补充 `@media (forced-colors: active)` 高对比度系统色适配；
  - **清除全站装饰性渐变与界面投影**：移除 `body` 径向环境光晕、主按钮/开关/进度条/身份条/内置浏览器工具栏及 [BrandIcon.tsx](src/renderer/components/BrandIcon.tsx) 中的全部装饰性渐变；彻底移除顶栏、卡片、按钮、输入框与胶囊上的投影，仅在日志失败截图证据 `.evidence-img` 保留规范唯一的产品图像投影（`3px 5px 30px 0 rgba(0, 0, 0, 0.22)`），并将顶栏精确校准为 52px `sub-nav-frosted`（`saturate(180%) blur(20px)`）；
  - **统一字重阶梯、圆角语法与跨视图组件状态**：全站清除违规 `font-weight: 500`（严格遵守 `300 / 400 / 600 / 700` 阶梯）与非标准圆角（如 `14px`），统一全部搜索输入为 Pill（`9999px`）、卡片为 `18px`、次按钮为 `11px`、顶栏与筛选分段为统一平面胶囊轨道；修复日志视图分段按钮图标与文案贴靠、960px 窄窗设置页横栏多余滚动条与抽屉半透明透字问题；工作台批量操作栏（[SitesWorkspace.tsx](src/renderer/components/sites/SitesWorkspace.tsx)）改为勾选站点后按需浮现，释放主列表首屏视野；
  - **防回归守卫**：新增 [design-spec-css.test.ts](tests/unit/design-spec-css.test.ts) 与 E2E 运行时断言（[app.e2e.spec.ts](tests/e2e/app.e2e.spec.ts)），自动拦截渐变、违规投影、字重 `500` 与非规范圆角回归。

## [1.7.0] - 2026-12-17

### Added
- **内置浏览器全面升级（多标签、OAuth 弹窗兼容、拾取 2.0、步骤录制与会话/调试工具）**：
  - **多标签池与同站多账号切换**：[embedded-browser.ts](src/main/engine/embedded-browser.ts) 升级为最多 5 个并存 `WebContentsView` 的多标签池（按 `siteId + accountId` 缓存并采用保护手动签到页的 LRU 淘汰策略），支持顶栏快速切换标签、中键/按钮关闭单页而不丢弃其他站点状态，并在多账号站点下支持直接切换子账号会话分区；
  - **弹窗 OAuth 兼容与剪贴板安全放行**：`setWindowOpenHandler` 自动识别 OAuth/SSO 授权弹窗并放行同分区受控子窗口以完整保留 `window.opener.postMessage` 通信；[browser-session.ts](src/main/session/browser-session.ts) 在保持敏感权限严格拦截的前提下按需放行 `clipboard-sanitized-write`，解决网页内「复制 API Key / 口令」按钮静默失效问题；
  - **原生右键菜单、快捷键、查找、缩放与独立 DevTools**：接入原生右键菜单（导航/剪贴板/复制或外跳链接/拾取元素/审查元素）、页面焦点内快捷键（`Ctrl+F` 页内查找、`Ctrl+R/F5` 刷新、`Ctrl+/-/0` 缩放、`Alt+←/→` 前进后退、`F12` 独立 DevTools）、工具栏加载进度条与停止加载、断网/失败错误恢复条与 `will-download` 下载进度提示条；
  - **元素拾取器 2.0 与连续步骤录制**：[embedded-browser-scripts.ts](src/main/engine/embedded-browser-scripts.ts) 将主框架拾取与录制迁入 Electron Isolated World 99 并辅以 180ms 跨 frame 安全轮询，彻底免疫目标站重写 `console.debug` 劫持；支持切换备选选择器时在页面实时绿色高亮所有匹配节点并显示唯一/多项命中计数、支持一键绑定「余额验账（`verify.selector`）」；新增非阻塞「连续录制步骤」模式（自动合并连续输入并过滤密码明文），支持撤销、清空并一键保存为签到动作链或登录前步骤；
  - **单站会话管理面板**：展示当前会话分区、站点 Cookie 数量与 `cf_clearance` 有效性，支持「清当前站登录态（保留 CF 盾并刷新）」与「同步 CF 盾到同站其他子账号分区」。

## [1.6.0] - 2026-12-16

### Changed
- **设置页重构为 macOS 风格双栏分类导航架构**：
  - 将原先单列长瀑布流设置页重构为**左侧吸顶分类导航栏 + 右侧聚焦内容区**（宽屏最大宽度收敛至 `1220px`，`<= 980px` 窄窗自动切换为单行水平胶囊标签栏），并在进入设置页时隐藏全局身份健康条以释放首屏视野；
  - 按使用频率与业务职责重新梳理为 5 个分组并实时展示状态摘要角标：**定时与自动化**（默认首屏，参与自动签到站点卡片新增「全部 / 已排除」快捷筛选）、**执行与过盾**（批量并发改为 `1 串行 / 2 推荐 / 3 极速` 分段单选，收纳身份保活间隔，并将 CF 静默/Hard/Idle 三项超时参数与调试常显窗口默认收进原生 `<details>` 渐进折叠区）、**托盘与通知**、**数据与维护**（备份/导入/仅导出站点/检查点改为结构化图文行，日志保留天数归位至存储管理，清除登录态 Cookies 隔离至红色「危险操作」区并增加二次确认）、**软件更新**（有新版本时侧边栏高亮版本角标，点击顶部更新横幅「查看详情」自动直达该分组）；
  - 新增**跨分组实时搜索**（[settings-search.ts](src/renderer/components/settings/settings-search.ts)），支持多关键字即时跨分类筛出并直接操作匹配项，同时自动展开命中的高级折叠面板。

## [1.5.1] - 2026-12-16

### Fixed
- 修复构建后磨砂玻璃模糊失效以及列表滚动时双层悬浮栏叠压导致的界面杂乱问题：
  - 清理样式表中排在标准 `backdrop-filter` 之后的冗余 `-webkit-backdrop-filter` 声明，避免 Vite 8（LightningCSS）压缩 CSS 时丢弃标准 `backdrop-filter` 导致 Electron / Chromium 下所有磨砂层退化为无模糊半透明（`backdrop-filter: none`）；
  - 取消身份进度条容器 `.shell-band` 的第二层吸顶定位，仅保留顶部单行导航栏（52px）吸顶并在 `html` 上设置 `scroll-padding-top: 64px`，消除顶栏与身份条之间的透光缝隙与滚动叠字；
  - 校准深浅主题磨砂底色不透明度与模糊半径，为四类顶部提示横幅补充高可读磨砂底色及 `prefers-reduced-transparency` 降级，移除抽屉头尾与表头的冗余双层模糊；
  - 在 E2E 视觉规范检查中新增顶栏 `backdrop-filter: blur(...)` 实际生效与 `.shell-band` 非吸顶防回归断言。

## [1.5.0] - 2026-12-16

### Added
- **GitHub Releases 版本检测与应用内下载更新**：
  - 新增纯函数模块 [update-utils.ts](src/shared/update-utils.ts) 与主进程更新服务 [app-updater.ts](src/main/utils/app-updater.ts)，支持拉取 `juzhiqiang/site-sign` 的 GitHub Releases 最新正式版本、标准 SemVer 版本号比对、受信任 GitHub 域名白名单校验（严格限制 `https://github.com` / `api.github.com` / `*.githubusercontent.com`），并兼容开发/未打包环境正确读取 `package.json` 版本号；
  - 按当前操作系统、CPU 架构与运行形态（Windows NSIS 安装版 / Windows 便携版 `PORTABLE_EXECUTABLE_FILE` / macOS arm64 & x64 `.dmg` / Linux `.AppImage` & `.deb`）自动匹配最佳安装包；
  - 支持应用内流式原子下载到 `%APPDATA%\site-sign\updates\`（`.part` 临时文件写入 + 大小校验后原子重命名），实时推送下载进度、支持随时取消下载，以及一键启动安装（Windows NSIS 安装包自动唤起并平稳退出主进程以便覆盖安装且保留既有数据与安装盘符，macOS 打开 `.dmg`，Windows 便携版与 Linux 在文件管理器中定位安装包）；
  - 新增零参安全 IPC 通道（`CHECK_FOR_UPDATES`、`DOWNLOAD_UPDATE`、`CANCEL_UPDATE_DOWNLOAD`、`INSTALL_UPDATE`、`OPEN_RELEASE_PAGE`、`DISMISS_UPDATE_NOTICE`）与 `autoCheckUpdateOnStartup` 设置项（默认开启启动后延迟静默检查，失败不打扰）；
  - 在「定时与设置 -> 软件版本与 GitHub 更新」提供版本状态卡片、手动检查更新、更新日志预览、下载进度条与下载/取消/安装/打开发布页操作，并在检测到新版本或下载完成时展示可关闭的顶部更新提示条。

## [1.4.0] - 2026-12-16

### Added
- **站点「参与自动签到」独立开关（`autoCheckin`）**：
  - 在 `SiteConfig` / `SiteUpsertInput` 新增 `autoCheckin?: boolean`（默认参与，兼容全部既有配置与备份导入导出）；设为 `false` 后该站点将自动排除在**每日定时任务、启动/唤醒漏签补跑与顶部/托盘「一键全部签到」**之外，同时保持启用状态，仍可随时在工作台单行点击「签到」、重试单账号、勾选「运行选中站点」或在内置浏览器中打开；
  - 新增 `TOGGLE_SITE_AUTO_CHECKIN` 与 `TOGGLE_SITES_AUTO_CHECKIN` 原子持久化 IPC 及参数校验，关闭自动签到时同步清理该站残留的跳过补跑提示；
  - 在「定时与设置 -> 每日定时自动签到」中新增**「参与自动签到的站点」集中开关列表**（含实时计数、站点数 > 6 时自动显示搜索筛选、以及「全部开启 / 全部关闭」批量操作）；
  - 在站点编辑抽屉的基础信息区同步提供「参与自动签到」复选框；工作台行内对已排除自动签到的站点展示「不自动」标签并支持在搜索框直接输入 `不自动` 筛选。

## [1.3.6] - 2026-12-15

### Fixed
- 修复程序内置网页点击唤起第三方桌面软件（如 `cherrystudio://`、`ccswitch://`、`cursor://`、`vscode://`、`tg://`、`weixin://`、`tencent://`、`clash://`、`mailto:` 等自定义协议链接）无响应或报错无法打开的问题：
  - 新增外部应用协议安全唤起模块 [external-protocol.ts](src/main/utils/external-protocol.ts)，统一校验 URL 协议合法性并硬拦截高危本机/脚本/网络共享协议（如 `file:`、Windows 盘符路径、`smb:`、`ms-msdt:`、`search-ms:`、`ms-appinstaller:`、`javascript:`、`cmd:`、`powershell:` 等）；
  - 在内置浏览器、可见执行窗与登录窗的 `setWindowOpenHandler`、`will-frame-navigate`、`will-redirect` 及 `did-fail-load (-302)` 上全面接管外部应用协议链接（覆盖同页 `<a>`、`target="_blank"` / `window.open`、`location.href`、隐藏 `<iframe>` 及 HTTP 302 跳转），并保持原网页不被替换；
  - 唤起前弹出原生确认对话框并支持按「来源站点 + 协议」在本次运行期间记住授权，隐藏后台自动签到窗口严格禁止静默唤起外部应用，本机未安装对应软件时通过顶部提示明确告知。

## [1.3.5] - 2026-12-15

### Fixed
- 修复签到按钮、表单或结果提示位于页面内嵌 `<iframe>`（含同源、跨域与 `srcdoc`）中时无法拾取与无法自动检测/点击的问题：
  - 新增跨 frame 枚举辅助 [frame-utils.ts](src/main/engine/frame-utils.ts)，通过 Electron `mainFrame.framesInSubtree` 安全遍历主框架与全部可交互子 frame（自动过滤 Cloudflare Turnstile、reCAPTCHA、hCaptcha 与广告/统计子 frame）；
  - 内置浏览器拾取器向所有可交互子 frame 同步注入与清理高亮浮层（监听 `did-frame-finish-load` 适配懒加载 iframe，鼠标跨 frame 时自动清除残留选框），并在拾取到子 frame 元素时自动生成去除了临时 query 参数的稳定前缀选择器（如 `iframe[src*="host"] >>> #btn` 或 `iframe >>> ...`）；手动签到关键词轮询同步覆盖子 frame；
  - 自动化引擎（`inspectPage`、`inspectPageWithCf`、`startTransientTextObserver`、`clickBySelectorOrText`、`isActionTargetMounted`、`fillSingleInput`、`extractTextFromSelector`、登录辅助与 DOM 余额验账）全面支持跨 frame 聚合检测与 `iframe... >>> ` 定向查询；按文案点击时跨所有 frame 优先匹配 `<button>` 再回退至 `<a>`，避免外层侧边栏「每日签到」导航链接抢点内嵌 iframe 中的真实签到按钮；动态跟踪子 frame 挂载以补装 `MutationObserver` 并刷新点击前正文快照。

## [1.3.4] - 2026-12-15

### Changed
- **全链路性能优化（主进程存储、签到引擎、网络拦截与渲染层）**：
  - **主进程持久化与调度**：`json-store` 缓存已校验原文跳过未篡改旧文件的重复 `JSON.parse` 与递归 schema 校验；`AppRepository` 改用单调版本号消除三倍全量 `JSON.stringify`；批量签到进度与恢复点改为顺序异步落盘（`flushDailyOnlyAsync` / `updateRecoveryStateAsync`），批量站点导入合并为单次原子写入；失败截图读取与启动孤立证据清理异步化；缓存窗口/托盘图标 `NativeImage` 并为定时调度与托盘提供 `getSitesReadonly` 只读视图；
  - **自动化引擎与网络层**：隐藏窗口点击、登录弹窗触发与 OAuth 自动授权合并为单次页内 JS 匹配与事件派发（最坏 30 次串行 IPC 降至 1 次）；找按钮循环外单次安装 `MutationObserver`（复用 Shadow DOM 缓存）；OAuth/账密登录采用导航事件提前唤醒并扩展 `smartSettleWait` 适用范围；`webRequest.onHeadersReceived` 启用原生 `mainFrame` 过滤，隐藏执行窗增加 WebFont 拦截与 O(1) 映射查找，批次结束后主动收缩多余空闲窗口并清理导航超时定时器；并行化后台保活、Cookie 清理与 `cf_clearance` 复制；内置浏览器拾取器采用 `requestAnimationFrame` + `translate3d` 节流并在视图隐藏时暂停手动关键词轮询；
  - **渲染进程与 UI**：将高频 `liveLogs` 拆出独立外部 store（`useSyncExternalStore` + rAF 批处理），避免日志流引起整棵应用树重渲染；通过 `doneDailyStatus` 消除签到瞬态导致的 7 天健康统计全量重算并复用计算结果；历史批次侧边栏预计算并 `memo` 化；启停/删除/清空日志改用本地增量更新替代全量 `getSnapshot()`；时间排序改用字典序替代 `localeCompare`；抽屉遮罩层固定 `backdrop-filter` 仅过渡 `opacity`。

## [1.3.3] - 2026-12-14

### Fixed
- 修复 Linux.do 登录测活超时误判与后台静默保活在 Cloudflare 拦截下失效的问题：
  - `IdentityManager.checkProvider` 不再硬编码 30 秒外层超时，改为根据 `cfAutoWaitSeconds + cfManualTimeoutSeconds + 45s` 动态计算预算，并将阶段 1 快速探测超时收敛至 8 秒，避免阶段 2 过盾或人工点盾被提前掐死误标为「未登录」；
  - 升级后台保活 `probeSilentKeepAlive()`：当 Linux.do 已有会话 Cookie 但 `ses.fetch` 遭遇 HTTP 403/503 Cloudflare 拦截且当前空闲无签到任务时，自动使用纯隐藏窗口（`deferToManualQueue: true`，不弹窗、不发提醒）静默通过 JS Challenge 刷新 `cf_clearance` 并校验 `/session/current.json` 更新顶栏状态；若需人工点盾则安静跳过不误报掉登；启动后短延迟执行一次初始静默探测并增加并发互斥保护；
  - `CHECK_ALL_IDENTITIES` 透传用户的 Cloudflare 等待与超时设置；阶段 2 明确区分 Cloudflare 拦截（HTTP 403/503）与真实会话失效；顶栏 `IdentityHealthStrip` 区分显示「检测超时 / 需过盾重试」并在悬停提示中展示具体错误或上次测活时间。

## [1.3.2] - 2026-12-13

### Fixed
- 修复补跑先前因 OAuth 掉登跳过的站点后，顶部仍残留「Linux.do / GitHub 已恢复登录，可立即补跑先前跳过的 N 个站点」且无法关闭的问题：
  - `CheckinOrchestrator` 在站点实际执行完毕（无论最终状态为 `success`、`already_signed`、`failed`、`need_manual`、`unverified` 还是 `interrupted`，只要不再是 `auth_required` / `cancelled`）、当日已幂等跳过、手动标记已签、停用或删除时，均自动将其移出 `skippedByProvider` 并同步清理 `readyToResumeProviders`，后续保活检查不会再把已补跑的提醒条复活；
  - 新增 `CLEAR_SKIPPED_SITES` IPC 及参数校验，为顶部「已恢复登录可补跑」与「未登录已跳过」提醒条补充「关闭」按钮，点击后在主进程彻底清空对应平台的跳过提醒状态。

## [1.3.1] - 2026-12-13

### Fixed
- 修复站点在连续失败后通过「标记已签」或内置浏览器手动签到自动识别完成当日签到，工作台与 7 天健康面板仍提示「连败 N 次」的问题：
  - 新增统一手动签到落账辅助 [manual-completion.ts](src/main/engine/manual-completion.ts)，手动标记或关键词自动识别已签时同步写入今日状态账本与 `manual_mark` 历史执行记录并实时推送给前端（多账号站点按启用子账号分别记录，确保跨日与重启后连败计数均保持清零）；
  - `computeSiteHealthSummaries` 兼容结合当日已确认的 `dailyStatus`（防重复计数，且不掩盖多账号站点中的其他失败子账号），对更新前今日已手动标记的旧记录也能立即消除残留的「连败 N 次」提示。

## [1.3.0] - 2026-12-12

### Added
- **内置浏览器拾取元素直连登录前动作链**：在内置浏览器「拾取元素」结果栏中新增 **「登录前步骤」** 一键应用按钮（`btn-append-pre-login-step`），拾取页面上的折叠按钮、自定义 `<div>` Tab、复选框或输入框后可直接追加为 `loginRule.preLoginSteps` 步骤，不改变当前站点的签到模式。

### Fixed
- 修复在内置浏览器拾取并应用其他目标（签到按钮、OAuth 按钮、已登录校验、签到动作链）时未保留站点已有 `loginRule.preLoginSteps` 的问题。

## [1.2.0] - 2026-12-12

### Added
- **登录前自定义动作链（`loginRule.preLoginSteps`）**：
  - 在站点编辑抽屉的 OAuth（Linux.do / GitHub）与账号密码配置区新增可折叠的「登录前动作链」可视化编辑器（支持可视化步骤与 JSON 源码双向切换，内置「展开登录模板」），支持 `click`（含 `optional` 跳过）、`wait`、`fill`、`extract_text`、`goto` 五类步骤；
  - 仅在未登录、会话失效或退登重进时于登录页按顺序执行，可先关闭公告弹窗、展开折叠登录面板或切换登录方式 Tab，再无缝衔接内置 OAuth 自动授权或本地加密账号密码提交（密码仍全程走加密凭证，不进入动作链或导出备份）；
  - 与所有签到模式（`click`、`fetch`、`visit`、`steps`、`manual`）正交组合，并在导入导出与主进程 IPC 深层校验中复用 URL 协议白名单与敏感值脱敏边界。

### Fixed
- 修复全流程动作链（`steps`）仅在第一步为 `login` / `logout` 时才交出鉴权控制权的限制：现在只要 `steps` 中任意位置包含 `login` 或 `logout` 步骤，引擎均不再提前抢跑内置登录，允许先执行前置点击/等待步骤再触发登录。

## [1.1.0] - 2026-12-11

### Added
- 工作台原生勾选站点、选中范围执行与批量启停；支持失败账号和指定账号定向重试，成功账号不被无关补跑覆盖。
- 签到 JSON 业务字段断言、明确的“结果未验证/执行已中断”状态；模板来源、版本与安全基线、升级差异预览及保留用户修改。
- 站点与设置的版本化备份、导入预览、更新/保留冲突策略与本机迁移恢复检查点；取消预览零写入。
- 抽屉关闭按钮、Escape、背景点击和切换预设的未保存修改保护，支持继续编辑、保存后继续或明确放弃。
- 普通 PR/提交独立 verify 与 Windows E2E/真实打包启动门禁；发布前 E2E 和三平台原生冒烟，检查资源、React 界面、IPC 和正常退出。

### Fixed
- 统一 HTTP、浏览器与 Recipe 结果判定，业务失败优先，不再把 HTTP 200 或步骤完成直接当成功；严格余额验账要求完整基线和正差值。
- 健康趋势按启用账号当天最新结果聚合，独立计算账号连败，避免后续成功账号掩盖先前失败。
- JSON 有限重试、有效备份与损坏数据隔离恢复；写入失败不丢待保存状态，排空刷盘期间的新快照，退出等待保存，清空日志失败保留记录。
- 修复定时忙碌后漏签、初始检查点失败卡住、迁移失败提前清理历史、半恢复配置和连续重启丢提交阶段；未知操作只读核对或转人工，不盲目重复提交。
- 贯穿请求期限/取消，试运行在异步解密阶段也占用执行锁；新增 IPC 顶层发送方与深层参数校验，远程权限默认拒绝。
- 新凭证采用异步系统加密接口，兼容旧密文；固定旧密钥仅解密，随机本机密钥创建失败明确报错。

### Changed
- 可移植备份移除密码、登录态、URL 凭证、请求体、固定填写值和非白名单请求头，保留 Recipe 变量引用；迁移后需补充被清空的配置并重新登录。本机检查点可保留原有密码密文，但不导出。
- 没有业务确认或有效验账基线的结果不会视为当日已完成；未知结果的后续重试先只读核对，无法确认时需人工处理。

## [1.0.19] - 2026-12-10

### Added
- **GitHub Actions 自动打包与 Releases 发布工作流**（`.github/workflows/release.yml`）：
  - **新版本门禁检查**：推送至 `main` 或手动触发时，自动比对 `package.json` 版本号与仓库已有 Git Tag（`scripts/check-release-version.mjs`），仅当版本号为合法 SemVer、对应 `v<version>` 标签尚未存在且严格高于历史最新版本标签时才触发构建打包，避免重复打包；
  - **跨平台免签名并行打包**：先执行 `pnpm run verify` 校验代码与单测，再在免签名配置（`forceCodeSigning: false`、Windows `signExecutable: false`、macOS `identity: null` / `notarize: false` / `dmg.sign: false`）下并行构建 Windows（NSIS 安装包 + Portable 便携版）、macOS（arm64 & x64 DMG）与 Linux（x64 AppImage + deb）安装包，并生成 `SHA256SUMS.txt` 校验文件；
  - **成功后再打 Tag 与发布 Release**：采用先建 Draft Release 上传全部产物、全部成功后再推送附注标签 `v<version>` 并正式发布 Release 的原子流程，同时自动提取 `CHANGELOG.md` 对应版本说明（任一平台失败均不会生成 Tag 或 Release）。

## [1.0.18] - 2026-12-10

### Changed
- **执行窗内存回收与渲染体积优化**：
  - 将后台执行窗管理器重构为租约制（`acquireWindow` / `releaseWindow`），按宿主窗口隔离追踪 OAuth 弹窗；任务结束后立即回退至 `about:blank`、重新启用后台节流（`setBackgroundThrottling(true)`），并在闲置 2 分钟后自动销毁释放 Chromium 渲染进程内存；
  - 为 `electron-vite` 主进程、预加载与渲染进程构建开启生产压缩（`minify: true`），并将 `SiteDrawer`、`LogsView`、`SettingsView`、`EmbeddedBrowserView` 拆分为 `React.lazy` 按需懒加载块，首屏 JS 体积由 `831.52 kB` 降至 `279.59 kB`（减少 66%）；
  - 移除滚动列表容器上的冗余嵌套 `backdrop-filter`，降低 GPU 合成开销。
- **批量并发与 DOM/IPC 探测提速**：
  - 放开共享 OAuth 分区下不同站点域名间的并发锁（仍严格按 `host` 串行防止同站抢占），同时并行化阶段 0 身份预检与 `checkAll`；
  - 在 `dom-helpers.ts` 中新增 Shadow DOM 宿主按 URL 缓存、主 DOM 优先快路径以及合并单次 IPC 的 `inspectPageWithCf`，并为签到页增加智能提前结束等待（`smartSettleWait`），减少等待与轮询开销。
- **实时 UI 渲染与磁盘 I/O 防抖优化**：
  - `LiveProgressEvent` 改为下发增量 `dailyStatusPatch`（仅含本次变更的 1-2 条状态键），搭配 `React.memo(SiteTableRow)` 自定义行级比较器与稳定回调，避免批量执行期间全表重渲染；
  - `daily-status.json` 与 `runs.json` 改用紧凑 JSON 落盘并对瞬态状态写入做 1200ms 合并防抖（结束时立即刷盘）。
- **L3 HTTP 直连快路径升级与隐藏执行窗媒体拦截**：
  - 自动提取并持久化缓存 New-API 系站点的 `New-Api-User` ID（清除浏览器缓存时同步清空），使 L3 HTTP 直连快路径同时支持 `New-Api-User` 请求头与 `fetch_json` 类型的 `balance-delta` 验账，失败或遇到校验时自动回退至浏览器执行；
  - 为隐藏态执行窗挂载资源过滤（`shouldBlockHiddenRunnerResource`），仅在窗口不可见时拦截音视频媒体与已知第三方统计埋点，完全放行 Cloudflare 挑战、脚本、样式、图片与业务接口。

## [1.0.17] - 2026-12-10

### Added
- 站点工作台快速搜索：支持按站点名称、域名/地址、登录账号、子账号名称、备注与认证方式进行实时多关键词过滤，与顶部分类筛选计数实时联动；提供 `Ctrl+K` 快捷聚焦、`Esc` 清空输入及无匹配结果时的一键重置。

## [1.0.16] - 2026-12-10

### Fixed
- 修复无法拾取与自动点击开放 Shadow DOM 内悬浮签到组件（如 `a.12300.top` 注入的 `#ck-widget-host` 悬浮签到按钮与弹窗）的问题：
  - 内置浏览器「拾取元素」通过 `composedPath()` 与递归 `elementFromPoint` 穿透开放 Shadow DOM，自动生成 `host >>> inner` 穿透选择器（如 `#ck-widget-host >>> #fab`、`#ck-widget-host >>> #go`），并在 `window` 捕获阶段拦截 `pointerdown`/`mousedown` 防止悬浮窗抖动或提前关闭；
  - 自动化引擎（`clickBySelectorOrText`、`inspectPage`、`startTransientTextObserver`、`fillSingleInput`、`extractTextFromSelector`）全面支持 `>>>` 穿透选择器与开放 Shadow DOM 文本监测、可见性命中及兜底点击（文本匹配优先主 DOM 按钮再兜底 Shadow DOM）。

## [1.0.15] - 2026-12-09

### Fixed
- 放开宽屏与最大化窗口下内容区域的宽高上限：移除顶栏、身份条、站点工作台与内置浏览器的 `1440px` 固定宽度上限，设置页由 `980px` 放宽至 `1360px`，执行日志双栏面板改为随视口高度自适应延伸，右侧编辑抽屉在大屏下弹性扩展至 `540px–760px`。

## [1.0.14] - 2026-12-09

### Fixed
- 修复部分站点（如 `freegg.app`）开启退登重进时遗漏非根路径或子域会话 Cookie 导致未能真正退出登录的问题：`clearTargetSiteAuthCookies` 改为按域名边界（`cookieBelongsToSiteHost`）清理目标站全部路径（`/api`、`/auth` 等）及子域名的非 `cf_clearance` Cookie 与 `IndexedDB`。
- 修复访问登录页后若站点自动跳转回已登录控制台页面（如 `/dashboard/overview`），OAuth 登录流程仍误报「在登录页未找到 GitHub/Linux.do 登录按钮」的缺陷：自动识别无登录表单/按钮的非根已登录跳转并视为登录已完成。

## [1.0.13] - 2026-12-09

### Fixed
- 修复开启「退登重进」的 New-API 系站点（如 `agentrouter.org`）触发 `unauthorized_client` 报错的问题：
  - `clearTargetSiteAuthCookies` 在清理目标站登录态时保留 `localStorage` 中的公共站点配置键（如 `status`、`theme`、`i18nextLng`），避免误删 `linuxdo_client_id` / `github_client_id`；
  - 退登重载登录页后增加 SPA 配置就绪等待，并在 `performOAuthLogin` 中新增 `hasInvalidOAuthClientId` 自愈重试：若检测到跳转地址携带空或 `client_id=undefined`，自动关闭弹窗等待配置加载完成后重试点击，不再误判为站点侧故障。

## [1.0.12] - 2026-12-09

### Fixed
- 消除控制台刷屏 `Failed to resolve address for stun1.l.google.com., errorcode: -105`：在全局 `web-contents-created` 钩子中统一为所有窗口与内置浏览视图设置 `setWebRTCIPHandlingPolicy('disable_non_proxied_udp')`，阻断第三方页面触发的直连 UDP/STUN 探测并防止局域网 IP 泄露。

## [1.0.11] - 2026-12-09

### Fixed
- 修复 Windows 11 开发模式下触发桌面通知后任务栏图标回退为 Electron 默认原子图标的问题：启动及发送通知前自动将 `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Electron.lnk`（绑定 `com.sitesign.desktop.dev`）的图标同步指向 `resources/icon.ico`，同时在开发态与打包态均按各自隔离的 `AppUserModelId` 完整绑定窗口 `setAppDetails`。

## [1.0.10] - 2026-12-09

### Added
- 跨域名/跨分区批量执行并发提速：新增冲突感知调度器（`batchConcurrency` 默认 2 路，支持在设置页调整 1 至 3 路），不同域名且不同会话分区的站点自动并行执行，同域名或同会话分区严格串行；窗口池与 OAuth 弹窗管理按分区隔离，遇 CF 人工确认时自动暂停新任务派发避免焦点争抢。
- 近 7 天站点健康面板与连续失败高亮：在「执行日志与历史批次」新增「站点健康 (7天)」视图，展示整体成功率、平均单站耗时（剔除幂等跳过 0s 干扰）、需关注站点数、7 天状态点阵、最近失败原因与一键重试/编辑入口；站点工作台对连续失败 2 次及以上站点自动高亮并显示「连败 N 次」徽章。

## [1.0.9] - 2026-12-09

### Added
- 自定义动作链（Recipe DSL）可视化编辑器：在站点抽屉选择「自定义动作链」时，支持「可视化步骤」与「JSON 源码」双模式实时互转，提供 9 类步骤结构化表单（`click` / `extract_text` / `fill` / `wait` / `assert_text` / `goto` / `fetch` / `logout` / `login`）、上下移排序、一键复制/删除、语义校验与「插入口令弹窗模板」快捷脚手架。
- 同站多账号管理增强：子账号卡片支持上移/下移执行顺序、一键复制并自动分配独立隔离会话分区、实时展示生效会话分区与启用计数；编辑已配置多账号、退登重进或余额验账的站点时自动展开进阶规则面板并展示汇总标签。

## [1.0.8] - 2026-12-09

### Added
- 站点配置「试运行 (可见窗口)」：在添加或编辑站点抽屉底部新增试运行按钮，保存前即可在可见执行窗口中完整预跑登录与签到流程，并在抽屉内实时展示结果状态、耗时、分步执行日志与失败现场留证截图；试运行绝不写入 `sites.json`、今日状态账本与历史批次日志。
- 常用站点形态预设模板库扩充：新增 5 类高频真实站点模板，包括「New-API + Turnstile 安全验证弹窗」、「首页弹窗登录 + 协议勾选 (Linux.do)」、「折叠账密表单签到 (SnowAPI / 洛樱云)」、「口令确认弹窗（自定义动作链 DSL）」与「自动登录后手动签到（内置浏览接力）」。

## [1.0.7] - 2026-12-09

### Added
- 内置浏览器可视化元素拾取器：在内置浏览顶栏点击「拾取元素」即可在目标网页上悬停高亮并点击捕获元素（不触发原页面点击，按 `Esc` 取消），无需向第三方页面暴露任何 preload 接口。
- 稳定选择器智能生成与去噪：按 `data-testid` / `data-act` > 语义 `#id` > `name` / `aria-controls` / `aria-label` > 语义类/稳定父级锚点 > 结构路径排序，自动过滤 React 18/19 `useId()`、Base UI（如 `#base-ui-_r_sl_`）、Radix、UUID 与 Tailwind 工具类，并提供备选选择器一键切换与稳定性提示。
- 一键回填站点配置：拾取后支持直接「复制」、「设为签到按钮」、「追加动作链」（按元素类型自动生成 `click` / `fill` / `extract_text` 步骤）、「已登录校验」及「OAuth 按钮」。

## [1.0.6] - 2026-12-09

### Fixed
- 隔离开发模式（`com.sitesign.desktop.dev`）与打包版（`com.sitesign.desktop`）的 Windows `AppUserModelId`，避免 Electron 自动生成的开始菜单 `Electron.lnk` 劫持正式版任务栏图标；开发模式下直接通过 `WM_SETICON` 渲染自定义图标，不再绑定冲突的快捷方式图标路径。

## [1.0.5] - 2026-12-09

### Changed
- 升级 Apple Action Blue 陶瓷玻璃材质系统：在保留 `#0066cc` / `#2997ff` 单一交互色与 SF Pro 排版的基础上，引入微环境顶光画布、通透毛玻璃顶栏、双层景深投影、顶部 `1px` 镜面高光边、立体胶囊主按钮与物理拨片式分段控件，显著增强浅色与深色模式质感。

### Fixed
- 彻底修复 Windows 11 任务栏仍显示 Electron 默认图标的问题：修正此前传入 `512x512` `NativeImage` 超出 Win32 `256x256` HICON 硬上限导致被任务栏静默拒绝的缺陷，改为优先加载标准多分辨率 `icon.ico`（实测匹配系统 DPI `40x40` / `20x20`），并补全 `win.setAppDetails` 的 `relaunchCommand` 与 `relaunchDisplayName`。

## [1.0.4] - 2026-12-09

### Added
- 失败现场自动留证：签到失败时自动保存压缩 PNG 截图（`<dataDir>/evidence/`）与页面 URL、标题、提示及可见按钮摘要，在「执行日志」详情中支持按需展开预览，并随日志保留天数与清空日志自动回收孤儿截图；安全 IPC 校验彻底阻断路径穿越。
- 站点侧 OAuth 故障识别与自动暂停：自动识别 `unauthorized_client`、`invalid_client`、`redirect_uri_mismatch`、`invalid_scope` 等目标站服务端 OAuth 异常，工作台与日志清晰展示「站点侧故障」状态，连续 3 天命中自动暂停该站点避免每日空跑。
- 签到结果验账可信度标注：区分余额验账确认（`已验账`）、动作响应确认与静态文案/访问推断（`未验账`），便于一眼识别哪些「今日已签」尚未经余额核验。
- 真实站点形态 E2E 回归用例：在 `mock-sites-server.ts` 与 `app.e2e.spec.ts` 新增弹窗登录 + `role="checkbox"` 协议框 + 宣传卡片防误点 + 静态规则文案差分、折叠账密表单、站点侧 OAuth 故障及失败截图回放的端到端测试。

### Fixed
- 优化弹窗登录触发器匹配优先级，优先点击顶部明确的「登录 / 注册」按钮而非长文案宣传卡片。

## [1.0.3] - 2026-12-08

### Changed
- 依据 `design.md` 全面重构前端视觉系统：采用 Apple Action Blue (`#0066cc` / 暗色 `#2997ff`) 单一交互色、羊皮纸画布 (`#f5f5f7`) 与暗色阶梯卡片、52px 毛玻璃吸顶顶栏、18px 卡片圆角、全胶囊主按钮、400/600 字重阶梯与零装饰阴影。
- 将程序图标、系统托盘图标、顶栏 `BrandIcon` 与网页 favicon 同步统一为 Apple Action Blue 视觉语言。

### Fixed
- 修复 Windows 启动后任务栏仍显示 Electron 默认图标的问题：升级为标准 32-bit DIB BMP + PNG 多分辨率 `.ico`，提前注册 `AppUserModelId`，并为全部窗口显式调用 `win.setIcon(NativeImage)` 与 `win.setAppDetails` 绑定任务栏图标。

## [1.0.2] - 2026-12-08

### Added
- 全新翡翠玻璃质感品牌标识图标（主程序 `icon.svg` / `512x512 icon.png` / 7 帧多分辨率 `icon.ico` 及小尺寸高对比 `tray-icon.svg` / `64x64 tray-icon.png`）。
- 全链路图标应用：覆盖主窗口、执行窗口、OAuth 登录窗口、系统托盘、桌面通知、应用顶栏矢量 `BrandIcon`、HTML favicon 及 `electron-builder` Windows 安装包图标。
- 新增 `pnpm run icons:generate` 图标资产生成脚本（`scripts/generate-icons.mjs`）。

## [1.0.1] - 2026-12-08

### Changed
- 拆分前端大体积组件（`SiteDrawer`、`SettingsView`、`SitesWorkspace`、`LogsView`）与样式模块（`layout.css` 拆分为 6 个按功能域划分的样式文件），并补充表单模型单元测试。
- 调整 `electron-builder.yml` 为 `win.signExecutable: false`，在无代码签名证书环境下保留 `.exe` 图标与元数据嵌入。

### Fixed
- 修复 OAuth 登录完成时临时登录窗口销毁竞态，确保验证通过后即时关闭窗口不滞留。

## [1.0.0] - 2026-12-08

### Added
- 桌面端自动化每日签到控制台（Electron + React 19 + TypeScript + electron-vite）。
- 认证与会话体系：Linux.do OAuth、GitHub OAuth、本地加密账号密码、纯手动与自动登录后手动接力；支持身份预检门禁、掉登跳过一键补跑与后台静默保活。
- 多模式签到执行引擎：`click`、`fetch`（含 HTTP 直连快路径与 `New-Api-User` 提取）、`visit`、`steps`（支持 `extract_text` 与 `{{var}}` 插值的 Recipe DSL）、`manual`，以及退登重进（`requireFreshLogin`）和余额差验账（`balance-delta`）。
- Cloudflare 三段式应对（Soft / Hard / Idle）、Closed Shadow DOM Turnstile subframe 检测、延后入人工队列与跨分区 `cf_clearance` 复用。
- 内置 `WebContentsView` 浏览器、系统托盘最小化常驻、每日多定时点与漏签补跑、实时执行日志流与跨午夜自动状态刷新。
- 完整的 `electron-builder` 桌面分发配置（Windows NSIS 安装包 / Portable 绿色版、macOS DMG、Linux AppImage）及 Oxlint + Prettier 工程化规范。

### Fixed
- 修复同站多账号（`accounts[]`）子账号 UI 凭证配置缺失、OAuth 默认分区冲突以及状态聚合被末账号覆盖的问题。
- 修复清除浏览器 Cookies 时漏清未访问隔离分区的问题。
- 修复站点重复导入产生重复条目问题，并强化 `http://` / `https://` URL 协议校验。
- 修复 `extractNewApiUserHeader` 与 HTTP 直连快路径的无效预请求问题。
- 加固 `safeStorage` 不可用时的降级本地加密为每机随机密钥，并移除外链字体依赖与已废弃的旧窗口代码。
