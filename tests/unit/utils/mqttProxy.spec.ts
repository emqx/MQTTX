import { expect } from 'chai'
import { once } from 'events'
import { createServer, Socket } from 'net'
import { ipcRenderer } from 'electron'
import { createClient, getDefaultRecord } from '@/utils/mqttUtils'
import { isValidProxyAddress, validateSocksProxy } from '@/utils/socksProxyConfig'

async function read(socket: Socket, length: number): Promise<Buffer> {
  let data = socket.read(length)
  while (!data) {
    await once(socket, 'readable')
    data = socket.read(length)
  }
  return data
}

describe('Desktop SOCKS5 proxy', () => {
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
    expect(validateSocksProxy(proxy, 'no-user')).to.equal('proxyAuthError')
    const account = { ...proxy, username: 'alice' }
    expect(validateSocksProxy(account, '')).to.equal('proxyAuthError')
    expect(validateSocksProxy(account, '密'.repeat(85))).to.equal(undefined)
    expect(validateSocksProxy(account, '密'.repeat(86))).to.equal('proxyAuthError')
  })

  for (const protocol of ['mqtt', 'ws'] as const) {
    it(`closes an unfinished ${protocol} proxy handshake when disconnected`, async () => {
      const incoming = once(server, 'connection')
      const { curConnectClient: client } = await createClient({
        ...getDefaultRecord(),
        protocol,
        reconnect: false,
        socksProxy: { host: '127.0.0.1', port },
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
