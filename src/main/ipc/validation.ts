import { flows, validateWorkflowPreview } from '../../shared/workflows'
import { validateResourceEdit } from '../../shared/resources'
import { IPC_CHANNELS } from '../../shared/ipc'
import { isHttpOrHttpsUrl } from '../../shared/site-utils'
import {
  isRecord,
  validatePromptInput,
  validateSettingsPatch,
  validateSiteInput
} from '../../shared/validation-utils'
export function isTrustedSender(
  senderId: number,
  mainId: number | undefined,
  topFrame: boolean
): boolean {
  return mainId !== undefined && senderId === mainId && topFrame
}
export function validateIpcArguments(channel: string, args: unknown[]): void {
  const [first, second] = args
  const id = (v: unknown): boolean => typeof v === 'string' && v.length > 0 && v.length <= 256
  const bool = (v: unknown): boolean => typeof v === 'boolean'
  const fail = (): never => {
    throw new Error('IPC 参数无效')
  }
  const ids = (v: unknown): boolean => Array.isArray(v) && v.length <= 2000 && v.every(id)
  switch (channel) {
    case IPC_CHANNELS.CONFIRM_WORKFLOW_REDIRECT:
      if (
        args.length !== 2 ||
        !id(first) ||
        typeof second !== 'string' ||
        !isHttpOrHttpsUrl(second) ||
        new URL(second).origin !== second
      )
        fail()
      break
    case IPC_CHANNELS.PREVIEW_WORKFLOW_TARGET:
      if (args.length !== 2 || !id(first)) fail()
      validateWorkflowPreview(second)
      break
    case IPC_CHANNELS.START_WORKFLOW_CAPTURE:
      if (args.length !== 2 || !id(first) || (second !== 'picker' && second !== 'recording')) fail()
      break
    case IPC_CHANNELS.SAVE_WORKFLOWS:
    case IPC_CHANNELS.RUN_WORKFLOW: {
      if (
        !id(first) ||
        (!isRecord(second) && !(channel === IPC_CHANNELS.RUN_WORKFLOW && second === null))
      )
        fail()
      if (channel === IPC_CHANNELS.SAVE_WORKFLOWS) {
        if (args.length !== 2) fail()
        break
      }
      const run = args[2]
      if (
        args.length !== 3 ||
        !isRecord(run) ||
        !flows.some((flow) => flow === run.flow) ||
        (run.startId !== undefined && !id(run.startId)) ||
        (run.single !== undefined && !bool(run.single)) ||
        (second === null && (run.flow === 'checkin' || run.single || run.startId !== undefined)) ||
        (run.single && !run.startId)
      )
        fail()
      break
    }
    case IPC_CHANNELS.SAVE_PICKED_BALANCE:
      if (
        args.length !== 3 ||
        !id(first) ||
        !Number.isSafeInteger(second) ||
        Number(second) < 1 ||
        typeof args[2] !== 'string' ||
        !args[2].trim() ||
        args[2].length > 8192
      )
        fail()
      break
    case IPC_CHANNELS.EDIT_RESOURCE:
    case IPC_CHANNELS.REFRESH_RESOURCE:
      if (
        !id(first) ||
        (second !== undefined && !id(second)) ||
        args.length !== (channel === IPC_CHANNELS.EDIT_RESOURCE ? 3 : 2)
      )
        fail()
      if (channel === IPC_CHANNELS.EDIT_RESOURCE) validateResourceEdit(args[2])
      break
    case IPC_CHANNELS.DEBUG_CLICK:
      if (
        !id(first) ||
        (second !== 'steps' && second !== 'preLoginSteps') ||
        !Number.isInteger(args[2]) ||
        Number(args[2]) < 0 ||
        !bool(args[3])
      )
        fail()
      break
    case IPC_CHANNELS.UPSERT_SITE:
    case IPC_CHANNELS.DRY_RUN_SITE:
      validateSiteInput(first)
      break
    case IPC_CHANNELS.UPSERT_PROMPT:
      validatePromptInput(first)
      break
    case IPC_CHANNELS.DELETE_PROMPT:
      if (args.length !== 1 || !id(first)) fail()
      break
    case IPC_CHANNELS.UPDATE_SETTINGS:
      validateSettingsPatch(first)
      break
    case IPC_CHANNELS.RUN_SELECTED:
      if (!ids(first) || (second !== undefined && !bool(second))) fail()
      break
    case IPC_CHANNELS.TOGGLE_SELECTED:
    case IPC_CHANNELS.TOGGLE_SITES_AUTO_CHECKIN:
      if (!ids(first) || !bool(second)) fail()
      break
    case IPC_CHANNELS.RUN_ACCOUNT:
      if (!id(first) || !id(second)) fail()
      break
    case IPC_CHANNELS.GET_RUN_DETAIL:
      if (args.length !== 1 || !id(first)) fail()
      break
    case IPC_CHANNELS.CHECK_IDENTITY:
    case IPC_CHANNELS.OPEN_IDENTITY_LOGIN:
      if (first !== 'linuxdo' && first !== 'github') fail()
      break
    case IPC_CHANNELS.RESUME_SKIPPED:
    case IPC_CHANNELS.CLEAR_SKIPPED_SITES:
      if (first !== undefined && first !== 'linuxdo' && first !== 'github') fail()
      break
    case IPC_CHANNELS.CLEAR_BROWSER_CACHE:
      if (first !== 'all' && first !== 'cookies') fail()
      break
    case IPC_CHANNELS.EMBEDDED_BROWSER_ACTION:
      if (
        ![
          'back',
          'forward',
          'reload',
          'stop',
          'zoom_in',
          'zoom_out',
          'zoom_reset',
          'devtools',
          'open_external'
        ].includes(String(first))
      )
        fail()
      break
    case IPC_CHANNELS.EMBEDDED_BROWSER_NAVIGATE:
      if (typeof first !== 'string' || !isHttpOrHttpsUrl(first)) fail()
      break
    case IPC_CHANNELS.EMBEDDED_BROWSER_HIGHLIGHT:
      if (typeof first !== 'string' || first.length > 1024) fail()
      break
    case IPC_CHANNELS.EMBEDDED_BROWSER_RECORDING_EDIT:
      if (first !== 'undo' && first !== 'clear') fail()
      break
    case IPC_CHANNELS.EMBEDDED_BROWSER_AUTO_LOGIN:
      if (args.length > 1 || (first !== undefined && !bool(first))) fail()
      break
    case IPC_CHANNELS.EMBEDDED_BROWSER_SESSION_ACTION:
      if (
        ![
          'clear_site_cookies',
          'sync_cf_clearance',
          'show_download_in_folder',
          'dismiss_download'
        ].includes(String(first))
      )
        fail()
      break
    case IPC_CHANNELS.EMBEDDED_BROWSER_FIND:
      if (typeof first !== 'string' || first.length > 256) fail()
      if (second !== undefined) {
        if (!second || typeof second !== 'object') fail()
        const opts = second as Record<string, unknown>
        if (opts.forward !== undefined && !bool(opts.forward)) fail()
        if (opts.findNext !== undefined && !bool(opts.findNext)) fail()
      }
      break
    case IPC_CHANNELS.EMBEDDED_BROWSER_BOUNDS: {
      if (!first || typeof first !== 'object') fail()
      const bounds = first as Record<string, unknown>
      for (const key of ['x', 'y', 'width', 'height'])
        if (
          typeof bounds[key] !== 'number' ||
          !Number.isFinite(bounds[key]) ||
          Math.abs(bounds[key] as number) > 100_000
        )
          fail()
      if ((bounds.width as number) < 0 || (bounds.height as number) < 0) fail()
      break
    }
    case IPC_CHANNELS.EMBEDDED_BROWSER_VISIBLE:
    case IPC_CHANNELS.EMBEDDED_BROWSER_PICKER:
    case IPC_CHANNELS.EMBEDDED_BROWSER_RECORDING:
      if (!bool(first)) fail()
      break
    case IPC_CHANNELS.EXPORT_SITES:
    case IPC_CHANNELS.EXPORT_BACKUP:
    case IPC_CHANNELS.GET_SNAPSHOT:
    case IPC_CHANNELS.CANCEL_RUN:
    case IPC_CHANNELS.RUN_ALL:
    case IPC_CHANNELS.CHECK_ALL_IDENTITIES:
    case IPC_CHANNELS.CLEAR_MANUAL_QUEUE:
    case IPC_CHANNELS.FOCUS_RUNNER_WINDOW:
    case IPC_CHANNELS.EMBEDDED_BROWSER_CLOSE:
    case IPC_CHANNELS.EMBEDDED_BROWSER_SESSION_INFO:
    case IPC_CHANNELS.CLEAR_LOGS:
    case IPC_CHANNELS.RESTORE_CHECKPOINT:
    case IPC_CHANNELS.CHECK_FOR_UPDATES:
    case IPC_CHANNELS.DOWNLOAD_UPDATE:
    case IPC_CHANNELS.CANCEL_UPDATE_DOWNLOAD:
    case IPC_CHANNELS.INSTALL_UPDATE:
    case IPC_CHANNELS.OPEN_RELEASE_PAGE:
    case IPC_CHANNELS.DISMISS_UPDATE_NOTICE:
      if (args.length) fail()
      break
    case IPC_CHANNELS.IMPORT_SITES:
    case IPC_CHANNELS.PREVIEW_BACKUP:
    case IPC_CHANNELS.IMPORT_BACKUP:
      if (
        typeof first !== 'string' ||
        first.length > 10_000_000 ||
        (channel === IPC_CHANNELS.IMPORT_BACKUP && !['update', 'skip'].includes(String(second)))
      )
        fail()
      break
    default:
      if (!id(first)) fail()
      if (
        (channel === IPC_CHANNELS.TOGGLE_SITE ||
          channel === IPC_CHANNELS.TOGGLE_SITE_AUTO_CHECKIN) &&
        !bool(second)
      )
        fail()
      if (
        (channel === IPC_CHANNELS.OPEN_MANUAL_QUEUE_ITEM ||
          channel === IPC_CHANNELS.OPEN_SITE_BROWSER) &&
        second !== undefined &&
        !id(second)
      )
        fail()
      if (channel === IPC_CHANNELS.MARK_MANUAL_SIGNED && args[2] !== undefined && !id(args[2]))
        fail()
      if (channel === IPC_CHANNELS.MARK_MANUAL_SIGNED && second !== undefined && !bool(second))
        fail()
  }
}
