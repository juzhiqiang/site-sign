import { describe, expect, it } from 'vitest'
import { validateIpcArguments, isTrustedSender } from '../../src/main/ipc/validation'
import { IPC_CHANNELS } from '../../src/shared/ipc'
describe('IPC boundary', () => {
  it('rejects remote and subframe senders', () => {
    expect(isTrustedSender(4, 4, true)).toBe(true)
    expect(isTrustedSender(5, 4, true)).toBe(false)
    expect(isTrustedSender(4, 4, false)).toBe(false)
  })
  it('rejects malformed settings and bulk targets before any mutation', () => {
    expect(() =>
      validateIpcArguments(IPC_CHANNELS.UPDATE_SETTINGS, [{ batchConcurrency: 99 }])
    ).toThrow()
    expect(() => validateIpcArguments(IPC_CHANNELS.RUN_SELECTED, [['ok', 5]])).toThrow()
    expect(() => validateIpcArguments(IPC_CHANNELS.CHECK_IDENTITY, ['other'])).toThrow()
    expect(() => validateIpcArguments(IPC_CHANNELS.CLEAR_SKIPPED_SITES, ['other'])).toThrow()
    expect(() => validateIpcArguments(IPC_CHANNELS.CLEAR_SKIPPED_SITES, ['linuxdo'])).not.toThrow()
    expect(() => validateIpcArguments(IPC_CHANNELS.CLEAR_SKIPPED_SITES, [])).not.toThrow()
    expect(() =>
      validateIpcArguments(IPC_CHANNELS.EMBEDDED_BROWSER_NAVIGATE, ['javascript:alert(1)'])
    ).toThrow()
    expect(() => validateIpcArguments(IPC_CHANNELS.RUN_SELECTED, [['ok'], true])).not.toThrow()
    expect(() => validateIpcArguments(IPC_CHANNELS.CHECK_FOR_UPDATES, [])).not.toThrow()
    expect(() => validateIpcArguments(IPC_CHANNELS.DOWNLOAD_UPDATE, ['https://evil'])).toThrow()
    expect(() => validateIpcArguments(IPC_CHANNELS.INSTALL_UPDATE, ['/tmp/x'])).toThrow()
    expect(() =>
      validateIpcArguments(IPC_CHANNELS.EMBEDDED_BROWSER_ACTION, ['zoom_in'])
    ).not.toThrow()
    expect(() =>
      validateIpcArguments(IPC_CHANNELS.EMBEDDED_BROWSER_ACTION, ['evil_cmd'])
    ).toThrow()
    expect(() =>
      validateIpcArguments(IPC_CHANNELS.EMBEDDED_BROWSER_FIND, ['keyword', { forward: true }])
    ).not.toThrow()
    expect(() =>
      validateIpcArguments(IPC_CHANNELS.EMBEDDED_BROWSER_FIND, ['keyword', { forward: 'yes' }])
    ).toThrow()
    expect(() =>
      validateIpcArguments(IPC_CHANNELS.EMBEDDED_BROWSER_SESSION_INFO, [])
    ).not.toThrow()
    expect(() =>
      validateIpcArguments(IPC_CHANNELS.EMBEDDED_BROWSER_SESSION_INFO, ['extra'])
    ).toThrow()
    expect(() =>
      validateIpcArguments(IPC_CHANNELS.EMBEDDED_BROWSER_SESSION_ACTION, ['clear_site_cookies'])
    ).not.toThrow()
    expect(() =>
      validateIpcArguments(IPC_CHANNELS.EMBEDDED_BROWSER_SESSION_ACTION, ['rm_rf'])
    ).toThrow()
    expect(() =>
      validateIpcArguments(IPC_CHANNELS.EMBEDDED_BROWSER_RECORDING, [true])
    ).not.toThrow()
    expect(() =>
      validateIpcArguments(IPC_CHANNELS.EMBEDDED_BROWSER_RECORDING_EDIT, ['undo'])
    ).not.toThrow()
    expect(() =>
      validateIpcArguments(IPC_CHANNELS.EMBEDDED_BROWSER_RECORDING_EDIT, ['drop'])
    ).toThrow()
    expect(() =>
      validateIpcArguments(IPC_CHANNELS.SAVE_PICKED_BALANCE, ['tab', 1, '#credits'])
    ).not.toThrow()
    expect(() =>
      validateIpcArguments(IPC_CHANNELS.SAVE_PICKED_BALANCE, ['tab', 1, '#credits', 888])
    ).toThrow()
    expect(() =>
      validateIpcArguments(IPC_CHANNELS.SAVE_PICKED_BALANCE, ['tab', 0, '#credits'])
    ).toThrow()
    expect(() => validateIpcArguments(IPC_CHANNELS.GET_RUN_DETAIL, ['run-123'])).not.toThrow()
    expect(() => validateIpcArguments(IPC_CHANNELS.GET_RUN_DETAIL, [])).toThrow()
    expect(() => validateIpcArguments(IPC_CHANNELS.GET_RUN_DETAIL, ['run-123', 'extra'])).toThrow()
    expect(() =>
      validateIpcArguments(IPC_CHANNELS.UPSERT_PROMPT, [{ title: 'AI 助手', content: '请总结要点' }])
    ).not.toThrow()
    expect(() =>
      validateIpcArguments(IPC_CHANNELS.UPSERT_PROMPT, [{ title: '', content: '内容' }])
    ).toThrow()
    expect(() => validateIpcArguments(IPC_CHANNELS.DELETE_PROMPT, ['prompt-1'])).not.toThrow()
    expect(() => validateIpcArguments(IPC_CHANNELS.DELETE_PROMPT, [])).toThrow()
    expect(() => validateIpcArguments(IPC_CHANNELS.EMBEDDED_BROWSER_AUTO_LOGIN, [])).not.toThrow()
    expect(() =>
      validateIpcArguments(IPC_CHANNELS.EMBEDDED_BROWSER_AUTO_LOGIN, [true])
    ).not.toThrow()
    expect(() =>
      validateIpcArguments(IPC_CHANNELS.EMBEDDED_BROWSER_AUTO_LOGIN, ['yes'])
    ).toThrow()
  })
})

it('only accepts a workflow tab plus an origin or capture operation', () => {
  const confirm = IPC_CHANNELS.CONFIRM_WORKFLOW_REDIRECT
  expect(() => validateIpcArguments(confirm, ['tab', 'https://demo.test'])).not.toThrow()
  for (const bad of [
    'https://demo.test/login',
    'https://user@demo.test',
    'file:///tmp',
    'javascript:1'
  ]) {
    expect(() => validateIpcArguments(confirm, ['tab', bad])).toThrow()
  }
  expect(() =>
    validateIpcArguments(IPC_CHANNELS.START_WORKFLOW_CAPTURE, ['tab', 'bogus'])
  ).toThrow()
})
