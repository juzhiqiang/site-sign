# 账号自动化流程实施计划

基线 main 2e20afb，分支 feat/account-workflows。遵循[产品规格](../specs/2026-12-25-workflows.md)，由 Codex 串行实施。React 19、Electron、TypeScript 沿用原有分层和沙箱。复用拾取、原子存储与调度，按账号保存 WorkflowSet，正式运行与调试共用执行器。

1. 先在 tests/unit/workflows.test.ts、repository.test.ts 断言账号隔离和流程校验，再实现共享契约、存储和可测试的 runWorkflow 执行器。覆盖外源地址、循环引用、结果缺失、余额为零、账号误用和重放，运行定向单测及静态验证。接入 SiteExecutor 和账号调度。
2. 在 tests/e2e/maintenance.e2e.spec.ts 用本地网页复现入口缺失，接通校验过的保存、运行、停止 IPC 和内置浏览器流程编辑器。验证拾取不点击、分支、调试、账号复制、模式切换、签到和视觉规范。补充使用说明、测试矩阵并执行完整验证。
3. 发布前补充 2026-12-25-4，区分明确失败与未知结果。补充流程运行、调度过滤单测及调试记账回归。
4. 2026-12-25-5 处理版本回归发现的调试可见性问题，在原单步调试 E2E 验证隐藏状态拒绝和显示后恢复。
5. 按兼容功能版本升级至 1.15.0，更新 CHANGELOG，验证后独立提交。
