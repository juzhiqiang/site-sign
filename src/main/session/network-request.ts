export async function requestWithTimeout<T>(
  request: (signal: AbortSignal) => Promise<T>,
  external?: AbortSignal,
  timeoutMs = 15_000
): Promise<T> {
  external?.throwIfAborted()
  const controller = new AbortController()
  const forward = (): void => controller.abort(external?.reason)
  external?.addEventListener('abort', forward, { once: true })
  const timer = setTimeout(() => controller.abort(new Error('请求超时，请稍后重试')), timeoutMs)
  try {
    return await new Promise<T>((resolve, reject) => {
      const aborted = (): void => reject(controller.signal.reason ?? new Error('请求已取消'))
      controller.signal.addEventListener('abort', aborted, { once: true })
      void Promise.resolve()
        .then(() => {
          controller.signal.throwIfAborted()
          return request(controller.signal)
        })
        .then((value) => {
          controller.signal.throwIfAborted()
          resolve(value)
        })
        .catch(reject)
        .finally(() => controller.signal.removeEventListener('abort', aborted))
    })
  } finally {
    clearTimeout(timer)
    external?.removeEventListener('abort', forward)
  }
}
