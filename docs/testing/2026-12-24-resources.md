# 资源管理与引导接入验收

运行 `pnpm run verify` 后运行 `pnpm run test:e2e`。端到端测试使用临时数据目录和本机 HTTP 模拟站。次日验证通过在测试应用关闭期间调整临时数据中候选日期并重启实现。

| 范围 | 场景与期望 | 覆盖 |
| --- | --- | --- |
| 账号资源 | 单独编辑、重载仍有零余额、其他账号不受影响、密码与调度信息保留 | resources.test.ts、maintenance.e2e.spec.ts |
| 只读查询 | 同源 GET 只请求一次，拒绝提交路径、POST、跨域，签到结果和日状态保持原值 | resources.test.ts、maintenance.e2e.spec.ts |
| 网页余额拾取 | 四张卡片唯一命中第二张，保存后账号独立，复制相同结构拒绝覆盖。改选零余额并重启后仍显示来源、数值和预警，无签到历史 | maintenance.e2e.spec.ts、iframe-support.test.ts、ipc-validation.test.ts |
| 统计与提醒 | 已验账正增长按日去重，忽略幂等跳过，空单位不混入已知单位，零值、缺值、过期与预警分别呈现 | resources.test.ts |
| 资源界面 | 960 × 640 深浅主题无横向溢出，搜索用途过滤账号 | maintenance.e2e.spec.ts |
| 演示接入 | 本人登录后打开签到页，忽略输入变更，移除网址查询参数，连续拾取新增文字和余额。保存后当天执行次数仍为一次 | guided.test.ts、maintenance.e2e.spec.ts |
| 次日验证 | 重启后候选只提交一次，验账后保持暂停，确认启用改为动作链，余额 12 变为 17 积分，资源中心读取 17 | orchestrator-recovery.test.ts、maintenance.e2e.spec.ts |
| 登录与边界 | 隔离会话，起始页异源拒绝保存，登录失效、跳转异源交由本人处理 | guided.test.ts、orchestrator-recovery.test.ts、site-result.test.ts |

真实站点的登录有效期和页面改版需要后续实际使用观察。资源提醒在资源中心展示，日期取本机日历。
