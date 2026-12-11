import { assert } from 'chai'
import { cloudGet } from '../../../src/main/cloud/api'
import { CloudAuth } from '../../../src/main/cloud/auth'
import type { CloudToken } from '../../../src/main/cloud/storage'
import version from '../../../src/version'
import { expectRejection } from './assertions'

const authURL = 'https://auth.example.com'
const tokenURL = authURL + '/api/v2/oauth/token'
const accessURL = 'https://api.example.com'
const path = '/public_api/v1/mqttx/deployments?page=2'

function renewedToken(refreshToken = 'rotated-refresh-token', accessToken = 'rotated-access-token'): Response {
  return Response.json({
    access_token: accessToken,
    refresh_token: refreshToken,
    token_type: 'Bearer',
    expires_in: 3600,
    scope: 'deployments:read',
  })
}

describe('Cloud API transport', () => {
  const originalFetch = globalThis.fetch
  const originalTimeout = AbortSignal.timeout
  const now = 100000
  let time: number
  let saved: CloudToken | null
  let auth: CloudAuth
  let failStorage: boolean

  const get = (signal = new AbortController().signal) => cloudGet(accessURL, path, auth, signal)
  beforeEach(() => {
    time = now
    saved = { value: 'test-token', refreshToken: 'original+&=/% refresh', expiresAt: now + 60000 }
    failStorage = false
    auth = new CloudAuth({
      authURL,
      now: () => time,
      vault: {
        load: () => saved,
        save: (token) => {
          if (failStorage) throw new Error('Synthetic storage failure')
          saved = token
        },
        clear: () => {
          saved = null
        },
      },
      getDeviceId: async () => 'unused',
      openExternal: async () => {
        assert.fail('Renewal opened the browser')
      },
    })
  })

  afterEach(() => {
    auth.dispose()
    globalThis.fetch = originalFetch
    AbortSignal.timeout = originalTimeout
  })
  it('authenticates the GET on the host and returns JSON', async () => {
    globalThis.fetch = async (url, options) => {
      assert.strictEqual(url, accessURL + path)
      assert.deepEqual(options?.headers, { Authorization: 'Bearer test-token' })
      assert.strictEqual(options?.redirect, 'error')
      assert.strictEqual(options?.credentials, 'omit')
      return Response.json([{ deploymentID: 'example' }])
    }
    assert.deepEqual(await get(), [{ deploymentID: 'example' }])
  })
  for (const status of [200, 401]) {
    it(`discards a Cloud ${status} that arrives after logout`, async () => {
      globalThis.fetch = async () => {
        auth.invalidate()
        return Response.json([], { status })
      }
      await expectRejection(get(), { code: 'SESSION_CHANGED' })
    })
  }
  it('limits response bytes and passes through rate-limit timing', async () => {
    globalThis.fetch = async () => new Response(new Uint8Array(2 * 1024 * 1024 + 1))
    await expectRejection(get(), { code: 'RESPONSE_TOO_LARGE' })
    globalThis.fetch = async () => new Response(null, { status: 429, headers: { 'retry-after': '12' } })
    await expectRejection(get(), { code: 'RATE_LIMITED_RETRY', params: { seconds: 12 } })
  })

  for (const advance of [31000, 61000]) {
    it(`shares and persists renewal when the restored access token is ${
      advance < 60000 ? 'near expiry' : 'expired'
    }`, async () => {
      time += advance
      let renewals = 0
      globalThis.fetch = async (url, options) => {
        if (url === tokenURL) {
          renewals++
          assert.strictEqual(options?.method, 'POST')
          assert.strictEqual(options?.credentials, 'omit')
          assert.strictEqual(options?.redirect, 'error')
          const headers = new Headers(options?.headers)
          assert.strictEqual(headers.get('content-type'), 'application/x-www-form-urlencoded')
          assert.strictEqual(headers.get('user-agent'), `MQTTX/${version} (${process.platform}; ${process.arch})`)
          assert.deepEqual(Object.fromEntries(new URLSearchParams(String(options?.body))), {
            grant_type: 'refresh_token',
            client_id: 'mqttx',
            refresh_token: 'original+&=/% refresh',
          })
          return renewedToken()
        }
        assert.strictEqual(url, accessURL + path)
        assert.deepEqual(options?.headers, { Authorization: 'Bearer rotated-access-token' })
        assert.deepEqual(saved, {
          value: 'rotated-access-token',
          refreshToken: 'rotated-refresh-token',
          expiresAt: time + 3600000,
        })
        return Response.json([])
      }
      assert.deepEqual(await Promise.all([get(), get()]), [[], []])
      assert.strictEqual(renewals, 1)
      assert.strictEqual(auth.state().status, 'signed-in')
    })
  }

  it('reuses the rotated credential for a late Cloud 401', async () => {
    let releaseOldRequest!: (response: Response) => void
    let oldRequestStarted!: () => void
    const started = new Promise<void>((resolve) => {
      oldRequestStarted = resolve
    })
    let renewals = 0
    let oldRequests = 0
    let retries = 0
    globalThis.fetch = async (url, options) => {
      if (url === tokenURL) {
        renewals++
        return renewedToken()
      }
      if (new Headers(options?.headers).get('authorization') === 'Bearer test-token') {
        if (++oldRequests === 1) {
          oldRequestStarted()
          return new Promise<Response>((resolve) => {
            releaseOldRequest = resolve
          })
        }
      } else {
        assert.deepEqual(options?.headers, { Authorization: 'Bearer rotated-access-token' })
        retries++
        return Response.json([])
      }
      return new Response(null, { status: 401 })
    }

    const late = get()
    await started
    assert.deepEqual(await get(), [])
    releaseOldRequest(new Response(null, { status: 401 }))
    assert.deepEqual(await late, [])
    assert.strictEqual(oldRequests, 2)
    assert.strictEqual(renewals, 1)
    assert.strictEqual(retries, 2)
    assert.strictEqual(auth.state().status, 'signed-in')
  })

  it('ends the session after Cloud still returns 401 on the one retry', async () => {
    const accessTokens: (string | null)[] = []
    let renewals = 0
    globalThis.fetch = async (url, options) => {
      if (url === tokenURL) {
        renewals++
        return renewedToken()
      }
      accessTokens.push(new Headers(options?.headers).get('authorization'))
      return new Response(null, { status: 401 })
    }

    await expectRejection(get(), { code: 'CLOUD_UNAUTHORIZED' })
    assert.deepEqual(accessTokens, ['Bearer test-token', 'Bearer rotated-access-token'])
    assert.strictEqual(renewals, 1)
    assert.isNull(saved)
    assert.strictEqual(auth.state().status, 'expired')
    assert.strictEqual(auth.state().message?.code, 'CLOUD_UNAUTHORIZED')
  })

  it('keeps the current session if a retried GET returns 401 for a superseded token', async () => {
    let releaseRetry!: (response: Response) => void
    let retryStarted!: () => void
    const started = new Promise<void>((resolve) => {
      retryStarted = resolve
    })
    let renewals = 0
    globalThis.fetch = async (url, options) => {
      if (url === tokenURL)
        return ++renewals === 1 ? renewedToken() : renewedToken('current-refresh-token', 'current-access-token')
      const authorization = new Headers(options?.headers).get('authorization')
      if (authorization === 'Bearer test-token') return new Response(null, { status: 401 })
      if (authorization === 'Bearer rotated-access-token') {
        retryStarted()
        return new Promise<Response>((resolve) => {
          releaseRetry = resolve
        })
      }
      assert.strictEqual(authorization, 'Bearer current-access-token')
      return Response.json([])
    }

    const late = get()
    await started
    time += 3600000
    assert.deepEqual(await get(), [])
    releaseRetry(new Response(null, { status: 401 }))
    await expectRejection(late, { code: 'SESSION_CHANGED' })
    assert.strictEqual(saved?.value, 'current-access-token')
    assert.strictEqual(auth.state().status, 'signed-in')
  })

  it('aborts each waiting GET at its deadline or page close while the shared refresh continues', async () => {
    time += 61000
    const deadline = new AbortController()
    const page = new AbortController()
    let firstDeadline = true
    AbortSignal.timeout = (milliseconds) => {
      if (milliseconds === 14000 && firstDeadline) {
        firstDeadline = false
        return deadline.signal
      }
      return originalTimeout(milliseconds)
    }
    let release!: (response: Response) => void
    let refreshSignal: AbortSignal | undefined
    globalThis.fetch = async (url, options) => {
      if (url === tokenURL) {
        assert.isUndefined(refreshSignal)
        refreshSignal = options?.signal || undefined
        return new Promise<Response>((resolve) => {
          release = resolve
        })
      }
      assert.deepEqual(options?.headers, { Authorization: 'Bearer rotated-access-token' })
      return Response.json([])
    }
    const timedOut = get()
    const closed = get(page.signal)
    const active = get()
    deadline.abort()
    page.abort()
    await expectRejection(timedOut, { code: 'REQUEST_TIMEOUT' })
    await expectRejection(closed, { code: 'SESSION_CHANGED' })
    assert.isFalse(refreshSignal?.aborted)
    release(renewedToken())
    assert.deepEqual(await active, [])
  })

  it('discards a successful refresh response after logout', async () => {
    time += 61000
    globalThis.fetch = async (url, options) => {
      assert.strictEqual(url, tokenURL)
      await Promise.resolve()
      auth.invalidate()
      assert.isTrue(options?.signal?.aborted)
      return renewedToken()
    }
    await expectRejection(get(), { code: 'SESSION_CHANGED' })
    assert.isNull(saved)
    assert.strictEqual(auth.state().status, 'signed-out')
  })

  for (const [status, error, code] of [
    [400, 'invalid_grant', 'AUTH_REJECTED'],
    [400, 'invalid_request', 'AUTH_REFRESH_FAILED'],
    [401, 'invalid_client', 'AUTH_REFRESH_FAILED'],
    [403, null, 'AUTH_REFRESH_FORBIDDEN'],
    [429, 'temporarily_unavailable', 'RATE_LIMITED'],
    [503, null, 'CLOUD_UNAVAILABLE'],
  ] as const) {
    it(`maps an Auth refresh ${error || status} without retrying`, async () => {
      time += 61000
      let calls = 0
      globalThis.fetch = async (url) => {
        assert.strictEqual(url, tokenURL)
        calls++
        return error ? Response.json({ error }, { status }) : new Response('Upstream error', { status })
      }
      await expectRejection(get(), { code })
      assert.strictEqual(calls, 1)
      if (code !== 'RATE_LIMITED' && code !== 'CLOUD_UNAVAILABLE') {
        assert.isNull(saved)
        assert.strictEqual(auth.state().status, 'expired')
        assert.strictEqual(auth.state().message?.code, code)
      } else {
        assert.strictEqual(saved?.value, 'test-token')
        assert.strictEqual(auth.state().status, 'signed-in')
      }
    })
  }

  for (const [scenario, error] of [
    ['network failure', new TypeError('Synthetic network failure')],
    ['timeout', new DOMException('Synthetic timeout', 'TimeoutError')],
  ] as const) {
    it(`keeps the session and allows a later GET after a refresh ${scenario}`, async () => {
      time += 61000
      const original = saved
      const requests: string[] = []
      globalThis.fetch = async (url, options) => {
        requests.push(String(url))
        if (url === tokenURL) {
          if (requests.length === 1) throw error
          return renewedToken()
        }
        assert.deepEqual(options?.headers, { Authorization: 'Bearer rotated-access-token' })
        return Response.json([])
      }

      await expectRejection(get(), { code: 'CLOUD_UNREACHABLE' })
      assert.deepEqual(requests, [tokenURL])
      assert.deepEqual(saved, original)
      assert.strictEqual(auth.state().status, 'signed-in')
      assert.isNull(auth.state().message)

      assert.deepEqual(await get(), [])
      assert.deepEqual(requests, [tokenURL, tokenURL, accessURL + path])
    })
  }

  it('ends the session if the refresh response omits a token', async () => {
    time += 61000
    globalThis.fetch = async () => renewedToken('')
    await expectRejection(get(), { code: 'AUTH_REFRESH_FAILED' })
    assert.isNull(saved)
    assert.strictEqual(auth.state().status, 'expired')
    assert.strictEqual(auth.state().message?.code, 'AUTH_REFRESH_FAILED')
  })

  it('clears unusable credentials when Auth rotates them but saving the new pair fails', async () => {
    time += 61000
    failStorage = true
    globalThis.fetch = async (url) => {
      assert.strictEqual(url, tokenURL)
      return renewedToken()
    }
    await expectRejection(get(), { code: 'STORAGE_WRITE_FAILED' })
    assert.isNull(saved)
    assert.strictEqual(auth.state().message?.code, 'STORAGE_WRITE_FAILED')
  })
})
