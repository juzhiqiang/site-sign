import os from 'os'
import { vi } from 'vitest'

// Prevent Node unit tests from ever loading node_modules/electron/index.js,
// which in Electron 45+ triggers on-demand binary downloads that race across parallel Vitest workers in CI.
vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getVersion: () => '0.0.0',
    getAppPath: () => process.cwd(),
    getPath: () => os.tmpdir()
  },
  BrowserWindow: vi.fn(),
  clipboard: {
    writeText: vi.fn(),
    readText: vi.fn(() => '')
  },
  dialog: {
    showMessageBox: vi.fn(async () => ({ response: 1, checkboxChecked: false }))
  },
  ipcMain: {
    handle: vi.fn(),
    on: vi.fn()
  },
  nativeImage: {
    createFromPath: vi.fn(() => ({ isEmpty: () => true })),
    createEmpty: vi.fn(() => ({ isEmpty: () => true }))
  },
  shell: {
    openExternal: vi.fn(async () => {}),
    openPath: vi.fn(async () => ''),
    showItemInFolder: vi.fn()
  }
}))
