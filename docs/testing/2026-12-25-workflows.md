# 账号流程验收矩阵

目标定位回归覆盖同一按钮多状态、多候选按文字筛选、多个状态证据、临时动画重叠、读数与点击唯一性、缺失确认文字、重复提交保护、同源多层 iframe 与 Shadow DOM、指定页面缺失、隐藏页面、旧配置回读以及只读高亮。使用 workflow-targets 单测及 maintenance.e2e.spec.ts 的 workflow targets 本地模拟站点。

| 场景                   | 预期                                                                                         | 验证位置                                                                  |
| ---------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| 默认账号及多个子账号   | 按账号独立保存、重启还原、复制后互不影响，导出不含流程和密码                                 | repository.test.ts、maintenance.e2e.spec.ts                               |
| 分支、调用、禁用、重试 | 按条件跳转，调用后继续，不重复提交                                                           | workflows.test.ts                                                         |
| Recipe 调用账号流程    | 复用当前账号流程，签到结果未验证时停止后续步骤，成功/已签状态可识别 input value 和 ARIA 标签 | recipe-runner.test.ts、workflows.test.ts                                  |
| 地址、参数与跳转       | 拒绝危险协议、非同源地址、密码常量、悬空跳转及循环调用                                       | workflows.test.ts、maintenance.e2e.spec.ts                                |
| 调度和取消             | 自定义账号纳入定时任务和完成判定，手动账号保持原行为，调试互斥可取消                         | orchestrator-recovery.test.ts、site-drawer-form.test.ts                   |
| 真实窗口的主动标记     | 点击不触发实际领取，目标唯一定位，单步登录、查余额、复制、批量执行后只提交一次               | maintenance.e2e.spec.ts 的 account workflow editor                        |
| 余额与资源             | 读到 0 后单独查余额不产生签到，正常执行得到 0 至 3 的变化                                    | maintenance.e2e.spec.ts 的 account workflow editor                        |
| 登录引用与未知结果     | 本地测试账号填写、快照和备份不含密码、从中途测试并取消、提交后结果不明阻止第二次提交         | maintenance.e2e.spec.ts 的 workflow uses local account references         |
| 明确失败与结果未知     | 明确失败写入失败原因，当日定时不自动重派；未知结果继续阻止重复调试                           | workflows.test.ts、orchestrator-recovery.test.ts、maintenance.e2e.spec.ts |
| 调试视图就绪           | 隐藏页面不可进行单步调试，显示后可检查并只提交一次                                           | maintenance.e2e.spec.ts 的 reserves a debug action                        |
| 录制导入账号草稿       | 录制的点击和等待可加入当前账号流程，输入值不导入；确认后可删除                               | workflows.test.ts、maintenance.e2e.spec.ts 的 account workflow editor     |
| 已签到分支和流程图     | 已签到条件进入已签标记并结束，未签到路径继续原流程；流程图展示两个去向                       | workflows.test.ts、maintenance.e2e.spec.ts 的 account workflow editor     |
| 布局与外观             | 1200×780、960×640、深浅主题，调试按钮留在窗口内，正文不小于 13px，网页可用宽度充足           | maintenance.e2e.spec.ts、app.e2e.spec.ts                                  |

运行 `pnpm run verify` 后执行 `pnpm run test:e2e`。定向复测可执行 `pnpm run test:e2e --grep workflow`。使用独立测试目录及本机模拟站，无需个人凭据。

账号流程编辑器 E2E 覆盖输入 1000 秒、失焦提示上限、改为 1 秒并保留 2 次重试后保存和执行。
录制点击导入后直接保存，覆盖有文案和无文案的按钮。

- 站点重定向：两组本地 HTTP 端口复现主页面 302。检查诊断脱敏、外站阻断、取消和确认更新、草稿、单步与正式执行。
- 存储及来源：旧来源绝对地址同步，其他来源与相对路径保留，多账号重载、资源和凭据保护，拒绝无关域名和协议降级。

- 同一按钮多次拾取：使用 Electron 鼠标输入验证普通、禁用、指针穿透状态，复用同一定位并分别判定提交前后的状态，禁止拾取触发网页处理或重复提交。
- 覆盖遮罩延迟消失、仅在松开时切换的控件、控件自行触发点击、开放 Shadow DOM 中的禁用提交按钮以及稳定选择器优先级。
- 手动拾取与自动化分别检查 Turnstile 嵌入页的枚举、回收、高亮和录制隔离，账号流程不进入跨源验证页。
- 使用本地模拟站对比完整测试与列表签到，覆盖页面重载、连续条件判断、按钮及文字延迟出现、未命中分支、明确首步网址、从当前页面测试、取消和无回复场景。
- 可选弹窗判断覆盖普通对话框、同源嵌套页与开放 Shadow DOM。已出现或等待中出现时跳过打开步骤，未出现或隐藏时只打开一次。验证加载中、未回复、无法访问、重复路径和错误选择器不会触发备用操作，旧判断保持原有行为。
