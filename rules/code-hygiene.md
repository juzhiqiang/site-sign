# 代码整洁与防回归检查规则

本文件按 `AGENTS.md` 约定维护项目级工程卫生规则，用于防止重复造轮子、临时绕路扩散和过时代码堆积。标有 **[自动守卫]** 的规则已接入 `tests/unit/code-hygiene.test.ts` 随 `pnpm run verify` 自动执行。

## 1. 分层与依赖边界 **[自动守卫]**
- `src/shared/` 严禁引入 `electron` 或任意 Node 内置模块（`fs`、`path`、`os`、`crypto`、`node:*`）。
- `src/renderer/` 严禁直接引入 `electron` 或 Node 文件系统/加密模块，所有主进程能力必须通过 `src/shared/ipc.ts` + `src/preload/index.ts` 的 `window.siteSignApi` 暴露。
- `src/` 下禁止新增 `@ts-ignore` 或 `@ts-expect-error` 绕过类型检查。

## 2. 单一事实工具（禁止重复造轮子）
- **账号账本键 (`siteId::accountId`)**：统一通过共享纯函数构造与解析，严禁在各模块手写 `siteId + '::' + accountId` 或 `${siteId}::${accountId ?? ''}`（特别注意 `diagnostics.ts` 中带尾随 `::` 的不一致格式）。
- **页内 Shadow DOM 遍历脚本 (`collectShadowRoots` / `querySelectorAllDeep` / `deepElementFromPoint`)** **[自动守卫]**：只能保留单一事实来源（`src/main/engine/dom-scripts.ts`），禁止在 `embedded-browser-scripts.ts` 或其他引擎文件中复制第二份未缓存版本。
- **关键词 / 标签分词**：复用 `src/renderer/components/site-drawer/form-model.ts` 的 `splitKeywords` 或 `src/shared/prompt-utils.ts` 的 `normalizePromptTags`，不要在组件里再写临时 `raw.split(/[,，]/)`。
- **同源无凭证 HTTP(S) URL 校验**：统一复用 `src/shared/readonly-query.ts` / `src/shared/site-utils.ts` 的校验函数，不要在 `balance-verifier.ts`、`guided.ts`、`readonly-query.ts` 各自手写 `url.protocol / url.username / url.password / url.origin`。
- **窗口导航封装 (`navigate` + `raceWithAbort` + `webContents.stop()`)** **[自动守卫]**：抽为独立纯函数供 `RunnerWindowManager` 与 `EmbeddedBrowserManager` 复用，禁止拷贝整段 `ERR_ABORTED` 处理逻辑。

## 3. 禁止临时绕路与脆弱耦合
- **禁止伪造 Electron 宿主对象强转 (`as unknown as BrowserWindow | RunnerWindowManager`)** **[自动守卫]**：共享自动化逻辑（登录、CF 检测、DOM 操作）应面向最小接口（如 `{ webContents, isVisible(): boolean }`）编程，而不是用空实现适配器配合双层 `as unknown as` 强转。
- **禁止以中文展示文案作为业务判定条件 (`message.includes('幂等跳过')`、`message.match(/\[步骤/)`)** **[自动守卫]**：凡影响统计、诊断、收益或恢复的状态（如“幂等跳过”“失败步骤索引”），必须在 `SiteRunResult` / `SiteDailyStatus` 中定义显式布尔或结构化字段。
- **禁止在 React 渲染期直接调用 `setState`**（如 `GuidedLesson.tsx` 渲染体中直接 `setBalance / setSuccess / setPurpose`）：派生状态直接计算，外部事件同步通过事件回调或受控 `useEffect` 处理。
- **禁止在主链路并存两套互斥的点击引擎**（`dom-actions.ts:clickBySelectorOrText` 与 `unique-target.ts:uniqueTarget`）：明确各自职责或收口到单一选择器执行层，避免修复一处漏改另一处。

## 4. 过时代码与双轨接口清理
- 新增异步替代 API（如 `readEvidenceImageDataUrlAsync`、`decryptSitePasswordAsync`、`cleanupStaleInstallersAsync`）后，若旧同步版本已无生产代码调用、仅剩单测引用，应在同批或下一版本迁移单测并移除旧方法。
- 重构脚本生成器（如 `buildRecorderScript` 替代 `RECORDER_INJECT_SCRIPT`）或合并探针（如 `inspectPageWithCf` 替代 `detectCfInWindow`）时，同步删除零引用的旧导出，不保留“以防万一”的僵尸代码。
