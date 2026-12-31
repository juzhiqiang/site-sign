import type { CheckinActionMode } from '../../../shared/types'
import type { DrawerFormState } from './form-model'
import { RecipeStepsEditor } from './RecipeStepsEditor'

interface CheckinActionSectionProps {
  form: DrawerFormState
  hasCustomWorkflow?: boolean
  onPatch: (patch: Partial<DrawerFormState>) => void
}

export function CheckinActionSection({
  form,
  hasCustomWorkflow = false,
  onPatch
}: CheckinActionSectionProps) {
  if (form.authType === 'manual') return null

  return (
    <div className="form-section">
      <h3 className="section-heading">签到动作与判定</h3>

      {hasCustomWorkflow && (
        <div className="field-hint workflow-scope-hint" role="note">
          当前站点存在已保存的账号流程。流程编辑器中的「自定义自动化」决定对应账号实际执行的签到步骤。这里的签到按钮和「站点动作链（Recipe
          DSL）」属于本站共享规则，当前执行模式为「内置自动化」时使用。Recipe
          动作链还可以显式调用账号流程。要编辑账号流程，请在内置浏览器打开「流程」。
        </div>
      )}

      <div className="field-row">
        <div className="field">
          <label className="field-label" htmlFor="checkin-mode">
            {hasCustomWorkflow ? '本站共享签到规则' : '触发方式'}
          </label>
          <select
            id="checkin-mode"
            className="select-input"
            value={form.mode}
            onChange={(e) => onPatch({ mode: e.target.value as CheckinActionMode })}
            data-testid="select-checkin-mode"
          >
            <option value="click">点击页面签到按钮</option>
            <option value="fetch">页面上下文调用接口 (fetch)</option>
            <option value="visit">登录后访问页面即签到</option>
            <option value="steps">自定义动作链（Recipe DSL）</option>
            <option value="manual">自动登录后手动签到</option>
          </select>
        </div>

        <div className="field">
          <label className="field-label" htmlFor="cf-wait">
            Cloudflare 静默等待秒数（可选）
          </label>
          <input
            id="cf-wait"
            type="number"
            min={2}
            max={60}
            className="text-input tabular"
            value={form.cfAutoWaitSeconds}
            onChange={(e) => onPatch({ cfAutoWaitSeconds: e.target.value })}
            placeholder="默认跟随全局设置"
          />
        </div>
      </div>

      {form.mode === 'click' && (
        <div className="field-row">
          <div className="field">
            <label className="field-label" htmlFor="btn-text">
              签到按钮文本
            </label>
            <input
              id="btn-text"
              className="text-input"
              value={form.buttonText}
              onChange={(e) => onPatch({ buttonText: e.target.value })}
              placeholder="签到"
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="btn-selector">
              签到按钮 CSS 选择器（可选）
            </label>
            <input
              id="btn-selector"
              className="text-input mono-input"
              value={form.buttonSelector}
              onChange={(e) => onPatch({ buttonSelector: e.target.value })}
              placeholder="#checkin-btn"
            />
          </div>
        </div>
      )}

      {form.mode === 'fetch' && (
        <>
          <div className="field-row">
            <div className="field">
              <label className="field-label" htmlFor="fetch-url">
                签到接口路径 / URL
              </label>
              <input
                id="fetch-url"
                className="text-input mono-input"
                value={form.fetchUrl}
                onChange={(e) => onPatch({ fetchUrl: e.target.value })}
                placeholder="/api/user/checkin"
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="fetch-method">
                请求方法
              </label>
              <select
                id="fetch-method"
                className="select-input"
                value={form.fetchMethod}
                onChange={(e) => onPatch({ fetchMethod: e.target.value as 'GET' | 'POST' })}
              >
                <option value="POST">POST</option>
                <option value="GET">GET</option>
              </select>
            </div>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="fetch-headers">
              自定义请求头 JSON（可选）
            </label>
            <textarea
              id="fetch-headers"
              className="textarea-input mono-input"
              rows={2}
              value={form.fetchHeadersJson}
              onChange={(e) => onPatch({ fetchHeadersJson: e.target.value })}
              placeholder='{"X-Requested-With":"XMLHttpRequest"}'
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="fetch-body">
              请求体 JSON（可选）
            </label>
            <textarea
              id="fetch-body"
              className="textarea-input mono-input"
              value={form.fetchBody}
              onChange={(e) => onPatch({ fetchBody: e.target.value })}
              placeholder='{"action":"checkin"}'
            />
          </div>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={form.extractNewApiUserHeader}
              onChange={(e) => onPatch({ extractNewApiUserHeader: e.target.checked })}
            />
            <span>自动从 localStorage 提取 New-Api-User 请求头</span>
          </label>
        </>
      )}

      {form.mode === 'manual' && (
        <span className="field-hint">
          程序会先按上方认证模式自动登录，单站执行完成后立即在内置浏览器打开目标页（批量执行时归入顶部手工待办队列），由你手动签到并自动识别关键词或手动标记已签。
        </span>
      )}

      {form.mode === 'steps' && (
        <RecipeStepsEditor
          stepsJson={form.stepsJson}
          onChange={(nextJson) => onPatch({ stepsJson: nextJson })}
        />
      )}

      <div className="field-row">
        <div className="field">
          <label className="field-label" htmlFor="response-json-path">
            响应 JSON 路径（可选）
          </label>
          <input
            id="response-json-path"
            name="responseJsonPath"
            className="text-input mono-input"
            value={form.responseJsonPath}
            onChange={(e) => onPatch({ responseJsonPath: e.target.value })}
            placeholder="data.success"
            aria-describedby="response-assertion-hint"
            spellCheck={false}
          />
        </div>
        <div className="field">
          <label className="field-label" htmlFor="response-equals-json">
            期望值（JSON 标量，可选）
          </label>
          <input
            id="response-equals-json"
            name="responseEqualsJson"
            className="text-input mono-input"
            value={form.responseEqualsJson}
            onChange={(e) => onPatch({ responseEqualsJson: e.target.value })}
            placeholder={'true / 0 / "成功" / null'}
            aria-describedby="response-assertion-hint"
            spellCheck={false}
          />
        </div>
      </div>
      <details>
        <summary>只读签到状态查询（可选）</summary>
        <p className="field-hint">
          用于待核实结果和候选验证。请填写同源、无副作用、表示今天已签的 GET 接口。
        </p>
        <input
          className="text-input"
          aria-label="只读查询地址"
          value={form.statusUrl}
          onChange={(e) => onPatch({ statusUrl: e.target.value })}
          placeholder="/api/status"
        />
        <div className="field-row">
          <input
            className="text-input"
            aria-label="今日状态字段"
            value={form.statusPath}
            onChange={(e) => onPatch({ statusPath: e.target.value })}
            placeholder="data.signedToday"
          />
          <input
            className="text-input"
            aria-label="已签期望值"
            value={form.statusEquals}
            onChange={(e) => onPatch({ statusEquals: e.target.value })}
            placeholder="true"
          />
        </div>
      </details>
      <span id="response-assertion-hint" className="field-hint">
        两项同时填写启用响应断言，字符串需加双引号；两项均留空时不使用断言。
      </span>

      <div className="field-row">
        <div className="field">
          <label className="field-label" htmlFor="logged-in-sel">
            已登录校验选择器（可选）
          </label>
          <input
            id="logged-in-sel"
            className="text-input mono-input"
            value={form.loggedInSelector}
            onChange={(e) => onPatch({ loggedInSelector: e.target.value })}
            placeholder="#current-user"
          />
        </div>
        <div className="field">
          <label className="field-label" htmlFor="settle-delay">
            页面就绪额外等待 (ms)
          </label>
          <input
            id="settle-delay"
            type="number"
            min={0}
            max={5000}
            className="text-input tabular"
            value={form.settleDelayMs}
            onChange={(e) => onPatch({ settleDelayMs: e.target.value })}
          />
        </div>
      </div>

      <div className="field">
        <label className="field-label" htmlFor="login-patterns">
          未登录跳转路径关键词（逗号分隔）
        </label>
        <input
          id="login-patterns"
          className="text-input mono-input"
          value={form.loginRedirectPatterns}
          onChange={(e) => onPatch({ loginRedirectPatterns: e.target.value })}
          placeholder="/login, /signin"
        />
      </div>
    </div>
  )
}
