# 代码整洁与防回归检查规则

本文件按 `AGENTS.md` 约定维护项目级工程卫生规则，用于防止重复造轮子、临时绕路扩散和过时代码堆积。标有 **[自动守卫]** 的规则已接入 `tests/unit/code-hygiene.test.ts` 随 `pnpm run verify` 自动执行。

## 1. 分层与依赖边界 **[自动守卫]**
- `src/shared/` 严禁引入 `electron` 或任意 Node 内置模块（`fs`、`path`、`os`、`crypto`、`node:*`）。
- `src/renderer/` 严禁直接引入 `electron` 或 Node 文件系统/加密模块，所有主进程能力必须通过 `src/shared/ipc.ts` + `src/preload/index.ts` 的 `window.siteSignApi` 暴露。
- `src/` 下禁止新增 `@ts-ignore` 或 `@ts-expect-error` 绕过类型检查。

## 2. 单一事实工具（禁止重复造轮子）
- **账号账本键 (`siteId::accountId`)**：统一通过 `src/shared/site-utils.ts` 的 `formatLedgerKey(siteId, accountId)` 构造，严禁在各模块手写 `siteId + '::' + accountId` 或 `${siteId}::${accountId ?? ''}`。
- **页内 Shadow DOM 遍历与元素辅助脚本 (`SHADOW_DOM_QUERY_HELPER_JS` / `DOM_ELEMENT_HELPER_JS`)** **[自动守卫]**：只能保留单一事实来源（`src/main/engine/dom-scripts.ts`），禁止在 `embedded-browser-scripts.ts` 或其他引擎文件中复制第二份未缓存版本。
- **关键词 / 标签分词**：复用 `src/renderer/components/site-drawer/form-model.ts` 的 `splitKeywords` 或 `src/shared/prompt-utils.ts` 的 `normalizePromptTags`，不要在组件里再写临时 `raw.split(/[,，]/)`。
- **同源无凭证 HTTP(S) URL 校验**：统一复用 `src/shared/site-utils.ts` 的 `resolveSameOriginHttpUrl()`，不要在 `balance-verifier.ts`、`guided.ts`、`readonly-query.ts` 各自手写 `url.protocol / url.username / url.password / url.origin`。
- **窗口导航封装 (`navigateWebContents`)** **[自动守卫]**：统一复用 `src/main/engine/site-executor-utils.ts` 的 `navigateWebContents()` 供 `RunnerWindowManager` 与 `EmbeddedBrowserManager` 共享，禁止拷贝整段 `ERR_ABORTED` 处理逻辑。

## 3. 禁止临时绕路与脆弱耦合
- **禁止伪造 Electron 宿主对象强转 (`as unknown as BrowserWindow | RunnerWindowManager`)** **[自动守卫]**：共享自动化逻辑（登录、CF 检测、DOM 操作）必须面向 `src/main/engine/site-executor-utils.ts` 中的最小接口 `AutomationWindow` / `LoginRunnerPort` 编程，禁止用空实现适配器配合双层 `as unknown as` 强转。
- **禁止以中文展示文案作为业务判定条件 (`message.includes('幂等跳过')`)** **[自动守卫]**：凡影响统计、诊断、收益或恢复的状态必须在 `SiteRunResult` / `SiteDailyStatus` 中定义显式布尔或结构化字段（如 `skippedIdempotent?: boolean`），并统一通过 `src/shared/site-utils.ts` 的 `isIdempotentSkip()` 读取（兼容历史持久化 JSON）。
- **禁止在 React 渲染期直接调用 `setState`**：派生状态直接计算（如 `GuidedLesson.tsx` 的 `pendingPick` 派生），外部事件同步通过事件回调或受控副作用处理。
- **点击引擎职责分工清晰**：`unique-target.ts:uniqueTarget`（strict 模式：跨 frame 唯一性校验、同源校验、中心点命中校验，用于签到/试跑/余额拾取）与 `dom-actions.ts:clickBySelectorOrText`（非 strict 模式：启发式 OAuth/登录按钮点击与原生鼠标事件投递）共享 `dom-scripts.ts` 的 `DOM_ELEMENT_HELPER_JS` 与 `SHADOW_DOM_QUERY_HELPER_JS`。

## 4. 过时代码与双轨接口清理
- 新增异步替代 API（如 `readEvidenceImageDataUrlAsync`、`decryptSitePasswordAsync`、`cleanupStaleInstallersAsync`）后，若旧同步版本已无生产代码调用、仅剩单测引用，应在同批或下一版本迁移单测并移除旧方法。
- 重构脚本生成器（如 `buildRecorderScript` 替代 `RECORDER_INJECT_SCRIPT`）或合并探针（如 `inspectPageWithCf` 替代 `detectCfInWindow`）时，同步删除零引用的旧导出，不保留“以防万一”的僵尸代码。
