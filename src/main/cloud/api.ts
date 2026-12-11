import { CloudError } from '../../utils/cloudErrors'
import type { CloudAccess, CloudAuth } from './auth'

export async function cloudGet(
  origin: string,
  path: string,
  auth: Pick<CloudAuth, 'credentialForRequest' | 'rejectCredential' | 'validate'>,
  lifetime: AbortSignal,
): Promise<unknown> {
  if (lifetime.aborted) throw new CloudError('SESSION_CHANGED')
  // The extension gives the whole bridge call 15 seconds, including refresh and retry.
  const deadline = AbortSignal.timeout(14000)
  const controller = new AbortController()
  const signal = AbortSignal.any([lifetime, deadline, controller.signal])
  const checkSession = (generation: number): void => {
    if (lifetime.aborted || !auth.validate(generation)) throw new CloudError('SESSION_CHANGED')
    signal.throwIfAborted()
  }
  const get = ({ value, generation }: CloudAccess): Promise<Response> => {
    checkSession(generation)
    return fetch(origin + path, {
      headers: { Authorization: `Bearer ${value}` },
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
    })
  }
  // A page can stop waiting without cancelling a refresh shared by other requests.
  const interrupted = new Promise<never>((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  })
  let access: CloudAccess | undefined
  try {
    access = await Promise.race([auth.credentialForRequest(), interrupted])
    let response = await get(access)
    checkSession(access.generation)
    if (response.status === 401) {
      await response.body?.cancel()
      checkSession(access.generation)
      access = await Promise.race([auth.credentialForRequest(access), interrupted])
      response = await get(access)
      checkSession(access.generation)
    }
    if (response.status === 401) auth.rejectCredential(access)
    if (response.status === 403) throw new CloudError('SCOPE_DENIED')
    if (response.status === 429) {
      const retry = response.headers.get('retry-after') || ''
      throw /^\d{1,6}$/.test(retry)
        ? new CloudError('RATE_LIMITED_RETRY', { seconds: Number(retry) })
        : new CloudError('RATE_LIMITED')
    }
    if (!response.ok) throw new CloudError('CLOUD_UNAVAILABLE')
    if (!response.body) throw new CloudError('RESPONSE_INVALID')
    const reader = response.body.getReader()
    const chunks: Buffer[] = []
    let size = 0
    while (true) {
      const part = await reader.read()
      if (part.done) break
      size += part.value.length
      if (size > 2 * 1024 * 1024) throw new CloudError('RESPONSE_TOO_LARGE')
      chunks.push(Buffer.from(part.value))
    }
    checkSession(access.generation)
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8'))
    } catch {
      throw new CloudError('RESPONSE_INVALID')
    }
  } catch (error) {
    if (error instanceof CloudError) throw error
    if (lifetime.aborted || (access && !auth.validate(access.generation))) throw new CloudError('SESSION_CHANGED')
    if (deadline.aborted) throw new CloudError('REQUEST_TIMEOUT')
    throw new CloudError('CLOUD_UNREACHABLE')
  } finally {
    controller.abort()
  }
}
