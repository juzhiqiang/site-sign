import type { DrawerFormState } from './form-model'

interface KeywordsSectionProps {
  form: DrawerFormState
  onPatch: (patch: Partial<DrawerFormState>) => void
}

export function KeywordsSection({ form, onPatch }: KeywordsSectionProps) {
  return (
    <div className="form-section">
      <h3 className="section-heading">结果关键词识别</h3>
      <div className="field">
        <label className="field-label" htmlFor="kw-success">
          签到成功关键词（逗号分隔）
        </label>
        <input
          id="kw-success"
          className="text-input"
          value={form.successKeywords}
          onChange={(e) => onPatch({ successKeywords: e.target.value })}
          placeholder="签到成功, 获得, 已领取"
        />
      </div>
      <div className="field">
        <label className="field-label" htmlFor="kw-already">
          今日已签关键词（逗号分隔）
        </label>
        <input
          id="kw-already"
          className="text-input"
          value={form.alreadySignedKeywords}
          onChange={(e) => onPatch({ alreadySignedKeywords: e.target.value })}
          placeholder="已签到, 今日已签"
        />
      </div>
      <div className="field">
        <label className="field-label" htmlFor="kw-failure">
          签到失败关键词（逗号分隔，可选）
        </label>
        <input
          id="kw-failure"
          className="text-input"
          value={form.failureKeywords}
          onChange={(e) => onPatch({ failureKeywords: e.target.value })}
          placeholder="签到失败, 权限不足, 请先验证"
        />
      </div>
      <div className="field">
        <label className="field-label" htmlFor="site-notes">
          备注（可选）
        </label>
        <input
          id="site-notes"
          className="text-input"
          value={form.notes}
          onChange={(e) => onPatch({ notes: e.target.value })}
          placeholder="记录特殊规则或注意事项"
        />
      </div>
    </div>
  )
}
