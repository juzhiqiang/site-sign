# 2026-12-11 主分支集成验收

版本：1.1.0。负责人：集成负责人 Codex。
用户已授权完成后合并回 main，不授权推送。
原 1.1.0 交付记录保留历史；本文追加本地集成与复验证据。

## 实现与提交
- `101c3a9`：已完成的 1.1.0 实现、说明与验收，共 15 个聚焦提交，已快进进入原目录 main。
- 任务 14：修复重复签到测试读取前轮余额的竞态。等待该站点两条带 finishedAt 的真实完成记录，两条均精确断言 success/+1；保持两次登录与 UI 断言。
- 本轮仅改测试与文档，不改产品逻辑，不再次升级版本。

## 隔离工作区复验
| 命令 | 结果 |
| --- | --- |
| 指定第 6 场景 `--repeat-each=5` | 5/5 通过，52.5s |
| `pnpm --config.verifyDepsBeforeRun=false run verify` | 类型、lint、build 通过，28 文件 / 284 单测通过 |
| `pnpm --config.verifyDepsBeforeRun=false run test:e2e` | 12/12 通过，58.3s |
| 指定测试文件 Prettier 检查 / `git diff --check` | 通过 |
| 独立只读审查 | 无阻塞问题，完成记录语义及锁等待正确 |

## 原目录打包
`pnpm run package:dir`、`node scripts/package-smoke.mjs` 均 exit 0。
产物：D:/project/site-sign/release/1.1.0/win-unpacked/SiteSign.exe。
验证资源、真实 React 界面与 IPC 启动、正常退出，Windows x64 未安装目录。

## 失败证据与处理
- 原目录首次完整 E2E 9 通过、1 失败、2 未执行：第二次签到仍在 navigating 时，旧 +1 USD 使测试提前通过，登录次数读取 1 而非 2。单独运行原场景可通过，属于时序竞态。
- 隔离测试与原目录打包共用 node_modules，pnpm 自动重建共享目录造成一次依赖加载失败。停止跨目录并行运行后，原目录冻结锁文件安装恢复成功；后续验证串行，仓库配置与锁文件未改动。

## 尚待本轮完成
- 任务 14 测试提交与本地快进合并。
- main 上重新执行完整 verify/E2E 并核对干净状态。

## 范围限制
仅本地 Windows x64 已验证；macOS/Linux、远程 CI 和所有真实网站兼容性未在本机验证。OAuth/Cloudflare 为模拟站点回归。未推送远程、未创建标签，保留工作区与分支。
