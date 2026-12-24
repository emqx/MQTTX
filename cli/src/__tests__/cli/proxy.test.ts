import { once } from 'events'
import { readFileSync, writeFileSync } from 'fs'
import { createServer } from 'http'
import { createServer as createHttpsServer } from 'https'
import { join } from 'path'
import { generate, parser } from 'mqtt-packet'
import { createCli } from '../helpers/cli'

describe('CLI proxies', () => {
  const cli = createCli()

  async function listen(server: ReturnType<typeof createServer>) {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing proxy address')
    return address.port
  }

  it.each(
    [
      ['conn'],
      ['sub', '-t', 'test/proxy'],
      ['pub', '-t', 'test/proxy', '-m', 'test'],
      ['bench', 'conn', '-c', '1'],
      ['bench', 'sub', '-c', '1', '-t', 'test/proxy'],
      ['bench', 'pub', '-c', '1', '-t', 'test/proxy'],
      ['simulate', '-c', '1', '-sc', 'weather'],
    ].map((args) => ({ args })),
  )('fails $args on proxy rejection without a direct connection', async ({ args }) => {
    const server = createServer()
    const targets: string[] = []
    server.on('connect', (request, socket) => {
      targets.push(request.url!)
      socket.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n')
    })
    try {
      const port = await listen(server)
      const result = await cli.launch([
        ...args,
        '-h',
        'broker.invalid',
        '-p',
        '1886',
        '--proxy',
        `http://127.0.0.1:${port}`,
      ]).closed
      expect(targets).toEqual(['broker.invalid:1886'])
      expect(result.output).toContain('407')
      expect(result.code).toBe(1)
    } finally {
      server.close()
    }
  })

  it.each(['conn', 'sub'])('fails %s if the tunnel closes before CONNACK with retries disabled', async (command) => {
    const server = createServer()
    let receivedConnect = false
    server.on('connect', (_request, socket) => {
      socket.once('data', () => {
        receivedConnect = true
        socket.end()
      })
      socket.write('HTTP/1.1 200 OK\r\n\r\n')
    })
    try {
      const port = await listen(server)
      const args = command === 'sub' ? ['sub', '-t', 'test'] : ['conn']
      const result = await cli.launch([...args, '-rp', '0', '--proxy', `http://127.0.0.1:${port}`]).closed
      expect(receivedConnect).toBe(true)
      expect(result.code).toBe(1)
    } finally {
      server.close()
    }
  })

  it('verifies HTTPS proxies with --proxy-ca independently of the broker CA', async () => {
    const ca = '../tests/unit/fixtures/test-cert.pem'
    const server = createHttpsServer({
      cert: readFileSync(ca),
      key: readFileSync('../tests/unit/fixtures/test-key.pem'),
    })
    server.on('connect', (_request, socket) => socket.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n'))
    try {
      const port = await listen(server)
      const args = ['conn', '-rp', '0', '--proxy', `https://127.0.0.1:${port}`]
      const untrusted = await cli.launch([...args, '--ca', ca]).closed
      expect(untrusted.code).toBe(1)
      expect(untrusted.output).toMatch(/self.signed/i)
      const trusted = await cli.launch([...args, '--proxy-ca', ca]).closed
      expect(trusted.output).toContain('407')
    } finally {
      server.close()
    }
  })

  it.each(
    [[], ['--proxy', 'http://localhost'], ['--proxy', 'socks5://localhost'], ['--proxy', 'https://localhost']].map(
      (args) => ({ args }),
    ),
  )('rejects inapplicable or missing CA files for $args', async ({ args }) => {
    const result = await cli.launch(['conn', ...args, '--proxy-ca', 'missing-ca.pem']).closed
    expect(result.code).toBe(1)
    expect(result.output).toContain('--proxy-ca')
  })

  it('retries a temporary proxy failure and publishes through the new tunnel', async () => {
    const server = createServer()
    let attempts = 0
    const messages: string[] = []
    server.on('connect', (_request, socket) => {
      if (++attempts === 1) return socket.end('HTTP/1.1 503 Unavailable\r\n\r\n')
      const mqtt5 = { protocolVersion: 5 }
      const packets = parser(mqtt5)
      socket.on('data', (data) => packets.parse(data))
      socket.on('end', () => socket.end())
      packets.on('packet', (packet) => {
        if (packet.cmd === 'connect') {
          socket.write(generate({ cmd: 'connack', reasonCode: 0, sessionPresent: false }, mqtt5))
        } else if (packet.cmd === 'publish') {
          messages.push(packet.payload.toString())
          socket.write(generate({ cmd: 'puback', messageId: packet.messageId! }, mqtt5))
        }
      })
      socket.write('HTTP/1.1 200 OK\r\n\r\n')
    })
    try {
      const port = await listen(server)
      const result = await cli.launch([
        'pub',
        '-h',
        'broker.invalid',
        '-t',
        'test',
        '-m',
        'recovered',
        '-q',
        '1',
        '-rp',
        '50',
        '--proxy',
        `http://127.0.0.1:${port}`,
      ]).closed
      expect(result.code).toBe(0)
      expect(attempts).toBe(2)
      expect(messages).toEqual(['recovered'])
    } finally {
      server.close()
    }
  })

  it.each(['conn', 'sub'])('reports a rejected WebSocket upgrade as a %s failure', async (command) => {
    const server = createServer()
    server.on('connect', (_request, socket) => {
      socket.once('data', () => socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'))
      socket.write('HTTP/1.1 200 OK\r\n\r\n')
    })
    try {
      const port = await listen(server)
      const args = command === 'sub' ? ['sub', '-t', 'test'] : ['conn']
      const result = await cli.launch([...args, '-l', 'ws', '-rp', '0', '--proxy', `http://127.0.0.1:${port}`]).closed
      expect(result.code).toBe(1)
      expect(result.output).toContain('403')
    } finally {
      server.close()
    }
  })

  it.each(['--load-options', '--save-options'])('omits YAML source from %s errors', async (flag) => {
    const file = join(cli.directory, 'options.yaml')
    const data = 'conn:\n  proxy: http://u:secret@p\n  port: [\n'
    writeFileSync(file, data)
    const result = await cli.launch(['conn', flag, file]).closed
    expect(result.code).toBe(1)
    expect(result.output).not.toContain('secret')
    expect(result.output).toContain(file)
    expect(result.output).toContain('line 4')
    expect(readFileSync(file, 'utf8')).toBe(data)
  })

  it('omits JSON source from parse errors', async () => {
    const file = join(cli.directory, 'options.json')
    writeFileSync(file, '{"conn":{"proxy":http://u:secret@p}}')
    const result = await cli.launch(['conn', '--load-options', file]).closed
    expect(result.code).toBe(1)
    expect(result.output).not.toContain('secret')
    expect(result.output).toContain(file)
  })

  it('keeps credentials out of saved options, debug output and the WebSocket upgrade', async () => {
    const server = createServer()
    let authorization: string | undefined
    let upgrade = ''
    server.on('connect', (request, socket) => {
      authorization = request.headers['proxy-authorization']
      socket.once('data', (data) => {
        upgrade = data.toString()
        socket.end('HTTP/1.1 403 Forbidden\r\n\r\n')
      })
      socket.write('HTTP/1.1 200 OK\r\n\r\n')
    })
    try {
      const port = await listen(server)
      const file = join(cli.directory, 'options.json')
      const result = await cli.launch([
        'pub',
        '-t',
        'proxy',
        '-l',
        'ws',
        '--path',
        '/custom',
        '--ws-headers',
        'X-Test: preserved',
        '--proxy',
        `http://alice:secret%40test@127.0.0.1:${port}`,
        '--debug',
        '-rp',
        '0',
        '--save-options',
        file,
      ]).closed
      const token = Buffer.from('alice:secret@test').toString('base64')
      expect(authorization).toBe('Basic ' + token)
      expect(upgrade).toContain('GET /custom HTTP/1.1')
      expect(upgrade.toLowerCase()).toContain('x-test: preserved')
      expect(upgrade.toLowerCase()).not.toContain('proxy-authorization')
      const saved = readFileSync(file, 'utf8')
      expect(JSON.parse(saved).pub.proxy).toBe(`http://alice@127.0.0.1:${port}/`)
      expect(saved + result.output + upgrade).not.toContain('secret')
      expect(result.output).not.toContain(token)
      const loaded = await cli.launch(['pub', '--load-options', file]).closed
      expect(loaded.code).toBe(1)
      expect(loaded.output).toContain('Invalid proxy credentials')
    } finally {
      server.close()
    }
  })
})
