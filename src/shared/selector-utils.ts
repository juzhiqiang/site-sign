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
  text: string,
  inputType?: string
): RecipeStep {
  const tag = tagName.toLowerCase()
  const cleanText = text.trim()
  const buttonInput = tag === 'input' && (inputType === 'button' || inputType === 'submit')
  if ((tag === 'input' && !buttonInput) || tag === 'textarea' || tag === 'select') {
    return {
      type: 'fill',
      selector,
      value: '{{copied}}'
    }
  }
  const isClickable =
    buttonInput ||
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

  // A button label may change on submission. Prefer an invariant, unique
  // container path to a selector tied to the displayed status or CSS state.
  const isButton =
    tagName === 'button' ||
    raw.role === 'button' ||
    (tagName === 'input' && ['button', 'submit'].includes(raw.inputType ?? ''))
  const priority = (c: SelectorCandidate) => {
    if (isButton) {
      if (c.kind === 'semantic' && c.selector.endsWith(' ' + tagName)) return 2.5
      if (c.kind === 'attr' && /\[(aria-label|title)=/.test(c.selector)) return 4.5
    }
    return KIND_PRIORITY[c.kind]
  }
  const filtered = raw.candidates
    .filter((c) => {
      if (!c.selector || !c.selector.trim()) return false
      if (c.kind === 'id' && hadDynamicId) return false
      return true
    })
    .sort((a, b) => {
      if (a.unique !== b.unique) return a.unique ? -1 : 1
      return priority(a) - priority(b)
    })

  const uniqueStable = filtered.filter((c) => c.unique && c.kind !== 'path')
  const chosen =
    uniqueStable[0]?.selector || filtered.find((c) => c.unique)?.selector || raw.fallbackPath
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
    suggestedStep: buildSuggestedStep(tagName, raw.role, chosen, cleanText, raw.inputType)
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

export interface ParsedIframeSelector {
  isIframeScoped: boolean
  /** Case-insensitive substring hints matched against subframe URLs */
  frameUrlHints: string[]
  /** Exact frame.name hints matched against subframes */
  frameNameHints: string[]
  /** Selector evaluated inside the target frame (may still include Shadow DOM `>>>`) */
  innerSelector: string
}

const IFRAME_SEGMENT_RE =
  /^iframe(?:[#.][^[\s>]+)?(?:\[\s*(src|name)\s*(?:\*|\^|\$)?=\s*(?:"([^"]*)"|'([^']*)')\s*\])?$/i

/**
 * Parse optional leading `iframe[src*="..."] >>> ` / `iframe >>> ` prefixes without ever
 * mistaking Shadow DOM piercing selectors (e.g. `#ck-widget-host >>> #fab`) for iframes.
 */
export function parseIframeSelector(selector?: string): ParsedIframeSelector {
  const raw = (selector ?? '').trim()
  if (!raw || !raw.includes('>>>')) {
    return {
      isIframeScoped: false,
      frameUrlHints: [],
      frameNameHints: [],
      innerSelector: raw
    }
  }

  const segments = raw
    .split('>>>')
    .map((s) => s.trim())
    .filter(Boolean)

  let consumed = 0
  const frameUrlHints: string[] = []
  const frameNameHints: string[] = []

  // Never consume the final segment (it is the element selector inside the iframe)
  while (consumed < segments.length - 1) {
    const match = segments[consumed].match(IFRAME_SEGMENT_RE)
    if (!match) break
    const attrName = match[1]?.toLowerCase()
    const attrVal = (match[2] ?? match[3] ?? '').trim()
    if (attrName === 'src' && attrVal) {
      frameUrlHints.push(attrVal)
    } else if (attrName === 'name' && attrVal) {
      frameNameHints.push(attrVal)
    }
    consumed += 1
  }

  if (consumed === 0) {
    return {
      isIframeScoped: false,
      frameUrlHints: [],
      frameNameHints: [],
      innerSelector: raw
    }
  }

  return {
    isIframeScoped: true,
    frameUrlHints,
    frameNameHints,
    innerSelector: segments.slice(consumed).join(' >>> ')
  }
}

function escapeAttrValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

/**
 * Build a stable, query-stripped iframe selector prefix (e.g. `iframe[src*="checkin.example.com"] >>> `)
 * for an element picked inside an embedded subframe.
 */
export function buildIframeSelectorPrefix(
  frameUrl: string,
  mainFrameUrl: string,
  frameName?: string
): string {
  const cleanFrameUrl = (frameUrl || '').trim()
  try {
    const parsedFrame = new URL(cleanFrameUrl)
    if (parsedFrame.protocol === 'http:' || parsedFrame.protocol === 'https:') {
      let mainHost = ''
      try {
        mainHost = new URL((mainFrameUrl || '').trim()).host.toLowerCase()
      } catch {
        mainHost = ''
      }
      const frameHost = parsedFrame.host.toLowerCase()
      if (frameHost && frameHost !== mainHost) {
        return `iframe[src*="${escapeAttrValue(frameHost)}"] >>> `
      }
      const pathname = parsedFrame.pathname.replace(/\/+$/, '')
      if (pathname && pathname !== '/' && pathname.length <= 80) {
        return `iframe[src*="${escapeAttrValue(pathname)}"] >>> `
      }
    }
  } catch {
    // fall through to frameName / generic prefix
  }

  const cleanName = (frameName || '').trim()
  if (cleanName && cleanName.length <= 40 && !isDynamicElementId(cleanName)) {
    return `iframe[name="${escapeAttrValue(cleanName)}"] >>> `
  }

  return 'iframe >>> '
}

export function applyIframePrefixToPickedPayload(
  raw: RawPickedElementPayload,
  iframePrefix: string
): RawPickedElementPayload {
  const prefix = iframePrefix.trim() ? iframePrefix : ''
  if (!prefix) return raw
  const addPrefix = (sel: string): string => {
    const trimmed = sel.trim()
    if (!trimmed) return trimmed
    return `${prefix}${trimmed}`
  }
  return {
    ...raw,
    candidates: raw.candidates.map((c) => ({
      ...c,
      selector: addPrefix(c.selector)
    })),
    fallbackPath: addPrefix(raw.fallbackPath)
  }
}

/**
 * Order candidate frames for a parsed selector:
 * - Non-iframe selector: keep original order (mainFrame first, then interactable subframes).
 * - Iframe-scoped selector: skip mainFrame completely, prefer subframes matching URL/name hints,
 *   then fall back to remaining subframes in case the embedded frame URL migrated slightly.
 */
export function orderFramesForSelector<
  T extends { url: string; name?: string; isMainFrame?: boolean }
>(frames: T[], parsed: ParsedIframeSelector): T[] {
  if (!parsed.isIframeScoped) return frames
  const subframes = frames.filter((f, idx) =>
    typeof f.isMainFrame === 'boolean' ? !f.isMainFrame : idx > 0
  )
  if (subframes.length <= 1) return subframes
  if (parsed.frameUrlHints.length === 0 && parsed.frameNameHints.length === 0) {
    return subframes
  }

  const matched: T[] = []
  const rest: T[] = []
  for (const frame of subframes) {
    const lowerUrl = (frame.url || '').toLowerCase()
    const frameName = (frame.name || '').trim()
    const urlOk = parsed.frameUrlHints.every((hint) => lowerUrl.includes(hint.toLowerCase()))
    const nameOk =
      parsed.frameNameHints.length === 0 ||
      parsed.frameNameHints.some((hint) => frameName === hint)
    if (urlOk && nameOk) {
      matched.push(frame)
    } else {
      rest.push(frame)
    }
  }
  return [...matched, ...rest]
}
