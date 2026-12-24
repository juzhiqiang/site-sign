import type { BrowserWindow } from 'electron'

/** Covers dispatch and body consumption, including transports that fail to settle on abort. */
export async function withRequestDeadline<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  signal?: AbortSignal,
  timeoutMs = 30_000
): Promise<T> {
  if (signal?.aborted) throw new Error('CANCELLED')
  const deadline = new AbortController()
  const requestSignal = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal
  // A custom reason and a disposable timer keep timeout/cancellation distinct and release it on success.
  const timer = setTimeout(
    () => deadline.abort(new Error('REQUEST_TIMEOUT')),
    Number.isFinite(timeoutMs) && timeoutMs >= 0 ? timeoutMs : 30_000
  )
  let removeListener = (): void => {}
  const aborted = new Promise<never>((_resolve, reject) => {
    const abort = (): void => {
      reject(new Error(signal?.aborted ? 'CANCELLED' : 'REQUEST_TIMEOUT'))
    }
    requestSignal.addEventListener('abort', abort, { once: true })
    removeListener = () => requestSignal.removeEventListener('abort', abort)
  })
  try {
    return await Promise.race([aborted, operation(requestSignal)])
  } finally {
    clearTimeout(timer)
    removeListener()
  }
}

let pageFetchSequence = 0

export async function executePageContextFetch(
  win: BrowserWindow,
  params: {
    url: string
    method: 'GET' | 'POST'
    headers?: Record<string, string>
    body?: string
    readOnly?: boolean
    extractNewApiUserHeader?: boolean
    signal?: AbortSignal
    timeoutMs?: number
  }
): Promise<{ ok: boolean; status: number; bodyText: string; error?: string }> {
  if (params.signal?.aborted) throw new Error('CANCELLED')
  const { signal, timeoutMs, ...config } = params
  const payload = JSON.stringify(config)
  const key = JSON.stringify(`sitesign-${Date.now()}-${++pageFetchSequence}`)
  try {
    return await withRequestDeadline(
      async (requestSignal) => {
        const cancelInPage = (): void => {
          if (win.isDestroyed()) return
          void win.webContents
            .executeJavaScript(
              `(() => {
          const requests = globalThis.__siteSignFetchRequests ||= new Map();
          const entry = requests.get(${key}) || {};
          entry.cancelled = true;
          requests.set(${key}, entry);
          entry.controller?.abort();
        })()`,
              true
            )
            .catch(() => {})
        }
        requestSignal.addEventListener('abort', cancelInPage, { once: true })
        try {
          return await win.webContents.executeJavaScript(
            `(async () => {
      const requests = globalThis.__siteSignFetchRequests ||= new Map();
      const entry = requests.get(${key}) || {};
      const controller = new AbortController();
      entry.controller = controller;
      requests.set(${key}, entry);
      if (entry.cancelled) controller.abort();
      const cfg = ${payload};
      const headers = Object.assign({ Accept: 'application/json, text/plain, */*' }, cfg.headers || {});
      if (cfg.body && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
        headers['Content-Type'] = 'application/json';
      }
      if (cfg.extractNewApiUserHeader) {
        try {
          const rawUser = localStorage.getItem('user');
          if (rawUser) {
            const parsed = JSON.parse(rawUser);
            const uid = parsed?.id ?? parsed?.user_id;
            if (uid !== undefined && uid !== null) {
              headers['New-Api-User'] = String(uid);
            }
          }
        } catch {}
      }
      try {
        if (controller.signal.aborted) throw new Error('CANCELLED');
        if(cfg.readOnly && new URL(cfg.url, location.href).origin!==location.origin)throw new Error('跨域余额查询')
        const res = await fetch(cfg.url, {
          ...(cfg.readOnly?{redirect:'error',cache:'no-store'}:{}),
          method: cfg.method,
          credentials: 'include',
          headers,
          signal: controller.signal,
          body: cfg.method === 'POST' && cfg.body ? cfg.body : undefined
        });
        const text = await res.text();
        return { ok: res.ok, status: res.status, bodyText: text };
      } catch (e) {
        return { ok: false, status: 0, bodyText: '', error: String(e) };
      } finally {
        requests.delete(${key});
      }
    })()`,
            true
          )
        } finally {
          requestSignal.removeEventListener('abort', cancelInPage)
        }
      },
      signal,
      timeoutMs
    )
  } catch (error) {
    if (signal?.aborted) throw new Error('CANCELLED', { cause: error })
    return {
      ok: false,
      status: 0,
      bodyText: '',
      error: error instanceof Error ? error.message : String(error)
    }
  }
}
