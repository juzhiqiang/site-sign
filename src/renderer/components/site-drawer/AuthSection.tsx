import { useState } from 'react'
import { parsePreLoginStepsJson } from '../../../shared/recipe-utils'
import type { SessionScope } from '../../../shared/types'
import type { DrawerFormState } from './form-model'
import { RecipeStepsEditor } from './RecipeStepsEditor'

interface AuthSectionProps {
  form: DrawerFormState
  hasSavedPassword: boolean
  onPatch: (patch: Partial<DrawerFormState>) => void
}

function PreLoginStepsDisclosure({
  preLoginStepsJson,
  onChange
}: {
  preLoginStepsJson: string
  onChange: (nextJson: string) => void
}) {
  const [initialOpen] = useState(() => Boolean(preLoginStepsJson.trim()))
  const parsed = parsePreLoginStepsJson(preLoginStepsJson)
  const stepCount = parsed.ok ? parsed.steps.length : 0

  return (
    <details
      className="pre-login-disclosure"
      open={initialOpen || undefined}
      data-testid="pre-login-steps-disclosure"
    >
      <summary className="pre-login-summary" data-testid="pre-login-steps-summary">
        <span>
          登录前动作链（可选 · 展开折叠登录区 / 切 Tab / 关弹窗）
          {stepCount > 0 ? ` · 已配置 ${stepCount} 步` : ''}
        </span>
      </summary>
      <div className="pre-login-body">
        <RecipeStepsEditor variant="pre_login" stepsJson={preLoginStepsJson} onChange={onChange} />
      </div>
    </details>
  )
}

export function AuthSection({ form, hasSavedPassword, onPatch }: AuthSectionProps) {
  if (form.authType === 'linuxdo' || form.authType === 'github') {
    return (
      <div className="form-section">
        <h3 className="section-heading">
          {form.authType === 'linuxdo' ? 'Linux.do 授权规则' : 'GitHub 授权规则'}
        </h3>
        <span className="field-hint">
          执行前会自动检测对应平台是否掉登；若已掉登将直接跳过并提示重新登录。
        </span>

        <div className="field-row">
          <div className="field">
            <label className="field-label" htmlFor="oauth-btn-text">
              OAuth 登录按钮文本
            </label>
            <input
              id="oauth-btn-text"
              className="text-input"
              value={form.oauthButtonText}
              onChange={(e) => onPatch({ oauthButtonText: e.target.value })}
              placeholder={form.authType === 'linuxdo' ? 'Linux' : 'GitHub'}
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="oauth-btn-selector">
              OAuth 按钮 CSS 选择器（可选）
            </label>
            <input
              id="oauth-btn-selector"
              className="text-input mono-input"
              value={form.oauthButtonSelector}
              onChange={(e) => onPatch({ oauthButtonSelector: e.target.value })}
              placeholder="优先于文本匹配"
            />
          </div>
        </div>

        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={form.autoApproveOAuth}
            onChange={(e) => onPatch({ autoApproveOAuth: e.target.checked })}
          />
          <span>遇到 OAuth 授权确认页时自动点击允许授权</span>
        </label>

        <PreLoginStepsDisclosure
          preLoginStepsJson={form.preLoginStepsJson}
          onChange={(preLoginStepsJson) => onPatch({ preLoginStepsJson })}
        />
      </div>
    )
  }

  if (form.authType === 'password') {
    return (
      <div className="form-section">
        <h3 className="section-heading">账号密码凭证</h3>
        <span className="field-hint">
          密码通过 Electron safeStorage 加密保存在本地，不依赖 Linux.do 或 GitHub 登录态。
        </span>

        <div className="field-row">
          <div className="field">
            <label className="field-label" htmlFor="pwd-username">
              登录账号 / 邮箱
            </label>
            <input
              id="pwd-username"
              className="text-input"
              value={form.username}
              onChange={(e) => onPatch({ username: e.target.value })}
              placeholder={
                form.accountsList.length > 0
                  ? '已启用下方多账号配置，此处可留空'
                  : 'user@example.com'
              }
              data-testid="input-username"
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="pwd-password">
              登录密码
            </label>
            <input
              id="pwd-password"
              type="password"
              className="text-input"
              value={form.password}
              onChange={(e) => onPatch({ password: e.target.value })}
              placeholder={hasSavedPassword ? '已加密保存，留空则不修改' : '请输入登录密码'}
              data-testid="input-password"
            />
          </div>
        </div>

        <div className="field-row">
          <div className="field">
            <label className="field-label" htmlFor="sel-user">
              账号输入框选择器（可选）
            </label>
            <input
              id="sel-user"
              className="text-input mono-input"
              value={form.usernameSelector}
              onChange={(e) => onPatch({ usernameSelector: e.target.value })}
              placeholder='input[name="username"]'
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="sel-pass">
              密码输入框选择器（可选）
            </label>
            <input
              id="sel-pass"
              className="text-input mono-input"
              value={form.passwordSelector}
              onChange={(e) => onPatch({ passwordSelector: e.target.value })}
              placeholder='input[type="password"]'
            />
          </div>
        </div>

        <div className="field-row">
          <div className="field">
            <label className="field-label" htmlFor="sel-submit">
              提交按钮选择器（可选）
            </label>
            <input
              id="sel-submit"
              className="text-input mono-input"
              value={form.submitSelector}
              onChange={(e) => onPatch({ submitSelector: e.target.value })}
              placeholder='button[type="submit"]'
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="session-scope">
              Cookie 会话范围
            </label>
            <select
              id="session-scope"
              className="select-input"
              value={form.sessionScope}
              onChange={(e) => onPatch({ sessionScope: e.target.value as SessionScope })}
            >
              <option value="shared">共享持久化会话</option>
              <option value="isolated">独立隔离会话（同域多账号）</option>
            </select>
          </div>
        </div>

        <PreLoginStepsDisclosure
          preLoginStepsJson={form.preLoginStepsJson}
          onChange={(preLoginStepsJson) => onPatch({ preLoginStepsJson })}
        />
      </div>
    )
  }

  return null
}
