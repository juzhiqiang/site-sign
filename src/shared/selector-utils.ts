import type { PickedElementResult, PreLoginStep, RecipeStep } from './types'

export type SelectorCandidateKind = 'testid' | 'id' | 'attr' | 'semantic' | 'path'

export interface SelectorCandidate {
  selector: string
  unique: boolean
  kind: SelectorCandidateKind
}

export interface RawPickedElementPayload {
  tagName: string
  id?: string
  role?: string
  inputType?: string
  text: string
  candidates: SelectorCandidate[]
  fallbackPath: string
}

const DYNAMIC_ID_PATTERNS = [
  /^:?r[0-9a-z]+:?$/i,
  /_r_[0-9a-z]+_/i,
  /^(radix|headlessui|mui|rc|el|ant|chakra|mantine|base-ui|reka|aria|react)-/i,
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/i,
  /\d{5,}/
]

export function isDynamicElementId(id?: string): boolean {
  const clean = (id ?? '').trim()
  if (!clean) return false
  return DYNAMIC_ID_PATTERNS.some((re) => re.test(clean))
}

const UTILITY_CLASS_RE =
  /^(?:[a-z0-9-]+:)*!?(?:flex|inline-flex|grid|inline-grid|block|inline-block|hidden|relative|absolute|fixed|sticky|static|truncate|sr-only|notranslate|peer|group|container|prose|cursor-[a-z-]+|select-[a-z-]+|pointer-events-[a-z-]+|overflow(?:-[xy])?-[a-z-]+|items-[a-z-]+|justify-[a-z-]+|content-[a-z-]+|self-[a-z-]+|place-[a-z-]+|shrink(?:-\d+)?|grow(?:-\d+)?|flex-[a-z0-9-]+|grid-[a-z0-9-]+|col-[a-z0-9-]+|row-[a-z0-9-]+|gap(?:-[xy])?-[a-z0-9.[\]-]+|space-[xy]-[a-z0-9.[\]-]+|p[xytrbl]?-[a-z0-9.[\]-]+|m[xytrbl]?-[a-z0-9.[\]-]+|w-[a-z0-9./[\]-]+|h-[a-z0-9./[\]-]+|min-[wh]-[a-z0-9./[\]-]+|max-[wh]-[a-z0-9./[\]-]+|size-[a-z0-9./[\]-]+|text-[a-z0-9./[\]-]+|font-[a-z0-9-]+|leading-[a-z0-9.[\]-]+|tracking-[a-z0-9.[\]-]+|whitespace-[a-z-]+|break-[a-z-]+|bg-[a-z0-9./[\]-]+|from-[a-z0-9./-]+|via-[a-z0-9./-]+|to-[a-z0-9./-]+|border(?:-[trblxy])?(?:-[a-z0-9./[\]-]+)?|rounded(?:-[a-z0-9-]+)?|ring(?:-[a-z0-9./-]+)?|shadow(?:-[a-z0-9-]+)?|opacity-\d+|transition(?:-[a-z]+)?|duration-[a-z0-9[\]]+|ease-[a-z-]+|scale-[a-z0-9.[\]]+|translate-[xy]-[a-z0-9./[\]-]+|rotate-[a-z0-9-]+|z-[a-z0-9[\]-]+|inset(?:-[xy])?-[a-z0-9./-]+|top-[a-z0-9./-]+|right-[a-z0-9./-]+|bottom-[a-z0-9./-]+|left-[a-z0-9./-]+|outline(?:-[a-z0-9-]+)?|tabular-nums|aspect-[a-z0-9/-]+|object-[a-z-]+)$/i

export function isUtilityClassName(cls: string): boolean {
  const clean = cls.trim()
  if (!clean) return true
  if (clean.includes('[') || clean.includes(']') || clean.includes(':')) return true
  return UTILITY_CLASS_RE.test(clean)
}

const KIND_PRIORITY: Record<SelectorCandidateKind, number> = {
  testid: 1,
  id: 2,
  attr: 3,
  semantic: 4,
  path: 5
}

function buildSuggestedStep(
  tagName: string,
  role: string | undefined,
  selector: string,
  text: string
): RecipeStep {
  const tag = tagName.toLowerCase()
  const cleanText = text.trim()
  if (tag === 'input' || tag === 'textarea' || tag === 'select') {
    return {
      type: 'fill',
      selector,
      value: '{{copied}}'
    }
  }
  const isClickable =
    tag === 'button' ||
    tag === 'a' ||
    role === 'button' ||
    role === 'checkbox' ||
    role === 'menuitem' ||
    role === 'tab'
  if (isClickable) {
    return cleanText && cleanText.length <= 24
      ? { type: 'click', selector, text: cleanText }
      : { type: 'click', selector }
  }
  return {
    type: 'extract_text',
    selector,
    saveAs: 'copied'
  }
}

export function buildPickedElementResult(raw: RawPickedElementPayload): PickedElementResult {
  const tagName = (raw.tagName || 'div').toLowerCase()
  const cleanText = (raw.text || '').replace(/\s+/g, ' ').trim().slice(0, 80)
  const hadDynamicId = isDynamicElementId(raw.id)

  const filtered = raw.candidates
    .filter((c) => {
      if (!c.selector || !c.selector.trim()) return false
      if (c.kind === 'id' && hadDynamicId) return false
      return true
    })
    .sort((a, b) => {
      if (a.unique !== b.unique) return a.unique ? -1 : 1
      return KIND_PRIORITY[a.kind] - KIND_PRIORITY[b.kind]
    })

  const uniqueStable = filtered.filter((c) => c.unique && c.kind !== 'path')
  const chosen = uniqueStable[0]?.selector || filtered.find((c) => c.unique)?.selector || raw.fallbackPath
  const isStable = uniqueStable.length > 0

  const altSet = new Set<string>()
  for (const c of filtered) {
    if (c.selector !== chosen) altSet.add(c.selector)
  }
  if (raw.fallbackPath && raw.fallbackPath !== chosen) {
    altSet.add(raw.fallbackPath)
  }

  let warning: string | undefined
  if (!isStable) {
    warning = hadDynamicId
      ? '已自动跳过动态 ID，当前回退为结构路径选择器，若页面改版可能失效，可优先配合按钮文本使用'
      : '未找到唯一稳定属性，当前使用结构路径选择器，建议配合按钮文本或更外层容器使用'
  }

  return {
    selector: chosen,
    alternatives: [...altSet].slice(0, 3),
    tagName,
    text: cleanText,
    inputType: raw.inputType || undefined,
    isStable,
    warning,
    suggestedStep: buildSuggestedStep(tagName, raw.role, chosen, cleanText)
  }
}

const CLICKABLE_INPUT_TYPES = new Set(['button', 'submit', 'reset', 'checkbox', 'radio'])

/**
 * Convert any visually picked element into a safe PreLoginStep.
 * Unlike general check-in steps, pre-login interactions almost always click custom tabs/divs/checkboxes
 * to reveal hidden login methods, reserving `fill` strictly for text-entry inputs.
 */
export function buildPreLoginStepFromPicked(picked: PickedElementResult): PreLoginStep {
  const tag = (picked.tagName || '').toLowerCase()
  const inputType = (picked.inputType || '').toLowerCase()
  if ((tag === 'input' && !CLICKABLE_INPUT_TYPES.has(inputType)) || tag === 'textarea') {
    return {
      type: 'fill',
      selector: picked.selector,
      value: ''
    }
  }
  const cleanText = (picked.text || '').replace(/\s+/g, ' ').trim()
  return cleanText && cleanText.length <= 24
    ? { type: 'click', selector: picked.selector, text: cleanText }
    : { type: 'click', selector: picked.selector }
}
