# 1.1.0 可靠性验收矩阵
日期：2026-12-11。基线：5f685b5 / 1.0.19。
交付 worktree：C:/Users/10208/.codex/worktrees/sitesign-improvements/site-sign。
分支：feat/sitesign-improvements。原始 D:/project/site-sign 工作区保持不变；无 push/merge。

## 回归矩阵
| 方向 | 覆盖 | 证据 |
| --- | --- | --- |
| 结果可信度 | HTTP 200 业务失败、失败优先、JSON 断言、缺确认、Recipe 无断言、缺余额基线 | result-utils / site-result / recipe-runner / balance-verifier 单测及 maintenance E2E |
| 签到动作链回放 | 登录前步骤为空时从同页弹窗恢复会话，单次提交并验证余额变化 | site-result 单测及 app 端到端录制回放用例 |
| 多账号 | A 失败 B 成功不覆盖、按账号每日最新结果/独立连败、只补跑 A | health-utils / orchestrator-recovery 单测及批量 E2E |
| 存储 | 重试失败、原子顺序、错误形状/损坏文件、有效备份、dirty 状态、新快照排空 | json-store / repository-recovery / repository-flush 单测 |
| 恢复与取消 | 忙碌后补跑、请求期限/取消、未知 POST 不重复、重启只读核对、人工队列持久化 | scheduler / identity / page-fetch-result / site-result / orchestrator-recovery 单测 |
| 配置维护 | 预览取消零写入、完整校验/回滚、checkpoint 中断恢复、模板保留修改 | repository-recovery / template-utils 单测及迁移 E2E |
| 编辑保护 | 关闭按钮、Escape、背景、预设切换、保存校验失败保留输入 | site-drawer-form 单测及 dirty E2E |
| 安全 | 非主窗口/子帧与非法参数拒绝、凭证兼容、备份脱敏、默认拒绝远程权限 | IPC / secrets / backup-utils 单测及 IPC E2E |
| 视觉 | 无横向溢出、顶栏不超过 62px、文字不小于13px、深浅主题 | 1200x780、960x640、1680x960 E2E 断言 |
| 交付 | Windows 未安装目录资源、React 品牌、主界面 IPC 与正常退出 | package:dir + package-smoke |

## 最终执行结果
| 命令 | 最终 1.1.0 结果 |
| --- | --- |
| `npm version 1.1.0 --no-git-tag-version` | 成功，无 Git tag，pnpm lock 无根版本字段 |
| `pnpm run verify` | 类型/lint/build 通过；28 files / 284 tests 通过 |
| `pnpm run test:e2e` | 12/12 通过（57.7s） |
| `pnpm run package:dir` | Windows x64 未安装目录生成 |
| `node scripts/package-smoke.mjs` | 资源、React 品牌、主界面 IPC 和正常退出通过 |
| `node scripts/extract-release-notes.mjs 1.1.0` | 版本说明提取通过 |
| 本地 js-yaml 解析两份 workflow | YAML 语法通过，不等同远程执行 |
| `git diff --check` | 通过 |

全部命令 exit 0。打包程序：release/1.1.0/win-unpacked/SiteSign.exe。
独立审查发现的实质问题均记录对应故障注入回归，见任务 9、10、12、13。
交互参考现代 Web 指南，使用原生 checkbox/table 与受控 dialog。确认层预留错误空间，遵循 “Don't let the confirmation move controls under the pointer”。

## 已完成的聚焦提交
| 提交 | 目的 |
| --- | --- |
| c894c16 | 规格、计划与任务边界 |
| 0e7b0fb | 共享结果/批量/迁移/恢复契约 |
| b6928e2 | 原子存储与备份恢复 |
| 508f633 | 启用账号真实健康聚合 |
| 3e512c8 | 恢复、迁移、安全、退出落盘 |
| 1663b4c | 统一结果确认与取消 |
| 6bef942 | 迁移预览与独立 CI/打包冒烟 |
| 60bb865 | 批量、模板与草稿保护 |
| 19d18f5 | 未知结果恢复与深层校验 |
| 8323a60 | 迁移/JSON/旧密文审查修复 |
| 17a8d82 | 备份敏感边界与原生冒烟 |
| c1a2b62 | 刷盘 dirty 状态与新快照排空 |
| 6d29385 | 连续恢复提交阶段与试运行锁 |
| fb69daa | 独立升级 1.1.0 与发布说明 |

## 限制与未在本机验证的范围
- 本机仅验证 Windows x64。macOS/Linux 安装包和真实启动由新增发布 workflow 执行，未在本机宣称通过；远程 CI 尚未运行。
- OAuth/Cloudflare 使用模拟站点回归，不等同于所有线上网站均兼容。
- 只读余额恢复需要已配置 GET 接口和已保存的有效基线；否则明确转人工，不重复提交。
- 可移植备份会移除固定填写值、请求体和非白名单请求头，迁移后需补充；本机 checkpoint 不可作为安全分享文件。
- 全部产品改动已分批提交；不自动合并至原 main、不推送远程。
