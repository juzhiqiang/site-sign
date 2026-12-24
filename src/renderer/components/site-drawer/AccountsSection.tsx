import { ArrowDown, ArrowUp, Copy, Plus, Trash2 } from 'lucide-react'
import {
  GITHUB_BROWSER_PARTITION,
  LINUXDO_BROWSER_PARTITION,
  SHARED_BROWSER_PARTITION
} from '../../../shared/session-utils'
import type { AuthType } from '../../../shared/types'
import { defaultAccountPartition, type AccountDraft } from './form-model'

interface AccountsSectionProps {
  defaultAuthType: AuthType
  accounts: AccountDraft[]
  onChange: (next: AccountDraft[]) => void
}

function resolveAccountPartitionPreview(acct: AccountDraft): string {
  const custom = acct.partition?.trim()
  if (custom) return custom
  if (acct.authType === 'linuxdo') return LINUXDO_BROWSER_PARTITION
  if (acct.authType === 'github') return GITHUB_BROWSER_PARTITION
  return SHARED_BROWSER_PARTITION
}

export function AccountsSection({ defaultAuthType, accounts, onChange }: AccountsSectionProps) {
  const updateAt = (index: number, updater: (acct: AccountDraft) => AccountDraft): void => {
    onChange(accounts.map((a, i) => (i === index ? updater(a) : a)))
  }

  const moveAt = (index: number, direction: -1 | 1): void => {
    const target = index + direction
    if (target < 0 || target >= accounts.length) return
    const next = [...accounts]
    const [moved] = next.splice(index, 1)
    next.splice(target, 0, moved)
    onChange(next)
  }

  const duplicateAt = (index: number): void => {
    const src = accounts[index]
    const clone: AccountDraft = {
      label: `${src.label.trim() || `账号 ${index + 1}`} 副本`,
      authType: src.authType,
      partition:
        src.authType === 'linuxdo' || src.authType === 'github'
          ? src.partition
          : defaultAccountPartition(src.authType, accounts.length),
      enabled: src.enabled,
      username: src.username,
      password: '',
      oauthButtonSelector: src.oauthButtonSelector,
      oauthButtonText: src.oauthButtonText
    }
    const next = [...accounts]
    next.splice(index + 1, 0, clone)
    onChange(next)
  }

  const enabledCount = accounts.filter((a) => a.enabled).length

  return (
    <div className="field" data-testid="accounts-section">
      <div className="accounts-section-head">
        <div className="recipe-editor-title">
          <span className="field-label">同站多账号分区 (accounts[])</span>
          {accounts.length > 0 && (
            <span className="field-hint tabular">
              共 {accounts.length} 个 · 启用 {enabledCount} 个
            </span>
          )}
        </div>
        <button
          type="button"
          className="btn-ghost accounts-add-btn"
          onClick={() =>
            onChange([
              ...accounts,
              {
                label: `账号 ${accounts.length + 1}`,
                authType: defaultAuthType,
                partition: defaultAccountPartition(defaultAuthType, accounts.length),
                enabled: true
              }
            ])
          }
          data-testid="btn-add-subaccount"
        >
          <Plus size={14} strokeWidth={2} />
          添加账号
        </button>
      </div>

      {accounts.length === 0 ? (
        <span className="field-hint">
          默认使用站点级单账号配置；如需同一站点串行跑多个独立分区账号（并自动复用
          cf_clearance），可点击添加。
        </span>
      ) : (
        <div className="accounts-card-list">
          {accounts.map((acct, idx) => (
            <div key={acct.id ?? idx} className="account-card" data-testid="subaccount-card">
              <div className="account-card-head">
                <div className="recipe-step-head-left">
                  <span className="recipe-step-index tabular">#{idx + 1}</span>
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={acct.enabled}
                      onChange={(e) => updateAt(idx, (a) => ({ ...a, enabled: e.target.checked }))}
                    />
                    <span>启用</span>
                  </label>
                </div>
                <div className="recipe-step-actions">
                  <button
                    type="button"
                    className="btn-ghost recipe-icon-btn"
                    disabled={idx === 0}
                    onClick={() => moveAt(idx, -1)}
                    aria-label={`上移第 ${idx + 1} 个子账号`}
                    title="上移执行顺序"
                  >
                    <ArrowUp size={14} strokeWidth={2} />
                  </button>
                  <button
                    type="button"
                    className="btn-ghost recipe-icon-btn"
                    disabled={idx === accounts.length - 1}
                    onClick={() => moveAt(idx, 1)}
                    aria-label={`下移第 ${idx + 1} 个子账号`}
                    title="下移执行顺序"
                  >
                    <ArrowDown size={14} strokeWidth={2} />
                  </button>
                  <button
                    type="button"
                    className="btn-ghost recipe-icon-btn"
                    onClick={() => duplicateAt(idx)}
                    aria-label={`复制第 ${idx + 1} 个子账号`}
                    title="复制并分配独立分区"
                    data-testid={`btn-duplicate-subaccount-${idx}`}
                  >
                    <Copy size={14} strokeWidth={2} />
                  </button>
                  <button
                    type="button"
                    className="btn-ghost btn-ghost-danger recipe-icon-btn"
                    onClick={() => onChange(accounts.filter((_, i) => i !== idx))}
                    aria-label={`移除第 ${idx + 1} 个子账号`}
                    title="移除账号"
                  >
                    <Trash2 size={14} strokeWidth={2} />
                  </button>
                </div>
              </div>

              <div className="account-inline-row">
                <input
                  className="text-input"
                  value={acct.label}
                  onChange={(e) => updateAt(idx, (a) => ({ ...a, label: e.target.value }))}
                  placeholder="账号名称"
                />
                <select
                  className="select-input"
                  value={acct.authType}
                  onChange={(e) => {
                    const nextAuth = e.target.value as AuthType
                    updateAt(idx, (a) => {
                      const isAutoCustom = Boolean(
                        a.partition?.startsWith('persist:sitesign-custom-')
                      )
                      const nextPartition =
                        nextAuth === 'linuxdo' || nextAuth === 'github'
                          ? isAutoCustom
                            ? ''
                            : a.partition
                          : a.partition || defaultAccountPartition(nextAuth, idx)
                      return { ...a, authType: nextAuth, partition: nextPartition }
                    })
                  }}
                >
                  <option value="linuxdo">Linux.do</option>
                  <option value="github">GitHub</option>
                  <option value="password">账密</option>
                  <option value="session">保留登录态</option>
                </select>
                <input
                  className="text-input mono-input"
                  value={acct.partition ?? ''}
                  onChange={(e) => updateAt(idx, (a) => ({ ...a, partition: e.target.value }))}
                  placeholder={
                    acct.authType === 'linuxdo' || acct.authType === 'github'
                      ? '留空共享平台会话'
                      : 'persist:sitesign-custom-1'
                  }
                />
              </div>

              <span className="field-hint mono-input">
                实际会话分区: {resolveAccountPartitionPreview(acct)}
              </span>

              {acct.authType === 'password' && (
                <div className="field-row">
                  <input
                    className="text-input"
                    value={acct.username ?? ''}
                    onChange={(e) => updateAt(idx, (a) => ({ ...a, username: e.target.value }))}
                    placeholder="子账号登录名 / 邮箱"
                  />
                  <input
                    type="password"
                    className="text-input"
                    value={acct.password ?? ''}
                    onChange={(e) =>
                      updateAt(idx, (a) => ({
                        ...a,
                        password: e.target.value,
                        clearPassword: false
                      }))
                    }
                    placeholder={acct.hasPassword ? '已保存，留空不修改' : '子账号密码'}
                  />
                </div>
              )}

              {(acct.authType === 'linuxdo' || acct.authType === 'github') && (
                <div className="field-row">
                  <input
                    className="text-input"
                    value={acct.oauthButtonText ?? ''}
                    onChange={(e) =>
                      updateAt(idx, (a) => ({ ...a, oauthButtonText: e.target.value }))
                    }
                    placeholder={`OAuth 按钮文本（默认 ${acct.authType === 'linuxdo' ? 'Linux' : 'GitHub'}）`}
                  />
                  <input
                    className="text-input mono-input"
                    value={acct.oauthButtonSelector ?? ''}
                    onChange={(e) =>
                      updateAt(idx, (a) => ({ ...a, oauthButtonSelector: e.target.value }))
                    }
                    placeholder="OAuth 按钮选择器（可选）"
                  />
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
