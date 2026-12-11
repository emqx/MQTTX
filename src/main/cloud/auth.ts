import { logCloudFailure } from './diagnostics'
import { CloudError, cloudIssue } from '../../utils/cloudErrors'
import http from 'http'
import version from '../../version'
import { randomBytes, createHash, timingSafeEqual } from 'crypto'
import { AddressInfo } from 'net'
import { cloudCallbackHtml } from './callbackPage'
import type { CallbackDiagnostics } from './callbackPage'
import type { CloudToken, CredentialVault } from './storage'

import type { CloudSession, CloudSessionStatus, CloudIssue } from '../../types/cloud'
interface AuthOptions {
  authURL: string
  vault: CredentialVault
  getDeviceId: () => Promise<string>
  openExternal: (url: string) => Promise<void>
  now?: () => number
  timeout?: number
}

export interface CloudAccess {
  value: string
  generation: number
}

const tokenRequestTimeout = 10000
const refreshBeforeExpiry = 30000

const authErrorDescriptions = [
  ['invalid_request', 'Expected form-encoded request', 'expectedFormEncodedRequest'],
  ['invalid_request', 'Unsupported User-Agent', 'unsupportedUserAgent'],
  ['invalid_request', 'Invalid token request', 'invalidTokenRequest'],
  ['unsupported_grant_type', 'Unsupported grant type', 'unsupportedGrantType'],
  ['invalid_client', 'Invalid client', 'invalidClient'],
  ['invalid_grant', 'Invalid authorization code', 'invalidAuthorizationCode'],
  ['temporarily_unavailable', 'Too many requests. Try again later', 'tooManyRequests'],
  ['server_error', 'Internal server error', 'internalServerError'],
] as const

function readAuthError(data: unknown): CallbackDiagnostics['authError'] {
  if (!data || typeof data !== 'object' || !('error' in data) || !('error_description' in data)) return
  const { error, error_description: description } = data
  // Auth defines fixed descriptions. A changed response must not reflect arbitrary text to the browser.
  const match = authErrorDescriptions.find(([code, expected]) => code === error && expected === description)
  if (!match) return
  const [code, , messageKey] = match
  return { code, messageKey }
}

function readToken(data: unknown, now: number): CloudToken | null {
  if (!data || typeof data !== 'object') return null
  const { access_token, refresh_token, token_type, expires_in, scope } = data as Record<string, unknown>
  if (
    typeof access_token !== 'string' ||
    !access_token ||
    access_token.length > 16384 ||
    /[\r\n]/.test(access_token) ||
    typeof refresh_token !== 'string' ||
    !refresh_token ||
    token_type !== 'Bearer' ||
    typeof expires_in !== 'number' ||
    !Number.isFinite(expires_in) ||
    expires_in <= 0 ||
    expires_in > 31536000 ||
    scope !== 'deployments:read'
  )
    return null
  return { value: access_token, refreshToken: refresh_token, expiresAt: now + expires_in * 1000 }
}

export function origin(value: string): string {
  let u: URL
  try {
    u = new URL(value)
  } catch {
    throw new CloudError('INVALID_SERVICE_URL')
  }
  if (
    u.username ||
    u.password ||
    u.search ||
    u.hash ||
    u.pathname !== '/' ||
    !(u.protocol === 'https:' || (u.protocol === 'http:' && u.hostname === '127.0.0.1'))
  )
    throw new CloudError('INVALID_SERVICE_URL')
  return u.origin
}

// Read only the display claim; Cloud remains responsible for token validation.
function tokenEmail(token: string): string | null {
  try {
    const parts = token.split('.')
    if (parts.length !== 3) return null
    const claims: unknown = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
    if (!claims || typeof claims !== 'object' || !('email' in claims)) return null
    return typeof claims.email === 'string' && claims.email.trim() && claims.email.length <= 254 ? claims.email : null
  } catch {
    // Missing or malformed display metadata must not prevent sign-in.
    return null
  }
}

export class CloudAuth {
  private readonly authURL: string
  private readonly vault: CredentialVault
  private readonly getDeviceId: () => Promise<string>
  private readonly openExternal: (url: string) => Promise<void>
  private readonly now: () => number
  private readonly timeout: number
  private token: CloudToken | null
  private pending: { cancel: () => void; authorizationURL: string } | null
  private refreshing: { controller: AbortController; result: Promise<CloudAccess> } | undefined
  private generation: number
  private loaded: boolean
  private status: CloudSessionStatus
  private message: CloudIssue | null
  private stateListeners = new Set<() => void>()
  constructor({ authURL, vault, openExternal, getDeviceId, now = Date.now, timeout = 300000 }: AuthOptions) {
    this.authURL = origin(authURL)
    this.vault = vault
    this.getDeviceId = getDeviceId
    this.openExternal = openExternal
    this.now = now
    this.timeout = timeout
    this.token = null
    this.pending = null
    this.generation = 0
    this.loaded = false
    this.status = 'signed-out'
    this.message = null
  }
  state(): CloudSession {
    this.ensureLoaded()
    return {
      status: this.status,
      message: this.message,
      expiresAt: this.token ? this.token.expiresAt : null,
      email: this.token ? tokenEmail(this.token.value) : null,
    }
  }
  private ensureLoaded(): void {
    if (this.loaded) return
    try {
      this.token = this.vault.load()
      this.loaded = true
      this.message = null
      if (this.token) {
        this.status = 'signed-in'
        this.notify()
      }
    } catch (e) {
      this.message = cloudIssue(e)
    }
  }
  invalidate(message: CloudIssue | null = null): void {
    this.generation++
    this.token = null
    this.loaded = true
    this.status = message ? 'expired' : 'signed-out'
    this.message = message
    this.refreshing?.controller.abort()
    this.refreshing = undefined
    if (this.pending) this.pending.cancel()
    try {
      this.vault.clear()
    } finally {
      // Notify listeners even if deleting the persisted session fails.
      this.notify()
    }
  }
  private requestToken(fields: Record<string, string>, signal: AbortSignal): Promise<Response> {
    return fetch(`${this.authURL}/api/v2/oauth/token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': `MQTTX/${version} (${process.platform}; ${process.arch})`,
      },
      credentials: 'omit',
      redirect: 'error',
      body: new URLSearchParams({ ...fields, client_id: 'mqttx' }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(tokenRequestTimeout)]),
    })
  }

  async login(locale = 'en'): Promise<CloudSession> {
    if (this.pending) {
      const { authorizationURL } = this.pending
      if (this.status === 'authorizing' && authorizationURL) {
        try {
          await this.openExternal(authorizationURL)
        } catch {
          throw new CloudError('BROWSER_OPEN_FAILED')
        }
      }
      return this.state()
    }
    this.invalidate()
    this.status = 'authorizing'
    this.message = cloudIssue(new CloudError('AUTH_BROWSER_REQUIRED'))
    this.notify()
    const run = this.generation
    let verifier = randomBytes(32).toString('base64url'),
      expectedState = randomBytes(32).toString('base64url')
    let redirectURI = ''
    let timer: ReturnType<typeof setTimeout> | undefined
    let settled = false
    let settle!: (error?: Error) => void
    let callbackReply: ((status: number, code: string) => void) | undefined
    const abort = new AbortController()
    const outcome = new Promise<void>((resolve, reject) => {
      settle = (error) => {
        if (settled) return
        settled = true
        callbackReply?.(error ? 500 : 200, error ? cloudIssue(error).code : 'AUTH_COMPLETE')
        error ? reject(error) : resolve()
      }
    })
    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      const diagnostics: CallbackDiagnostics = { phase: 'callback validation' }
      const reply = (status: number, code: string) => {
        res.writeHead(status, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer',
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:",
        })
        res.end(cloudCallbackHtml(code, locale, diagnostics))
      }
      if (req.method !== 'GET' || url.pathname !== '/mqttx/callback') return reply(404, 'OPERATION_DENIED')
      const received = url.searchParams.get('state') || ''
      if (
        !expectedState ||
        Buffer.byteLength(received) !== Buffer.byteLength(expectedState) ||
        !timingSafeEqual(Buffer.from(received), Buffer.from(expectedState))
      )
        return reply(400, 'AUTH_CALLBACK_INVALID')
      if (settled || this.status !== 'authorizing' || run !== this.generation)
        return reply(409, 'AUTH_CALLBACK_HANDLED')
      if (url.searchParams.has('error')) {
        reply(200, 'AUTH_CANCELLED')
        return settle(new CloudError('AUTH_CANCELLED'))
      }
      const code = url.searchParams.get('code')
      if (!code) {
        reply(400, 'AUTH_CODE_MISSING')
        return settle(new CloudError('AUTH_CODE_MISSING'))
      }
      this.status = 'exchanging'
      this.notify()
      callbackReply = reply
      server.close()
      diagnostics.phase = 'token request'
      let jsonResponse: boolean | undefined
      try {
        const response = await this.requestToken(
          {
            grant_type: 'authorization_code',
            code,
            redirect_uri: redirectURI,
            code_verifier: verifier,
          },
          abort.signal,
        )
        diagnostics.httpStatus = response.status
        jsonResponse = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() === 'application/json'
        diagnostics.phase = 'token response parsing'
        const data = await response.json()
        diagnostics.phase = 'token response validation'
        if (!response.ok) {
          diagnostics.authError = readAuthError(data)
          throw new CloudError('AUTH_RESULT_INVALID')
        }
        const token = readToken(data, this.now())
        if (!token) throw new CloudError('AUTH_RESULT_INVALID')
        if (settled || run !== this.generation) throw new CloudError('AUTH_CANCELLED')
        // Persist successfully before exposing the new session in memory.
        diagnostics.phase = 'session storage'
        this.vault.save(token)
        diagnostics.phase = 'session activation'
        this.token = token
        this.status = 'signed-in'
        this.message = null
        this.notify()
        settle()
      } catch (e) {
        logCloudFailure(
          `authorization callback: ${diagnostics.phase} (HTTP ${diagnostics.httpStatus ?? 'unavailable'}, JSON ${
            jsonResponse ?? 'unknown'
          })`,
          e,
        )
        settle(e as Error)
      }
    })
    const pending = {
      authorizationURL: '',
      cancel: () => {
        abort.abort()
        settle(new CloudError('AUTH_CANCELLED'))
      },
    }
    this.pending = pending
    try {
      timer = setTimeout(() => settle(new CloudError('AUTH_TIMEOUT')), this.timeout)
      const deviceID = await Promise.race([
        this.getDeviceId(),
        outcome.then(() => {
          throw new CloudError('AUTH_CANCELLED')
        }),
      ])
      if (settled || run !== this.generation) throw new CloudError('AUTH_CANCELLED')
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(0, '127.0.0.1', resolve)
      })
      if (settled || run !== this.generation) throw new CloudError('AUTH_CANCELLED')
      redirectURI = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mqttx/callback`
      const url = new URL(`${this.authURL}/oauth/authorize`)
      url.search = new URLSearchParams({
        response_type: 'code',
        client_id: 'mqttx',
        device_id: deviceID,
        scope: 'deployments:read',
        redirect_uri: redirectURI,
        state: expectedState,
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        code_challenge_method: 'S256',
      }).toString()
      pending.authorizationURL = url.href
      Promise.resolve()
        .then(() => this.openExternal(url.href))
        .catch(() => settle(new CloudError('BROWSER_OPEN_FAILED')))
      await outcome
    } catch (e) {
      // A listen failure can occur before outcome is awaited; consume its eventual rejection.
      outcome.catch(() => {})
      if (run === this.generation) {
        this.status = 'signed-out'
        this.message = cloudIssue(e)
        this.notify()
      }
    } finally {
      clearTimeout(timer)
      abort.abort()
      server.close()
      verifier = ''
      expectedState = ''
      this.pending = null
    }
    return this.state()
  }
  private notify(): void {
    for (const listener of this.stateListeners) listener()
  }
  subscribeState(listener: () => void): () => void {
    this.stateListeners.add(listener)
    return () => {
      this.stateListeners.delete(listener)
    }
  }
  requireSession(): void {
    if (!this.isSignedIn() || !this.token) throw new CloudError('LOGIN_REQUIRED')
  }
  isSignedIn(): boolean {
    this.ensureLoaded()
    return this.status === 'signed-in'
  }
  validate(generation: number): boolean {
    return generation === this.generation && this.status === 'signed-in'
  }
  rejectCredential(access: CloudAccess): never {
    // A late 401 can refer to a token replaced by another request in this session.
    if (!this.validate(access.generation) || this.token?.value !== access.value) throw new CloudError('SESSION_CHANGED')
    this.endSession(new CloudError('CLOUD_UNAUTHORIZED'))
  }
  async credentialForRequest(rejected?: CloudAccess): Promise<CloudAccess> {
    if (rejected && !this.validate(rejected.generation)) throw new CloudError('SESSION_CHANGED')
    this.ensureLoaded()
    const token = this.token
    if (!token) throw new CloudError('LOGIN_REQUIRED')
    if (this.refreshing) return this.refreshing.result
    const { value, expiresAt, refreshToken } = token
    const generation = this.generation
    if (rejected ? value !== rejected.value : expiresAt > this.now() + refreshBeforeExpiry) return { value, generation }

    const controller = new AbortController()
    const result = this.refresh(refreshToken, generation, controller.signal).finally(() => {
      if (this.refreshing?.controller === controller) this.refreshing = undefined
      controller.abort()
    })
    this.refreshing = { controller, result }
    return result
  }

  private async refresh(refreshToken: string, generation: number, signal: AbortSignal): Promise<CloudAccess> {
    let status: number
    let data: unknown
    try {
      const response = await this.requestToken({ grant_type: 'refresh_token', refresh_token: refreshToken }, signal)
      status = response.status
      if (status === 200 || status === 400) data = await response.json()
    } catch (error) {
      if (generation !== this.generation) throw new CloudError('SESSION_CHANGED')
      if (error instanceof SyntaxError) this.endSession(new CloudError('AUTH_REFRESH_FAILED'))
      logCloudFailure('token refresh', error)
      throw new CloudError('CLOUD_UNREACHABLE')
    }
    if (generation !== this.generation) throw new CloudError('SESSION_CHANGED')
    if (status === 403) this.endSession(new CloudError('AUTH_REFRESH_FORBIDDEN'))
    if (status === 429) throw new CloudError('RATE_LIMITED')
    if (status >= 500) throw new CloudError('CLOUD_UNAVAILABLE')
    if (status === 400 && data && typeof data === 'object' && 'error' in data && data.error === 'invalid_grant')
      this.endSession(new CloudError('AUTH_REJECTED'))

    const next = status === 200 ? readToken(data, this.now()) : null
    if (!next) this.endSession(new CloudError('AUTH_REFRESH_FAILED'))
    try {
      this.vault.save(next)
    } catch (error) {
      // Auth has already rotated the pair, so the saved credentials cannot be reused.
      logCloudFailure('refreshed session storage', error)
      this.endSession(new CloudError('STORAGE_WRITE_FAILED'))
    }
    this.token = next
    this.notify()
    return { value: next.value, generation }
  }

  private endSession(error: CloudError): never {
    try {
      this.invalidate(cloudIssue(error))
    } catch (cause) {
      logCloudFailure('clearing unusable session', cause)
    }
    throw error
  }
  dispose(): void {
    this.generation++
    this.refreshing?.controller.abort()
    this.refreshing = undefined
    if (this.pending) this.pending.cancel()
    this.stateListeners.clear()
    this.token = null
  }
}
