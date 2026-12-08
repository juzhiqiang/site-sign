import type { AuthType } from '../../../shared/types'
import { defaultAccountPartition, type AccountDraft } from './form-model'

interface AccountsSectionProps {
  defaultAuthType: AuthType
  accounts: AccountDraft[]
  onChange: (next: AccountDraft[]) => void
}

export function AccountsSection({ defaultAuthType, accounts, onChange }: AccountsSectionProps) {
  const updateAt = (index: number, updater: (acct: AccountDraft) => AccountDraft): void => {
    onChange(accounts.map((a, i) => (i === index ? updater(a) : a)))
  }

  return (
    <div className="field">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span className="field-label">同站多账号分区 (accounts[])</span>
        <button
          type="button"
          className="btn-ghost"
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
          + 添加账号
        </button>
      </div>

      {accounts.length === 0 ? (
        <span className="field-hint">
          默认使用站点级单账号配置；如需同一站点串行跑多个独立分区账号（并自动复用 cf_clearance），可点击添加。
        </span>
      ) : (
        <div className="accounts-card-list">
          {accounts.map((acct, idx) => (
            <div key={acct.id ?? idx} className="account-card">
              <div className="account-card-head">
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={acct.enabled}
                    onChange={(e) => updateAt(idx, (a) => ({ ...a, enabled: e.target.checked }))}
                  />
                  <span>启用</span>
                </label>
                <button
                  type="button"
                  className="btn-ghost btn-ghost-danger"
                  onClick={() => onChange(accounts.filter((_, i) => i !== idx))}
                >
                  移除
                </button>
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
                    onChange={(e) => updateAt(idx, (a) => ({ ...a, password: e.target.value }))}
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
