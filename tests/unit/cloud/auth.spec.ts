import { assert } from 'chai'
import http from 'http'
import type { AddressInfo } from 'net'
import { createHash } from 'crypto'
import version from '../../../src/version'
import { CloudAuth } from '../../../src/main/cloud/auth'
import { CloudDeviceIdentity } from '../../../src/main/cloud/device'
import { CloudError } from '../../../src/utils/cloudErrors'
import { cloudCallbackHtml } from '../../../src/main/cloud/callbackPage'
import type { CloudToken } from '../../../src/main/cloud/storage'

function displayToken(claims: unknown): string {
  return `${Buffer.from('{}').toString('base64url')}.${Buffer.from(JSON.stringify(claims)).toString(
    'base64url',
  )}.signature`
}

describe('Cloud authorization contract', function () {
  // Real HTTP callbacks and fetch aborts can exceed Mocha's default timeout on CI.
  this.timeout(10000)
  it('sends a stable device UUID to authorize and exchanges the code with the MQTTX callback and User-Agent', async () => {
    let tokenRequest: { url?: string; method?: string; headers: http.IncomingHttpHeaders; body: string } | undefined
    const server = http.createServer(async (request, response) => {
      let body = ''
      for await (const chunk of request) body += chunk.toString()
      tokenRequest = { url: request.url, method: request.method, headers: request.headers, body }
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(
        JSON.stringify({
          access_token: displayToken({ email: 'reader@example.com' }),
          refresh_token: 'initial-refresh-token',
          token_type: 'Bearer',
          expires_in: 3600,
          scope: 'deployments:read',
        }),
      )
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const identity = new CloudDeviceIdentity(
      async () => '550e8400e29b41d4a716446655440000',
      () => ({
        getPassword: async () => null,
        setPassword: async () => {
          throw new Error('Unexpected fallback')
        },
      }),
    )
    let authorization: URL | undefined
    let callbackResponse: Promise<Response> | undefined
    let oldPathStatus: number | undefined
    let saved: CloudToken | undefined
    const auth = new CloudAuth({
      authURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      getDeviceId: () => identity.get(),
      vault: {
        load: () => null,
        save(token) {
          saved = token
        },
        clear() {},
      },
      async openExternal(value) {
        authorization = new URL(value)
        const callback = new URL(authorization.searchParams.get('redirect_uri')!)
        assert.strictEqual(callback.pathname, '/mqttx/callback')
        callback.search = new URLSearchParams({
          state: authorization.searchParams.get('state')!,
          code: 'test-code',
        }).toString()
        const oldCallback = new URL(callback)
        oldCallback.pathname = '/oauth/callback'
        const oldResponse = await fetch(oldCallback)
        oldPathStatus = oldResponse.status
        await oldResponse.text()
        callbackResponse = fetch(callback)
        await callbackResponse
      },
    })
    try {
      const state = await auth.login()
      assert.strictEqual(state.status, 'signed-in')
      assert.strictEqual(state.email, 'reader@example.com')
      assert.notInclude(JSON.stringify(state), 'signature')
      assert.notInclude(JSON.stringify(state), 'initial-refresh-token')
      assert.strictEqual(saved?.refreshToken, 'initial-refresh-token')
      assert.strictEqual(saved?.value, displayToken({ email: 'reader@example.com' }))
      assert.strictEqual(authorization!.searchParams.get('device_id'), await identity.get())
      assert.notInclude(authorization!.href, '550e8400e29b41d4a716446655440000')
      assert.strictEqual(oldPathStatus, 404)
      const response = await callbackResponse!
      assert.strictEqual(response.status, 200)
      await response.text()
      assert.strictEqual(tokenRequest!.url, '/api/v2/oauth/token')
      assert.strictEqual(tokenRequest!.method, 'POST')
      assert.strictEqual(tokenRequest!.headers['content-type'], 'application/x-www-form-urlencoded')
      assert.strictEqual(tokenRequest!.headers['user-agent'], `MQTTX/${version} (${process.platform}; ${process.arch})`)
      const form = new URLSearchParams(tokenRequest!.body)
      assert.strictEqual(form.get('redirect_uri'), authorization!.searchParams.get('redirect_uri'))
      assert.strictEqual(form.get('code'), 'test-code')
      assert.isFalse(form.has('device_id'))
      assert.strictEqual(
        createHash('sha256').update(form.get('code_verifier')!).digest('base64url'),
        authorization!.searchParams.get('code_challenge'),
      )
    } finally {
      auth.dispose()
      server.closeAllConnections()
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
    }
  })

  it('reopens the same browser authorization while it is pending', async () => {
    let opened!: () => void
    const browserOpened = new Promise<void>((resolve) => {
      opened = resolve
    })
    const urls: string[] = []
    const auth = new CloudAuth({
      authURL: 'https://auth.example.com',
      vault: { load: () => null, save() {}, clear() {} },
      getDeviceId: async () => 'device-id',
      async openExternal(url) {
        urls.push(url)
        opened()
      },
    })
    const pending = auth.login()
    try {
      await browserOpened
      const state = await auth.login()
      assert.strictEqual(state.status, 'authorizing')
      assert.lengthOf(urls, 2)
      assert.strictEqual(urls[1], urls[0])
    } finally {
      auth.invalidate()
      await pending
      auth.dispose()
    }
  })

  it('restores the display email after access expiry and clears it on logout', () => {
    const auth = new CloudAuth({
      authURL: 'https://auth.example.com',
      vault: {
        load: () => ({
          value: displayToken({ email: 'reader@example.com' }),
          refreshToken: 'saved-refresh-token',
          expiresAt: Date.now() - 1,
        }),
        save() {},
        clear() {},
      },
      getDeviceId: async () => 'unused',
      openExternal: async () => {},
    })
    try {
      assert.strictEqual(auth.state().email, 'reader@example.com')
      assert.strictEqual(auth.state().status, 'signed-in')
      auth.invalidate()
      assert.isNull(auth.state().email)
      assert.strictEqual(auth.state().status, 'signed-out')
    } finally {
      auth.dispose()
    }
  })

  for (const [outcome, code] of [
    ['success', 'AUTH_COMPLETE'],
    ['exchange-failure', 'AUTH_RESULT_INVALID'],
    ['missing-refresh-token', 'AUTH_RESULT_INVALID'],
    ['storage-json-failure', 'OPERATION_FAILED'],
    ['storage-failure', 'STORAGE_UNAVAILABLE'],
    ['cancel', 'AUTH_CANCELLED'],
    ['timeout', 'AUTH_TIMEOUT'],
  ] as const) {
    it(`finishes the browser callback with the actual login result after ${outcome}`, async () => {
      let tokenRequests = 0
      let releaseToken!: () => void
      const tokenGate = new Promise<void>((resolve) => {
        releaseToken = resolve
      })
      let exchanging!: () => void
      const tokenRequested = new Promise<void>((resolve) => {
        exchanging = resolve
      })
      const server = http.createServer(async (_request, response) => {
        tokenRequests++
        exchanging()
        await tokenGate
        response.writeHead(outcome === 'exchange-failure' ? 400 : 200, { 'Content-Type': 'application/json' })
        response.end(
          JSON.stringify({
            access_token: 'token',
            refresh_token: outcome === 'missing-refresh-token' ? undefined : 'refresh-token',
            token_type: 'Bearer',
            expires_in: 3600,
            scope: 'deployments:read',
          }),
        )
      })
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
      let callbackResponse!: Promise<Response>
      let responseReceived = false
      let saved = false
      const auth = new CloudAuth({
        authURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        timeout: outcome === 'timeout' ? 300 : 2000,
        getDeviceId: async () => 'device-id',
        vault: {
          load: () => null,
          save() {
            assert.isFalse(responseReceived)
            if (outcome === 'storage-failure') throw new CloudError('STORAGE_UNAVAILABLE')
            if (outcome === 'storage-json-failure') throw new SyntaxError('synthetic-private-session')
            saved = true
          },
          clear() {},
        },
        async openExternal(value) {
          const authorization = new URL(value)
          const callback = new URL(authorization.searchParams.get('redirect_uri')!)
          callback.search = new URLSearchParams({
            state: authorization.searchParams.get('state')!,
            code: 'test-code',
          }).toString()
          callbackResponse = fetch(callback).then((response) => {
            responseReceived = true
            return response
          })
          await callbackResponse
        },
      })
      const originalLog = console.error
      const records: unknown[][] = []
      try {
        if (outcome === 'storage-json-failure') console.error = (...values: unknown[]) => records.push(values)
        const login = auth.login('en')
        await tokenRequested
        await new Promise<void>((resolve) => setImmediate(resolve))
        assert.isFalse(responseReceived)
        if (outcome === 'success') assert.strictEqual((await auth.login()).status, 'exchanging')
        if (outcome === 'cancel') auth.invalidate()
        if (outcome !== 'timeout') releaseToken()
        const state = await login
        const response = await callbackResponse
        assert.strictEqual(response.status, outcome === 'success' ? 200 : 500)
        assert.include(response.headers.get('content-type') || '', 'text/html')
        const html = await response.text()
        if (outcome === 'success' || outcome === 'cancel') {
          assert.strictEqual(html, cloudCallbackHtml(code, 'en'))
        }
        assert.strictEqual(state.status, outcome === 'success' ? 'signed-in' : 'signed-out')
        assert.strictEqual(state.message?.code, outcome === 'success' || outcome === 'cancel' ? undefined : code)
        assert.strictEqual(saved, outcome === 'success')
        assert.strictEqual(tokenRequests, 1)
        if (outcome === 'storage-json-failure') {
          const diagnostic = JSON.stringify(records)
          assert.include(diagnostic, 'session storage (HTTP 200, JSON true)')
          assert.include(diagnostic, 'SyntaxError')
          assert.notInclude(diagnostic, 'synthetic-private-session')
        }
      } finally {
        console.error = originalLog
        auth.dispose()
        releaseToken()
        server.closeAllConnections()
        await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
      }
    })
  }

  describe('browser callback error details', () => {
    async function readErrorPage(respond: http.RequestListener, locale = 'en', timeout = 2000) {
      const server = http.createServer(respond)
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
      let callbackResponse!: Promise<Response>
      const auth = new CloudAuth({
        authURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        getDeviceId: async () => 'device-id',
        vault: { load: () => null, save() {}, clear() {} },
        timeout,
        async openExternal(value) {
          const authorization = new URL(value)
          const callback = new URL(authorization.searchParams.get('redirect_uri')!)
          callback.search = new URLSearchParams({
            state: authorization.searchParams.get('state')!,
            code: 'test-code',
          }).toString()
          callbackResponse = fetch(callback)
          await callbackResponse
        },
      })
      const originalLog = console.error
      const records: unknown[][] = []
      try {
        console.error = (...values: unknown[]) => records.push(values)
        const session = await auth.login(locale)
        const response = await callbackResponse
        return { html: await response.text(), diagnostic: JSON.stringify(records), session }
      } finally {
        console.error = originalLog
        auth.dispose()
        server.closeAllConnections()
        await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
      }
    }

    it('localizes a known Auth error when its JSON response is labeled as plain text', async () => {
      const { html, diagnostic } = await readErrorPage((_request, response) => {
        response.writeHead(400, { 'Content-Type': 'text/plain' })
        response.end(JSON.stringify({ error: 'invalid_grant', error_description: 'Invalid authorization code' }))
      }, 'zh')
      assert.include(html, '<details class="diagnostics">')
      assert.include(html, '<span>错误详情</span>')
      assert.include(html, '<dd>400</dd>')
      assert.include(html, '<dd>授权服务的响应未通过校验</dd>')
      assert.include(html, '<code>invalid_grant</code>')
      assert.include(html, '授权码无效')
      assert.notInclude(html, 'Invalid authorization code')
      assert.include(diagnostic, 'token response validation (HTTP 400, JSON false)')
    })

    for (const [scenario, error, description] of [
      ['an unknown Auth error code', 'private_error', 'private details'],
      ['an unexpected description for a known Auth error code', 'invalid_grant', '<script>private details</script>'],
    ]) {
      it(`hides details for ${scenario}`, async () => {
        const { html, session } = await readErrorPage((_request, response) => {
          response.writeHead(400, { 'Content-Type': 'application/json' })
          response.end(JSON.stringify({ error, error_description: description }))
        })
        assert.strictEqual(session.message?.code, 'AUTH_RESULT_INVALID')
        assert.include(html, '<dd>400</dd>')
        assert.include(html, '<dd>Auth response validation failed</dd>')
        assert.notInclude(html, error)
        assert.notInclude(html, 'private details')
      })
    }

    it('shows the HTTP status and parsing failure without exposing a non-JSON Auth response', async () => {
      const { html, diagnostic, session } = await readErrorPage((_request, response) => {
        response.writeHead(502, { 'Content-Type': 'text/html' })
        response.end('<html>synthetic-private-response</html>')
      })
      assert.strictEqual(session.message?.code, 'OPERATION_FAILED')
      assert.include(html, '<dd>502</dd>')
      assert.include(html, '<dd>Could not parse the Auth response</dd>')
      assert.notInclude(html, 'synthetic-private-response')
      assert.include(diagnostic, 'token response parsing (HTTP 502, JSON false)')
      assert.include(diagnostic, 'SyntaxError')
      assert.notInclude(diagnostic, 'synthetic-private-response')
    })

    it('shows the token request failure without an HTTP status when Auth times out', async () => {
      const { html } = await readErrorPage(() => {}, 'en', 1000)
      assert.include(html, '<dd>—</dd>')
      assert.include(html, '<dd>Could not complete the token request</dd>')
    })
  })

  it('keeps sessions usable when display metadata is absent or malformed', async () => {
    for (const value of [
      'opaque-token',
      'header.invalid-json.signature',
      displayToken(null),
      displayToken({}),
      displayToken({ email: 123 }),
      displayToken({ email: '   ' }),
      displayToken({ email: 'a'.repeat(255) }),
    ]) {
      const auth = new CloudAuth({
        authURL: 'https://auth.example.com',
        vault: {
          load: () => ({ value, refreshToken: 'saved-refresh-token', expiresAt: Date.now() + 60000 }),
          save() {},
          clear() {},
        },
        getDeviceId: async () => 'unused',
        openExternal: async () => {},
      })
      try {
        assert.strictEqual(auth.state().status, 'signed-in')
        assert.isNull(auth.state().email)
        assert.strictEqual((await auth.credentialForRequest()).value, value)
      } finally {
        auth.dispose()
      }
    }
  })

  for (const action of ['cancel', 'timeout', 'failure']) {
    it(`does not open a browser or accept a late identity after ${action} during device resolution`, async () => {
      let complete!: (deviceID: string) => void
      let started!: () => void
      const reading = new Promise<void>((resolve) => {
        started = resolve
      })
      let opened = false
      const auth = new CloudAuth({
        authURL: 'https://auth.example.com',
        vault: { load: () => null, save() {}, clear() {} },
        timeout: action === 'timeout' ? 20 : 1000,
        getDeviceId: () => {
          started()
          if (action === 'failure') return Promise.reject(new CloudError('DEVICE_ID_UNAVAILABLE'))
          return new Promise<string>((resolve) => {
            complete = resolve
          })
        },
        openExternal: async () => {
          opened = true
        },
      })
      try {
        const login = auth.login()
        await reading
        if (action === 'cancel') auth.invalidate()
        const state = await login
        assert.strictEqual(state.status, 'signed-out')
        if (action === 'timeout') assert.strictEqual(state.message!.code, 'AUTH_TIMEOUT')
        if (action === 'failure') assert.strictEqual(state.message!.code, 'DEVICE_ID_UNAVAILABLE')
        if (action !== 'failure') complete('550e8400-e29b-41d4-a716-446655440000')
        await new Promise<void>((resolve) => setImmediate(resolve))
        assert.isFalse(opened)
        assert.strictEqual(auth.state().status, 'signed-out')
      } finally {
        auth.dispose()
      }
    })
  }
})
