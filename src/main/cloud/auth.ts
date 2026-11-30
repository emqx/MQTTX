import { logCloudFailure } from './diagnostics'
import { CloudError, cloudIssue } from '../../utils/cloudErrors'
import http from 'http'
import version from '../../version'
import { randomBytes, createHash, timingSafeEqual } from 'crypto'
import { AddressInfo } from 'net'
import { cloudCallbackHtml } from './callbackPage'
import type { CallbackDiagnostics } from './callbackPage'
import { CloudToken, CredentialVault } from './storage'

import type { CloudSession, CloudSessionStatus, CloudIssue } from '../../types/cloud'
interface AuthOptions {
  authURL: string
  vault: CredentialVault
  getDeviceId: () => Promise<string>
  openExternal: (url: string) => Promise<void>
  now?: () => number
  timeout?: number
}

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
  private expiryTimer: ReturnType<typeof setTimeout> | undefined
  private token: CloudToken | null
  private pending: { cancel: () => void; authorizationURL: string } | null
  generation: number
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
    if (!this.loaded) {
      try {
        this.token = this.vault.load()
        this.loaded = true
        if (this.token) {
          this.status = 'signed-in'
          this.scheduleExpiry()
          this.notify()
        }
        this.message = null
      } catch (e) {
        this.message = cloudIssue(e)
      }
    }
    if (this.token && this.token.expiresAt <= this.now()) this.invalidate(cloudIssue(new CloudError('AUTH_EXPIRED')))
    return {
      status: this.status,
      message: this.message,
      expiresAt: this.token ? this.token.expiresAt : null,
      email: this.token ? tokenEmail(this.token.value) : null,
    }
  }
  private scheduleExpiry(): void {
    clearTimeout(this.expiryTimer)
    if (!this.token) return
    // Node timers are limited to 2^31 - 1 milliseconds; schedule longer lifetimes in steps.
    this.expiryTimer = setTimeout(() => {
      if (this.token && this.token.expiresAt <= this.now()) {
        try {
          this.invalidate(cloudIssue(new CloudError('AUTH_EXPIRED')))
        } catch (error) {
          logCloudFailure('session expiry', error)
        }
      } else this.scheduleExpiry()
    }, Math.min(Math.max(0, this.token.expiresAt - this.now()), 2147483647))
    this.expiryTimer.unref()
  }
  invalidate(message: CloudIssue | null = null): void {
    clearTimeout(this.expiryTimer)
    this.generation++
    this.token = null
    this.loaded = true
    this.status = message ? 'expired' : 'signed-out'
    this.message = message
    if (this.pending) this.pending.cancel()
    try {
      this.vault.clear()
    } finally {
      // Notify listeners even if deleting the persisted session fails.
      this.notify()
    }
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
        const response = await fetch(`${this.authURL}/api/v2/oauth/token`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'User-Agent': `MQTTX/${version} (${process.platform}; ${process.arch})`,
          },
          redirect: 'error',
          body: new URLSearchParams({
            grant_type: 'authorization_code',
            client_id: 'mqttx',
            code,
            redirect_uri: redirectURI,
            code_verifier: verifier,
          }),
          signal: AbortSignal.any([abort.signal, AbortSignal.timeout(10000)]),
        })
        diagnostics.httpStatus = response.status
        jsonResponse = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() === 'application/json'
        diagnostics.phase = 'token response parsing'
        const data = await response.json()
        diagnostics.phase = 'token response validation'
        if (!response.ok) {
          if (jsonResponse) diagnostics.authError = readAuthError(data)
          throw new CloudError('AUTH_RESULT_INVALID')
        }
        if (
          typeof data.access_token !== 'string' ||
          !data.access_token ||
          data.access_token.length > 16384 ||
          /[\r\n]/.test(data.access_token) ||
          data.token_type !== 'Bearer' ||
          !Number.isFinite(data.expires_in) ||
          data.expires_in <= 0 ||
          data.expires_in > 31536000 ||
          data.scope !== 'deployments:read'
        )
          throw new CloudError('AUTH_RESULT_INVALID')
        if (settled || run !== this.generation) throw new CloudError('AUTH_CANCELLED')
        const token = { value: data.access_token, expiresAt: this.now() + data.expires_in * 1000 }
        // Persist successfully before exposing the new session in memory.
        diagnostics.phase = 'session storage'
        this.vault.save(token)
        diagnostics.phase = 'session activation'
        this.token = token
        this.status = 'signed-in'
        this.scheduleExpiry()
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
  credential(): CloudToken & { generation: number } {
    if (this.state().status !== 'signed-in' || !this.token) throw new CloudError('LOGIN_REQUIRED')
    return { ...this.token, generation: this.generation }
  }
  validate(generation: number): boolean {
    return this.state().status === 'signed-in' && generation === this.generation
  }
  reject(generation: number): CloudSession {
    if (this.validate(generation)) this.invalidate(cloudIssue(new CloudError('AUTH_REJECTED')))
    return this.state()
  }
  dispose(): void {
    clearTimeout(this.expiryTimer)
    this.generation++
    if (this.pending) this.pending.cancel()
    this.stateListeners.clear()
    this.token = null
  }
}
