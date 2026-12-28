import { describe, expect, it } from 'vitest'
import {
  applyIframePrefixToPickedPayload,
  buildIframeSelectorPrefix,
  buildPickedElementResult,
  buildPreLoginStepFromPicked,
  isDynamicElementId,
  isUtilityClassName,
  orderFramesForSelector,
  parseIframeSelector
} from '../../src/shared/selector-utils'

describe('selector-utils visual picker generator', () => {
  it('identifies dynamic React/Base UI/Radix/UUID IDs and allows clean semantic IDs', () => {
    expect(isDynamicElementId('base-ui-_r_sl_')).toBe(true)
    expect(isDynamicElementId(':r1a:')).toBe(true)
    expect(isDynamicElementId('radix-12')).toBe(true)
    expect(isDynamicElementId('btn-550e8400-e29b-41d4-a716-446655440000')).toBe(true)
    expect(isDynamicElementId('item-1796704129504')).toBe(true)

    expect(isDynamicElementId('checkinBtn')).toBe(false)
    expect(isDynamicElementId('checkin-phrase')).toBe(false)
    expect(isDynamicElementId('js-oauth-authorize-btn')).toBe(false)
  })

  it('filters out Tailwind utility classes while keeping semantic class names', () => {
    expect(isUtilityClassName('px-4')).toBe(true)
    expect(isUtilityClassName('bg-sky-500')).toBe(true)
    expect(isUtilityClassName('hover:bg-sky-600')).toBe(true)
    expect(isUtilityClassName('sm:text-xl')).toBe(true)
    expect(isUtilityClassName('min-h-11')).toBe(true)
    expect(isUtilityClassName('flex')).toBe(true)

    expect(isUtilityClassName('spin-button')).toBe(false)
    expect(isUtilityClassName('login-btn')).toBe(false)
  })

  it('prefers unique data-testid over dynamic IDs and formats attribute selector properly', () => {
    const res = buildPickedElementResult({
      tagName: 'button',
      id: 'base-ui-_r_sl_',
      text: '确认签到',
      candidates: [
        { selector: '[data-testid="confirm-checkin"]', unique: true, kind: 'testid' },
        { selector: '#base-ui-_r_sl_', unique: true, kind: 'id' },
        { selector: 'button:nth-of-type(2)', unique: true, kind: 'path' }
      ],
      fallbackPath: 'form#checkin-phrase-form > button:nth-of-type(2)'
    })

    expect(res.selector).toBe('[data-testid="confirm-checkin"]')
    expect(res.isStable).toBe(true)
    expect(res.suggestedStep).toEqual({
      type: 'click',
      selector: '[data-testid="confirm-checkin"]',
      text: '确认签到'
    })
  })

  it('skips dynamic Base UI ID and warns when falling back to structural path', () => {
    const res = buildPickedElementResult({
      tagName: 'button',
      id: 'base-ui-_r_sl_',
      text: '立即签到',
      candidates: [{ selector: '#base-ui-_r_sl_', unique: true, kind: 'id' }],
      fallbackPath: 'main > div:nth-of-type(2) > button:nth-of-type(1)'
    })

    expect(res.selector).toBe('main > div:nth-of-type(2) > button:nth-of-type(1)')
    expect(res.isStable).toBe(false)
    expect(res.warning).toContain('动态 ID')
  })

  it('keeps button inputs clickable and prefers stable parent selectors over state labels', () => {
    const picked = buildPickedElementResult({
      tagName: 'input',
      inputType: 'submit',
      text: '已签到',
      candidates: [
        { kind: 'attr', selector: 'input[aria-label="已签到"]', unique: true },
        { kind: 'semantic', selector: '#panel input', unique: true }
      ],
      fallbackPath: 'div > input'
    })
    expect(picked.selector).toBe('#panel input')
    expect(picked.suggestedStep.type).toBe('click')
  })

  it('generates fill step for inputs and extract_text step for static text nodes', () => {
    const inputRes = buildPickedElementResult({
      tagName: 'input',
      id: 'checkin-phrase',
      inputType: 'text',
      text: '',
      candidates: [{ selector: '#checkin-phrase', unique: true, kind: 'id' }],
      fallbackPath: 'form#checkin-phrase-form > input#checkin-phrase'
    })
    expect(inputRes.selector).toBe('#checkin-phrase')
    expect(inputRes.suggestedStep).toEqual({
      type: 'fill',
      selector: '#checkin-phrase',
      value: '{{copied}}'
    })

    const spanRes = buildPickedElementResult({
      tagName: 'span',
      text: '晚晚舟吃了不烧心',
      candidates: [
        { selector: '#checkin-phrase-form span.font-bold', unique: true, kind: 'semantic' }
      ],
      fallbackPath: '#checkin-phrase-form > div > span'
    })
    expect(spanRes.selector).toBe('#checkin-phrase-form span.font-bold')
    expect(spanRes.suggestedStep).toEqual({
      type: 'extract_text',
      selector: '#checkin-phrase-form span.font-bold',
      saveAs: 'copied'
    })
  })

  it('ranks shadow-piercing >>> selectors cleanly and creates click steps for Shadow DOM floating buttons', () => {
    const res = buildPickedElementResult({
      tagName: 'button',
      id: 'fab',
      text: '签到',
      candidates: [
        { selector: '#ck-widget-host >>> #fab', unique: true, kind: 'id' },
        { selector: '#ck-widget-host >>> button[title="每日签到"]', unique: true, kind: 'attr' },
        { selector: '#ck-widget-host >>> button.fab', unique: true, kind: 'semantic' },
        { selector: '#ck-widget-host >>> button', unique: false, kind: 'path' }
      ],
      fallbackPath: '#ck-widget-host >>> button'
    })

    expect(res.selector).toBe('#ck-widget-host >>> #fab')
    expect(res.isStable).toBe(true)
    expect(res.alternatives).toContain('#ck-widget-host >>> button[title="每日签到"]')
    expect(res.suggestedStep).toEqual({
      type: 'click',
      selector: '#ck-widget-host >>> #fab',
      text: '签到'
    })
  })

  it('converts picked elements into preLoginSteps: click for tabs/divs/checkboxes and fill for text inputs', () => {
    const divTab = buildPickedElementResult({
      tagName: 'div',
      text: '切换到其他登录方式',
      candidates: [{ selector: '.login-tab-other', unique: true, kind: 'semantic' }],
      fallbackPath: 'main > div.login-tab-other'
    })
    expect(buildPreLoginStepFromPicked(divTab)).toEqual({
      type: 'click',
      selector: '.login-tab-other',
      text: '切换到其他登录方式'
    })

    const checkbox = buildPickedElementResult({
      tagName: 'input',
      inputType: 'checkbox',
      text: '',
      candidates: [{ selector: '#agree-terms', unique: true, kind: 'id' }],
      fallbackPath: 'form > input#agree-terms'
    })
    expect(buildPreLoginStepFromPicked(checkbox)).toEqual({
      type: 'click',
      selector: '#agree-terms'
    })

    const textInput = buildPickedElementResult({
      tagName: 'input',
      inputType: 'text',
      text: '',
      candidates: [{ selector: 'input[name="tenant"]', unique: true, kind: 'attr' }],
      fallbackPath: 'form > input'
    })
    expect(buildPreLoginStepFromPicked(textInput)).toEqual({
      type: 'fill',
      selector: 'input[name="tenant"]',
      value: ''
    })
  })

  it('parses iframe-scoped >>> selectors without confusing Shadow DOM host selectors', () => {
    expect(parseIframeSelector('#checkin-btn')).toEqual({
      isIframeScoped: false,
      frameUrlHints: [],
      frameNameHints: [],
      innerSelector: '#checkin-btn'
    })
    expect(parseIframeSelector('#ck-widget-host >>> #fab')).toEqual({
      isIframeScoped: false,
      frameUrlHints: [],
      frameNameHints: [],
      innerSelector: '#ck-widget-host >>> #fab'
    })
    expect(parseIframeSelector('iframe >>> #daily-btn')).toEqual({
      isIframeScoped: true,
      frameUrlHints: [],
      frameNameHints: [],
      innerSelector: '#daily-btn'
    })
    expect(parseIframeSelector('iframe[src*="checkin.omniai.cc"] >>> button.checkin')).toEqual({
      isIframeScoped: true,
      frameUrlHints: ['checkin.omniai.cc'],
      frameNameHints: [],
      innerSelector: 'button.checkin'
    })
    expect(
      parseIframeSelector('iframe[src*="/embed/checkin"] >>> #shadow-host >>> button#go')
    ).toEqual({
      isIframeScoped: true,
      frameUrlHints: ['/embed/checkin'],
      frameNameHints: [],
      innerSelector: '#shadow-host >>> button#go'
    })
    expect(parseIframeSelector('iframe[name="daily_frame"] >>> [data-testid="sign"]')).toEqual({
      isIframeScoped: true,
      frameUrlHints: [],
      frameNameHints: ['daily_frame'],
      innerSelector: '[data-testid="sign"]'
    })
  })

  it('builds stable query-stripped iframe selector prefixes and prefixes picked payloads', () => {
    expect(
      buildIframeSelectorPrefix(
        'https://checkin.omniai.cc/daily?token=ephemeral123#top',
        'https://sub.omniai.cc/custom/daily-checkin'
      )
    ).toBe('iframe[src*="checkin.omniai.cc"] >>> ')

    expect(
      buildIframeSelectorPrefix(
        'https://sub.omniai.cc/embed/daily-checkin?ts=999',
        'https://sub.omniai.cc/custom/daily-checkin'
      )
    ).toBe('iframe[src*="/embed/daily-checkin"] >>> ')

    expect(
      buildIframeSelectorPrefix(
        'about:srcdoc',
        'https://sub.omniai.cc/custom/daily-checkin',
        'checkinFrame'
      )
    ).toBe('iframe[name="checkinFrame"] >>> ')

    expect(
      buildIframeSelectorPrefix(
        'about:srcdoc',
        'https://sub.omniai.cc/custom/daily-checkin',
        'radix-12345'
      )
    ).toBe('iframe >>> ')

    const prefixed = applyIframePrefixToPickedPayload(
      {
        tagName: 'button',
        id: 'daily-sign-btn',
        text: '立即签到',
        candidates: [
          { selector: '#daily-sign-btn', unique: true, kind: 'id' },
          { selector: 'button.primary', unique: true, kind: 'semantic' }
        ],
        fallbackPath: 'main > button'
      },
      'iframe[src*="checkin.omniai.cc"] >>> '
    )
    const built = buildPickedElementResult(prefixed)
    expect(built.selector).toBe('iframe[src*="checkin.omniai.cc"] >>> #daily-sign-btn')
    expect(built.alternatives).toContain('iframe[src*="checkin.omniai.cc"] >>> button.primary')
    expect(built.suggestedStep).toEqual({
      type: 'click',
      selector: 'iframe[src*="checkin.omniai.cc"] >>> #daily-sign-btn',
      text: '立即签到'
    })
  })

  it('orders frames so iframe-scoped selectors skip mainFrame and prefer matching subframes', () => {
    const frames = [
      { id: 'main', url: 'https://sub.omniai.cc/custom/daily-checkin', name: '', isMainFrame: true },
      { id: 'other', url: 'https://chat.omniai.cc/widget', name: 'chat', isMainFrame: false },
      { id: 'checkin', url: 'https://checkin.omniai.cc/app', name: 'daily', isMainFrame: false }
    ]

    const plain = orderFramesForSelector(frames, parseIframeSelector('#btn'))
    expect(plain.map((f) => f.id)).toEqual(['main', 'other', 'checkin'])

    const targeted = orderFramesForSelector(
      frames,
      parseIframeSelector('iframe[src*="checkin.omniai.cc"] >>> #btn')
    )
    expect(targeted.map((f) => f.id)).toEqual(['checkin', 'other'])

    const genericIframe = orderFramesForSelector(frames, parseIframeSelector('iframe >>> #btn'))
    expect(genericIframe.map((f) => f.id)).toEqual(['other', 'checkin'])
  })
})
