import { useState } from 'react'
import type { BalanceVerifyRule } from '../../../shared/types'
import { AccountsSection } from './AccountsSection'
import type { DrawerFormState, IdempotentOverride } from './form-model'

interface AdvancedRulesSectionProps {
  form: DrawerFormState
  onPatch: (patch: Partial<DrawerFormState>) => void
}

export function AdvancedRulesSection({ form, onPatch }: AdvancedRulesSectionProps) {
  const [initialOpen] = useState(() =>
    Boolean(
      form.accountsList.length > 0 ||
        form.requireFreshLogin ||
        form.verifyEnabled ||
        form.deferToManualQueue ||
        form.directHttpEnabled ||
        form.sitePartition.trim()
    )
  )

  if (form.authType === 'manual') return null

  const summaryTags: string[] = []
  if (form.accountsList.length > 0) summaryTags.push(`${form.accountsList.length} 个子账号`)
  if (form.verifyEnabled) summaryTags.push('余额验账')
  if (form.requireFreshLogin) summaryTags.push('退登重进')

  return (
    <details className="advanced-disclosure" open={initialOpen || undefined}>
      <summary className="advanced-summary">
        <span>
          进阶闭环规则（退登重进、余额验账、多账号分区与三段式挑战）
          {summaryTags.length > 0 ? ` · ${summaryTags.join(' / ')}` : ''}
        </span>
      </summary>
      <div className="advanced-body">
        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={form.requireFreshLogin}
            onChange={(e) => onPatch({ requireFreshLogin: e.target.checked })}
          />
          <span>需退登重进 (requireFreshLogin)：强制退出旧会话后重新登录</span>
        </label>

        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={form.rewardOnLogin}
            onChange={(e) => onPatch({ rewardOnLogin: e.target.checked })}
          />
          <span>登录即发放 (rewardOnLogin)：重登完成后直接视为触发当日奖励</span>
        </label>

        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={form.directHttpEnabled}
            onChange={(e) => onPatch({ directHttpEnabled: e.target.checked })}
          />
          <span>无 CF 接口站优先 HTTP 直连（失败自动降级隐藏窗口）</span>
        </label>

        <div className="field-row">
          <div className="field">
            <label className="field-label" htmlFor="idempotent-override">
              当日幂等跳过策略
            </label>
            <select
              id="idempotent-override"
              className="select-input"
              value={form.idempotentOverride}
              onChange={(e) =>
                onPatch({ idempotentOverride: e.target.value as IdempotentOverride })
              }
            >
              <option value="default">跟随全局设置</option>
              <option value="skip">当日已签自动跳过</option>
              <option value="always_run">每次批量均强制重跑</option>
            </select>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="site-partition">
              自定义会话分区（可选）
            </label>
            <input
              id="site-partition"
              className="text-input mono-input"
              value={form.sitePartition}
              onChange={(e) => onPatch({ sitePartition: e.target.value })}
              placeholder="留空则按认证模式自动分配"
            />
          </div>
        </div>

        {form.requireFreshLogin && (
          <>
            <div className="field-row">
              <div className="field">
                <label className="field-label" htmlFor="logout-url">
                  退出地址（可选）
                </label>
                <input
                  id="logout-url"
                  className="text-input mono-input"
                  value={form.logoutUrl}
                  onChange={(e) => onPatch({ logoutUrl: e.target.value })}
                  placeholder="/api/user/logout"
                />
              </div>
              <div className="field" style={{ justifyContent: 'flex-end' }}>
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={form.clearSiteCookiesOnLogout}
                    onChange={(e) => onPatch({ clearSiteCookiesOnLogout: e.target.checked })}
                  />
                  <span>清理目标站 Cookie（保留 cf_clearance）</span>
                </label>
              </div>
            </div>
            <div className="field-row">
              <div className="field">
                <label className="field-label" htmlFor="logout-btn-text">
                  退出按钮文本（可选）
                </label>
                <input
                  id="logout-btn-text"
                  className="text-input"
                  value={form.logoutButtonText}
                  onChange={(e) => onPatch({ logoutButtonText: e.target.value })}
                  placeholder="退出登录 / Logout"
                />
              </div>
              <div className="field">
                <label className="field-label" htmlFor="logout-btn-selector">
                  退出按钮 CSS 选择器（可选）
                </label>
                <input
                  id="logout-btn-selector"
                  className="text-input mono-input"
                  value={form.logoutButtonSelector}
                  onChange={(e) => onPatch({ logoutButtonSelector: e.target.value })}
                  placeholder="#logout-btn"
                />
              </div>
            </div>
          </>
        )}

        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={form.verifyEnabled}
            onChange={(e) => onPatch({ verifyEnabled: e.target.checked })}
          />
          <span>启用 balance-delta 余额差验账</span>
        </label>

        {form.verifyEnabled && (
          <>
            <div className="field-row">
              <div className="field">
                <label className="field-label" htmlFor="verify-mode">
                  验账方式
                </label>
                <select
                  id="verify-mode"
                  className="select-input"
                  value={form.verifyMode}
                  onChange={(e) =>
                    onPatch({ verifyMode: e.target.value as BalanceVerifyRule['mode'] })
                  }
                >
                  <option value="fetch_json">页内接口 JSON 字段</option>
                  <option value="dom_selector">页面 DOM 元素数值</option>
                </select>
              </div>
              <div className="field">
                <label className="field-label" htmlFor="verify-unit">
                  单位标签（可选）
                </label>
                <input
                  id="verify-unit"
                  className="text-input"
                  value={form.verifyUnitLabel}
                  onChange={(e) => onPatch({ verifyUnitLabel: e.target.value })}
                  placeholder="USD / 积分"
                />
              </div>
            </div>

            {form.verifyMode === 'fetch_json' ? (
              <>
                <div className="field-row">
                  <div className="field">
                    <label className="field-label" htmlFor="verify-url">
                      余额查询接口
                    </label>
                    <input
                      id="verify-url"
                      className="text-input mono-input"
                      value={form.verifyUrl}
                      onChange={(e) => onPatch({ verifyUrl: e.target.value })}
                      placeholder="/api/user/self"
                    />
                  </div>
                  <div className="field">
                    <label className="field-label" htmlFor="verify-method">
                      查询方法
                    </label>
                    <select
                      id="verify-method"
                      className="select-input"
                      value={form.verifyMethod}
                      onChange={(e) => onPatch({ verifyMethod: e.target.value as 'GET' | 'POST' })}
                    >
                      <option value="GET">GET</option>
                      <option value="POST">POST</option>
                    </select>
                  </div>
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="verify-path">
                    JSON 字段路径
                  </label>
                  <input
                    id="verify-path"
                    className="text-input mono-input"
                    value={form.verifyJsonPath}
                    onChange={(e) => onPatch({ verifyJsonPath: e.target.value })}
                    placeholder="data.quota"
                  />
                </div>
              </>
            ) : (
              <div className="field">
                <label className="field-label" htmlFor="verify-selector">
                  余额 DOM 选择器
                </label>
                <input
                  id="verify-selector"
                  className="text-input mono-input"
                  value={form.verifySelector}
                  onChange={(e) => onPatch({ verifySelector: e.target.value })}
                  placeholder=".user-balance"
                />
              </div>
            )}

            <div className="field-row">
              <div className="field">
                <label className="field-label" htmlFor="verify-divisor">
                  数值换算除数（可选）
                </label>
                <input
                  id="verify-divisor"
                  type="number"
                  className="text-input tabular"
                  value={form.verifyDivisor}
                  onChange={(e) => onPatch({ verifyDivisor: e.target.value })}
                  placeholder="如 New-API 填 500000"
                />
              </div>
              <div className="field" style={{ justifyContent: 'flex-end' }}>
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={form.verifyRequirePositive}
                    onChange={(e) => onPatch({ verifyRequirePositive: e.target.checked })}
                  />
                  <span>余额未增长则判失败</span>
                </label>
              </div>
            </div>
          </>
        )}

        <div className="field-row">
          <div className="field">
            <label className="field-label" htmlFor="cf-hard">
              CF Hard 硬超时秒数（可选）
            </label>
            <input
              id="cf-hard"
              type="number"
              min={30}
              max={600}
              className="text-input tabular"
              value={form.challengeHardSec}
              onChange={(e) => onPatch({ challengeHardSec: e.target.value })}
              placeholder="跟随全局"
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="cf-idle">
              CF Idle 空闲升级秒数（可选）
            </label>
            <input
              id="cf-idle"
              type="number"
              min={5}
              max={120}
              className="text-input tabular"
              value={form.challengeIdleSec}
              onChange={(e) => onPatch({ challengeIdleSec: e.target.value })}
              placeholder="跟随全局"
            />
          </div>
        </div>

        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={form.deferToManualQueue}
            onChange={(e) => onPatch({ deferToManualQueue: e.target.checked })}
          />
          <span>遇 CF 人工确认先入手动队列（不阻塞其余站点）</span>
        </label>

        <AccountsSection
          defaultAuthType={form.authType}
          accounts={form.accountsList}
          onChange={(accountsList) => onPatch({ accountsList })}
        />
      </div>
    </details>
  )
}
