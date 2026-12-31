import { SITE_PRESETS } from '../../../shared/presets'
import type { AuthType } from '../../../shared/types'
import type { DrawerFormState } from './form-model'

interface BasicInfoSectionProps {
  form: DrawerFormState
  hasCustomWorkflow: boolean
  isEditing: boolean
  onPresetChange: (presetId: string) => void
  onPatch: (patch: Partial<DrawerFormState>) => void
}

export function BasicInfoSection({
  form,
  isEditing,
  hasCustomWorkflow,
  onPresetChange,
  onPatch
}: BasicInfoSectionProps) {
  return (
    <>
      {!isEditing && (
        <div className="field">
          <label className="field-label" htmlFor="preset-select">
            从常见预设快速填充
          </label>
          <select
            id="preset-select"
            className="select-input"
            value={form.presetId}
            onChange={(e) => onPresetChange(e.target.value)}
          >
            <option value="">自定义空白配置</option>
            {SITE_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          {form.presetId && (
            <span className="field-hint">
              {SITE_PRESETS.find((p) => p.id === form.presetId)?.summary}
            </span>
          )}
        </div>
      )}

      <div className="form-section">
        <h3 className="section-heading">基础信息</h3>

        <div className="field-row">
          <div className="field">
            <label className="field-label" htmlFor="site-name">
              站点名称
            </label>
            <input
              id="site-name"
              className="text-input"
              value={form.name}
              onChange={(e) => onPatch({ name: e.target.value })}
              placeholder="例如: 公益中转站"
              required
              data-testid="input-site-name"
            />
          </div>

          <div className="field">
            <label className="field-label" htmlFor="auth-type">
              认证模式
            </label>
            <select
              id="auth-type"
              className="select-input"
              value={form.authType}
              onChange={(e) => {
                const nextType = e.target.value as AuthType
                const trimmedBtn = form.oauthButtonText.trim().toLowerCase()
                let nextOauthBtn = form.oauthButtonText
                if (
                  nextType === 'linuxdo' &&
                  (!trimmedBtn || trimmedBtn === 'github' || trimmedBtn.includes('github'))
                ) {
                  nextOauthBtn = 'Linux'
                } else if (
                  nextType === 'github' &&
                  (!trimmedBtn || trimmedBtn === 'linux' || trimmedBtn.includes('linux'))
                ) {
                  nextOauthBtn = 'GitHub'
                }
                onPatch({ authType: nextType, oauthButtonText: nextOauthBtn })
              }}
              data-testid="select-auth-type"
            >
              <option value="linuxdo">依赖 Linux.do 登录</option>
              <option value="github">依赖 GitHub 登录</option>
              <option value="password">账号密码自动登录</option>
              <option value="session">保留登录态（本人登录）</option>
              <option value="manual">纯手动签到（不自动登录）</option>
            </select>
            {form.authType === 'manual' && !hasCustomWorkflow && (
              <span className="field-hint">
                如需先由程序自动登录再手动签到，请选上方登录方式并在「触发方式」中选「自动登录后手动签到」。
              </span>
            )}
          </div>
        </div>

        <div className="field">
          <label className="field-label" htmlFor="site-url">
            站点主地址
          </label>
          <input
            id="site-url"
            className="text-input"
            value={form.siteUrl}
            onChange={(e) => onPatch({ siteUrl: e.target.value })}
            placeholder="https://example.com"
            required
            data-testid="input-site-url"
          />
        </div>

        <div className="field-row">
          <div className="field">
            <label className="field-label" htmlFor="checkin-url">
              签到页地址（可选）
            </label>
            <input
              id="checkin-url"
              className="text-input"
              value={form.checkinUrl}
              onChange={(e) => onPatch({ checkinUrl: e.target.value })}
              placeholder="默认使用主地址"
              data-testid="input-checkin-url"
            />
          </div>

          {form.authType !== 'manual' && (
            <div className="field">
              <label className="field-label" htmlFor="login-url">
                登录页地址（可选）
              </label>
              <input
                id="login-url"
                className="text-input"
                value={form.loginUrl}
                onChange={(e) => onPatch({ loginUrl: e.target.value })}
                placeholder="https://example.com/login"
                data-testid="input-login-url"
              />
            </div>
          )}
        </div>

        {(form.authType !== 'manual' || hasCustomWorkflow) && (
          <div className="field">
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={form.autoCheckin}
                onChange={(e) => onPatch({ autoCheckin: e.target.checked })}
                data-testid="checkbox-auto-checkin"
              />
              <span>参与自动签到（定时任务、漏签补跑与一键全部签到）</span>
            </label>
            <span className="field-hint">
              关闭后站点保持启用状态，仅不参与自动批量执行，仍可手动单点签到或勾选运行。
            </span>
            {hasCustomWorkflow && (
              <span className="field-hint">
                此开关决定定时、漏签补跑和一键批量的参与范围，签到来源由账号自动化模式决定。
              </span>
            )}
          </div>
        )}
      </div>
    </>
  )
}
