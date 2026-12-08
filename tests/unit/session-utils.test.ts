import { describe, expect, it } from 'vitest'
import {
  buildCleanUserAgent,
  getPartitionForProvider,
  getPartitionForSite,
  GITHUB_BROWSER_PARTITION,
  LINUXDO_BROWSER_PARTITION,
  SHARED_BROWSER_PARTITION
} from '../../src/shared/session-utils'

describe('Session partition isolation & UA normalization', () => {
  it('strictly isolates Linux.do and GitHub into separate persistent partitions', () => {
    expect(getPartitionForProvider('linuxdo')).toBe(LINUXDO_BROWSER_PARTITION)
    expect(getPartitionForProvider('github')).toBe(GITHUB_BROWSER_PARTITION)
    expect(LINUXDO_BROWSER_PARTITION).not.toBe(GITHUB_BROWSER_PARTITION)

    // Same domain configured once as Linux.do and once as GitHub must never share cookies
    expect(getPartitionForSite({ id: 's1', authType: 'linuxdo' })).toBe(LINUXDO_BROWSER_PARTITION)
    expect(getPartitionForSite({ id: 's2', authType: 'github' })).toBe(GITHUB_BROWSER_PARTITION)
    expect(getPartitionForSite({ id: 's3', authType: 'password', sessionScope: 'shared' })).toBe(
      SHARED_BROWSER_PARTITION
    )
    expect(getPartitionForSite({ id: 's4', authType: 'password', sessionScope: 'isolated' })).toBe(
      'persist:sitesign-site-s4'
    )
  })

  it('respects explicit per-account partition overrides for multi-account sites', () => {
    expect(
      getPartitionForSite(
        { id: 's1', authType: 'linuxdo' },
        { id: 'acct-1', authType: 'github', partition: 'persist:ag-github' }
      )
    ).toBe('persist:ag-github')

    expect(
      getPartitionForSite(
        { id: 's1', authType: 'linuxdo' },
        { id: 'acct-2', authType: 'github' }
      )
    ).toBe(GITHUB_BROWSER_PARTITION)
  })

  it('strips Electron/app tokens and reduces Chrome UA version', () => {
    const raw =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.8078.129 Electron/45.6.1 site-sign/1.0.0 Safari/537.36'
    expect(buildCleanUserAgent(raw)).toBe(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36'
    )
  })
})
