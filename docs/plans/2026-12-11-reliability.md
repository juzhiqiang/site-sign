# SiteSign 可靠性与维护效率实施计划
> **For agentic workers:** 使用任务记录分配唯一负责人和文件所有权；先失败测试，再实现，再独立验证和提交。
**Goal:** 实现用户批准的全部可靠性、规模化操作与维护方案。
**Architecture:** shared 维护契约与纯函数，main 负责持久化/调度/IPC，renderer 消费安全接口；独立 worktree 并行任务，集成负责人应用已验证补丁。
**Tech Stack:** Electron 45、React 19、TypeScript 7、Vitest、Playwright。
**Spec:** docs/specs/2026-12-11-reliability.md

## Global Constraints
AGENTS.md 全部核心约束生效；密码不导出/不进入渲染；任何 git push/merge 均不执行。

## Review Focus
业务成功与传输成功混淆；多账号最后结果掩盖失败；异步写入错误与退出竞态；未知提交重复执行；迁移/模板覆盖用户数据。

## 任务
1. 共享契约和规格（集成负责人）：types/ipc 的向后兼容可选字段与接口。
2. 结果判定和取消（结果负责人）：result-utils、balance-verifier、site-executor、recipe-runner、dom-helpers 与相关测试。
3. 账号健康（健康负责人）：health-utils 与 health-utils.test。
4. 原子存储（存储负责人）：json-store 与故障回归测试；集成负责人随后接入 repository/index。
5. 仓库恢复、调度与安全（集成负责人）：repository、scheduler、secrets、IPC、index、browser-session。
6. 批量管理、草稿与模板（界面负责人）：renderer/shared 模板工具与测试；不得修改前述负责人文件。
7. 配置迁移和 CI（集成负责人）：备份预览/提交/检查点、设置界面、工作流。
8. 完整验证、审查与发布记录（集成负责人）：verify/E2E/package:dir，1.1.0 独立版本提交。

每个任务的具体负责人、依赖、文件范围和 RED/GREEN/验证结果在 docs/tasks/ 中记录。每个任务边界聚焦提交。并行不超过 4 个。

## 按日期追加的集成审查任务
9. 未知操作恢复、防深层错误输入与真实界面回归。
10. 迁移事务、领域 JSON 恢复与旧凭证兼容。
11. 可移植备份敏感数据边界与原生启动冒烟。
12. 刷盘期间的新快照与失败 dirty 状态回归。
13. 连续重启保留提交阶段与试运行异步解密执行锁。
这些任务不重写已完成任务的历史；任务 8 最终验收等待全部修复完成。

