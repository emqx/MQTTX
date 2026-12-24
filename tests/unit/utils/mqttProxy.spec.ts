import { expect } from 'chai'
import { once } from 'events'
import type { Duplex } from 'stream'
import { readFileSync } from 'fs'
import { createServer as createHttpServer } from 'http'
import { createServer as createHttpsServer } from 'https'
import { connectViaProxy } from '../../../cli/src/shared/mqttProxy'
import { createServer, Socket } from 'net'
import { ipcRenderer } from 'electron'
import { createClient, getDefaultRecord } from '@/utils/mqttUtils'
import { isValidProxyAddress, validateProxy } from '../../../cli/src/shared/proxyConfig'

async function read(socket: Socket, length: number): Promise<Buffer> {
  let data = socket.read(length)
  while (!data) {
    await once(socket, 'readable')
    data = socket.read(length)
  }
  return data
}

describe('Desktop proxy handshakes and SOCKS5 authentication', function () {
  // Real socket handshakes and teardown can exceed Mocha's default timeout on CI.
  this.timeout(10000)

  const server = createServer()
  let port: number
  before(async () => {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing test proxy port')
    port = address.port
  })
  after(() => server.close())

  it('accepts proxy hosts and rejects URLs, credentials and invalid ports', () => {
    for (const host of ['localhost', 'proxy.example.org', '::1', '127.0.0.1']) {
      expect(isValidProxyAddress(host, 1080)).to.equal(true)
    }
    for (const host of ['', 'user@proxy', 'proxy:80', 'a b', 'http://proxy', 'proxy/path']) {
      expect(isValidProxyAddress(host, 1080)).to.equal(false)
    }
    for (const value of [0, 1.5, 65536]) expect(isValidProxyAddress('localhost', value)).to.equal(false)
  })

  it('requires a complete credential pair and applies the SOCKS5 byte limit', () => {
    const proxy = { host: 'localhost', port }
    expect(validateProxy(proxy, 'no-user')).to.equal('proxyAuthError')
    const account = { ...proxy, username: 'alice' }
    expect(validateProxy(account, '')).to.equal('proxyAuthError')
    expect(validateProxy(account, '密'.repeat(85))).to.equal(undefined)
    expect(validateProxy(account, '密'.repeat(86))).to.equal('proxyAuthError')
  })

  for (const type of ['socks5', 'http', 'https'] as const) {
    for (const protocol of ['mqtt', 'ws'] as const) {
      it(`closes an unfinished ${protocol} over ${type} handshake when disconnected`, async () => {
        const incoming = once(server, 'connection')
        const { curConnectClient: client } = await createClient({
          ...getDefaultRecord(),
          protocol,
          reconnect: false,
          socksProxy: { type, host: '127.0.0.1', port },
        })
        const [socket] = await incoming
        try {
          await read(socket, 3)
          const closed = once(socket, 'close')
          client.end(true)
          socket.resume()
          await closed
        } finally {
          socket.destroy()
        }
      })
    }
  }

  for (const protocol of ['mqtt', 'ws'] as const) {
    it(`retries a stalled SOCKS5 handshake for ${protocol}`, async () => {
      const incoming = once(server, 'connection')
      const client = connectViaProxy(
        `${protocol}://broker.invalid:1886/mqtt`,
        { connectTimeout: 300, reconnectPeriod: 50 },
        { type: 'socks5', host: '127.0.0.1', port },
        '',
      )
      const errors: Error[] = []
      client.on('error', (error) => errors.push(error))
      const failure = once(client, 'error')
      const [first] = await incoming
      try {
        await read(first, 3)
        const retry = once(server, 'connection')
        const [error] = await failure
        expect(error.code).to.equal('ETIMEDOUT')
        const [second] = await retry
        try {
          expect(errors).to.deep.equal([error])
          expect(await read(second, 3)).to.deep.equal(Buffer.from([5, 1, 0]))
        } finally {
          second.destroy()
        }
      } finally {
        client.end(true)
        first.destroy()
      }
    })
  }

  for (const protocol of ['mqtt', 'mqtts', 'ws', 'wss'] as const) {
    it(`sends the ${protocol} broker hostname to SOCKS5 and stops on proxy rejection`, async () => {
      const incoming = once(server, 'connection')
      const { curConnectClient: client } = await createClient({
        ...getDefaultRecord(),
        host: 'broker.invalid',
        port: 1886,
        protocol,
        reconnect: false,
        ssl: protocol === 'mqtts' || protocol === 'wss',
        socksProxy: { host: '127.0.0.1', port },
      })
      const failure = once(client, 'error')
      const [socket] = await incoming
      try {
        expect(await read(socket, 3)).to.deep.equal(Buffer.from([5, 1, 0]))
        socket.write(Buffer.from([5, 0]))
        const host = Buffer.from('broker.invalid')
        expect(await read(socket, 5)).to.deep.equal(Buffer.from([5, 1, 0, 3, host.length]))
        expect(await read(socket, host.length)).to.deep.equal(host)
        expect((await read(socket, 2)).readUInt16BE()).to.equal(1886)
        socket.write(Buffer.from([5, 5, 0, 1, 0, 0, 0, 0, 0, 0]))
        const [error] = await failure
        expect(error.message).to.include('SOCKS5')
        expect(error.code).to.equal('ECONNREFUSED')
        expect(client.connected).to.equal(false)
      } finally {
        client.end(true)
        socket.destroy()
      }
    })
  }

  it('sends separate proxy credentials and keeps them out of MQTT options and errors', async () => {
    const invoke = ipcRenderer.invoke
    const password = 'secret:@密'
    ipcRenderer.invoke = async (channel, value) => {
      expect([channel, value]).to.deep.equal(['proxy:decrypt', 'encrypted'])
      return password
    }
    const incoming = once(server, 'connection')
    try {
      const { curConnectClient: client } = await createClient({
        ...getDefaultRecord(),
        username: 'broker-user',
        password: 'broker-password',
        reconnect: false,
        socksProxy: { host: '127.0.0.1', port, username: 'alice', encryptedPassword: 'encrypted' },
      })
      const failure = once(client, 'error')
      const [socket] = await incoming
      try {
        expect(await read(socket, 4)).to.deep.equal(Buffer.from([5, 2, 0, 2]))
        socket.write(Buffer.from([5, 2]))
        const auth = Buffer.concat([
          Buffer.from([1, 5]),
          Buffer.from('alice'),
          Buffer.from([Buffer.byteLength(password)]),
          Buffer.from(password),
        ])
        expect(await read(socket, auth.length)).to.deep.equal(auth)
        socket.write(Buffer.from([1, 1]))
        const [error] = await failure
        expect(error.message).to.include('SOCKS5')
        expect(error.code).to.equal('SOCKS')
        expect(JSON.stringify(error)).not.to.contain(password)
        expect(client.options.username).to.equal('broker-user')
        expect(client.options.password).to.equal('broker-password')
        expect(JSON.stringify(client.options)).not.to.contain(password)
      } finally {
        socket.destroy()
        client.end(true)
      }
    } finally {
      ipcRenderer.invoke = invoke
    }
  })
})

describe('Desktop HTTP CONNECT proxies', function () {
  this.timeout(10000)

  async function listen(server: ReturnType<typeof createHttpServer>) {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing proxy address')
    return address.port
  }

  it('allows long Basic credentials but rejects a colon in the username', () => {
    const proxy = { type: 'http', host: 'localhost', port: 8080, username: 'alice' } as const
    expect(validateProxy(proxy, '密'.repeat(86))).to.equal(undefined)
    expect(validateProxy({ ...proxy, username: 'a:b' }, 'secret')).to.equal('httpProxyAuthError')
    expect(validateProxy(proxy, '')).to.equal('httpProxyAuthError')
  })

  for (const protocol of ['mqtt', 'ws'] as const) {
    it(`sends ${protocol} data only after CONNECT succeeds and keeps Basic credentials in the tunnel request`, async () => {
      const server = createHttpServer()
      const port = await listen(server)
      const incoming = once(server, 'connect')
      const client = connectViaProxy(
        `${protocol}://broker.invalid:1886/mqtt`,
        { reconnectPeriod: 0, protocolVersion: 4 },
        { type: 'http', host: '127.0.0.1', port, username: 'alice' },
        'p:密',
      )
      const [request, socket, head] = await incoming
      try {
        expect(request.url).to.equal('broker.invalid:1886')
        expect(request.headers.host).to.equal(request.url)
        expect(request.headers['proxy-authorization']).to.equal('Basic ' + Buffer.from('alice:p:密').toString('base64'))
        expect(head.length).to.equal(0)
        const first = once(socket, 'data')
        socket.write('HTTP/1.1 200 Connection established\r\n\r\n')
        const [data] = await first
        if (protocol === 'mqtt') expect(data[0]).to.equal(0x10)
        else expect(data.toString()).to.include('GET /mqtt HTTP/1.1')
        expect(data.toString().toLowerCase()).not.to.include('proxy-authorization')
      } finally {
        client.end(true)
        socket.destroy()
        server.close()
      }
    })
  }

  for (const protocol of ['mqtt', 'ws'] as const) {
    it(`retries a stalled CONNECT for ${protocol} and leaves subsequent broker timeouts unchanged`, async () => {
      const server = createHttpServer()
      const sockets: Duplex[] = []
      server.on('connect', (_request, socket) => {
        sockets.push(socket)
        socket.on('end', () => socket.end())
        socket.resume()
        if (sockets.length === 2) socket.write('HTTP/1.1 200 OK\r\n\r\n')
      })
      const port = await listen(server)
      const client = connectViaProxy(
        `${protocol}://broker.invalid:1886/mqtt`,
        { connectTimeout: 200, reconnectPeriod: 50 },
        { type: 'http', host: '127.0.0.1', port },
        '',
      )
      try {
        const [proxyError] = await once(client, 'error')
        expect(proxyError.code).to.equal('ETIMEDOUT')
        const [brokerError] = await once(client, 'error')
        expect(sockets).to.have.lengthOf(2)
        expect(sockets[0].destroyed).to.equal(true)
        expect(brokerError.message).to.equal('connack timeout')
        expect(brokerError.code).to.equal(undefined)
      } finally {
        client.end(true)
        for (const socket of sockets) socket.destroy()
        server.close()
      }
    })
  }

  for (const [status, code] of [
    [407, 'HTTP_PROXY'],
    [503, 'EHOSTUNREACH'],
  ] as const) {
    it(`classifies HTTP ${status} without exposing proxy response text`, async () => {
      const server = createHttpServer()
      server.on('connect', (_req, socket) => socket.end(`HTTP/1.1 ${status} sensitive\r\n\r\n`))
      const port = await listen(server)
      const client = connectViaProxy(
        'wss://broker.invalid/mqtt',
        { reconnectPeriod: 0 },
        { type: 'http', host: '127.0.0.1', port },
        '',
      )
      try {
        const [error] = await once(client, 'error')
        expect(error.code).to.equal(code)
        expect(error.message).to.include(String(status)).and.not.to.include('sensitive')
      } finally {
        client.end(true)
        server.close()
      }
    })
  }

  it('uses the selected CA for the HTTPS proxy without setting the broker CA', async () => {
    const ca = 'tests/unit/fixtures/test-cert.pem'
    const server = createHttpsServer({ key: readFileSync('tests/unit/fixtures/test-key.pem'), cert: readFileSync(ca) })
    server.on('connect', (_request, socket) => socket.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n'))
    const port = await listen(server)
    const { curConnectClient: client } = await createClient({
      ...getDefaultRecord(),
      protocol: 'mqtt',
      reconnect: false,
      socksProxy: { type: 'https', host: '127.0.0.1', port, ca },
    })
    try {
      const [error] = await once(client, 'error')
      expect(error.message).to.include('407')
      expect(client.options.ca).to.equal(undefined)
    } finally {
      client.end(true)
      server.close()
    }
  })

  it('validates HTTPS proxy certificates even if broker verification is disabled', async () => {
    const server = createHttpsServer({
      key: readFileSync('tests/unit/fixtures/test-key.pem'),
      cert: readFileSync('tests/unit/fixtures/test-cert.pem'),
    })
    const port = await listen(server)
    const client = connectViaProxy(
      'mqtts://broker.invalid:8883',
      { rejectUnauthorized: false, reconnectPeriod: 0 },
      { type: 'https', host: '127.0.0.1', port },
      '',
    )
    try {
      const [error] = await once(client, 'error')
      expect(error.code).to.equal('DEPTH_ZERO_SELF_SIGNED_CERT')
    } finally {
      client.end(true)
      server.close()
    }
  })
})
