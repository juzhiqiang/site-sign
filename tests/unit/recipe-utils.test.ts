import { describe, expect, it } from 'vitest'
import {
  PHRASE_MODAL_RECIPE_TEMPLATE,
  RECIPE_STEP_METAS,
  createDefaultRecipeStep,
  moveRecipeStep,
  parseRecipeStepsJson,
  serializeRecipeSteps,
  validateRecipeSteps
} from '../../src/shared/recipe-utils'

describe('recipe-utils', () => {
  it('creates valid default steps for every supported RecipeStepType', () => {
    const steps = RECIPE_STEP_METAS.map((meta) => createDefaultRecipeStep(meta.type))
    expect(steps).toHaveLength(RECIPE_STEP_METAS.length)
    expect(validateRecipeSteps(steps)).toBeNull()

    const json = serializeRecipeSteps(steps)
    const parsed = parseRecipeStepsJson(json)
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.steps).toEqual(steps)
    }
  })

  it('validates the built-in phrase modal template cleanly', () => {
    expect(PHRASE_MODAL_RECIPE_TEMPLATE.length).toBeGreaterThanOrEqual(6)
    expect(validateRecipeSteps(PHRASE_MODAL_RECIPE_TEMPLATE)).toBeNull()
  })

  it('parses empty text as empty array and reports syntax or unknown-type errors', () => {
    expect(parseRecipeStepsJson('   ')).toEqual({ ok: true, steps: [] })
    expect(serializeRecipeSteps([])).toBe('')

    const syntaxErr = parseRecipeStepsJson('[{"type": "click"')
    expect(syntaxErr.ok).toBe(false)

    const notArrayErr = parseRecipeStepsJson('{"type": "click"}')
    expect(notArrayErr.ok).toBe(false)

    const unknownTypeErr = parseRecipeStepsJson('[{"type": "unknown_op"}]')
    expect(unknownTypeErr.ok).toBe(false)
    if (!unknownTypeErr.ok) {
      expect(unknownTypeErr.error).toContain('未知类型')
    }
  })

  it('catches missing required fields during semantic validation', () => {
    expect(validateRecipeSteps([{ type: 'click' }])).toContain('第 1 步')
    expect(validateRecipeSteps([{ type: 'extract_text', selector: '' }])).toContain('extract_text')
    expect(validateRecipeSteps([{ type: 'fill', selector: '  ', value: 'x' }])).toContain('fill')
    expect(validateRecipeSteps([{ type: 'assert_text', keywords: [] }])).toContain('assert_text')
    expect(validateRecipeSteps([{ type: 'wait', ms: -10 }])).toContain('wait')
  })

  it('moves steps immutably within bounds', () => {
    const original = [
      createDefaultRecipeStep('click'),
      createDefaultRecipeStep('wait'),
      createDefaultRecipeStep('assert_text')
    ]
    const movedDown = moveRecipeStep(original, 0, 1)
    expect(movedDown.map((s) => s.type)).toEqual(['wait', 'click', 'assert_text'])
    expect(original.map((s) => s.type)).toEqual(['click', 'wait', 'assert_text'])

    // Out-of-bounds move returns original reference
    expect(moveRecipeStep(original, 0, -1)).toBe(original)
    expect(moveRecipeStep(original, 2, 1)).toBe(original)
  })
})
