import { describe, expect, it } from 'vitest'
import {
  buildPickedElementResult,
  buildPreLoginStepFromPicked,
  isDynamicElementId,
  isUtilityClassName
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
})
