import { ChildProcess, spawn } from 'child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { createServer, Server, Socket } from 'net'
import { tmpdir } from 'os'
import { join } from 'path'
import { createServer as createTlsServer } from 'tls'
import { generate, parser } from 'mqtt-packet'

jest.setTimeout(30000)

// listen(0) only hands out ephemeral ports, so no parallel test broker can take this one.
const REFUSED_PORT = 1

describe('reconnection after connection errors', () => {
  const sockets = new Set<Socket>()
  let server: Server
  let port: number
  let child: ChildProcess | undefined
  let directory: string
  let output: string
  let connections: { clientId: string; socket: Socket }[]
  let publications: string[]
  let subscribeRequests: number
  let interruptSubscription: (request: number) => boolean
  let acknowledgePublications: boolean
  let closeAfterPuback: boolean
  let rejectConnections: boolean
  let interruptHandshakes: boolean
  let interruptClientId: string | undefined

  const listen = () =>
    new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, '127.0.0.1', () => {
        server.removeListener('error', reject)
        resolve()
      })
    })

  const stopBroker = async () => {
    sockets.forEach((socket) => socket.destroy())
    sockets.clear()
    if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()))
  }

  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), 'mqttx-bench-reconnect-'))
    child = undefined
    output = ''
    connections = []
    publications = []
    subscribeRequests = 0
    interruptSubscription = () => false
    acknowledgePublications = true
    closeAfterPuback = false
    rejectConnections = false
    interruptHandshakes = false
    interruptClientId = undefined
    server = createServer((socket) => {
      sockets.add(socket)
      socket.on('error', () => {})
      socket.on('close', () => sockets.delete(socket))
      const packets = parser({ protocolVersion: 4 })
      socket.on('data', (data) => packets.parse(data))
      packets.on('packet', (packet) => {
        if (packet.cmd === 'connect') {
          connections.push({ clientId: packet.clientId, socket })
          if (interruptHandshakes) {
            socket.end()
            return
          }
          if (packet.clientId === interruptClientId) {
            socket.destroy()
            return
          }
          socket.write(generate({ cmd: 'connack', returnCode: rejectConnections ? 5 : 0, sessionPresent: false }))
        } else if (packet.cmd === 'subscribe') {
          subscribeRequests += 1
          if (interruptSubscription(subscribeRequests)) {
            socket.end()
            return
          }
          socket.write(generate({ cmd: 'suback', messageId: packet.messageId, granted: [0] }))
        } else if (packet.cmd === 'publish') {
          publications.push(packet.payload.toString())
          if (packet.qos === 1 && acknowledgePublications) {
            const ack = generate({ cmd: 'puback', messageId: packet.messageId })
            if (closeAfterPuback) socket.end(ack)
            else socket.write(ack)
          }
        }
      })
    })
    port = 0
    await listen()
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('No test broker port')
    port = address.port
  })

  afterEach(async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
      const closed = new Promise((resolve) => child!.once('close', resolve))
      child.kill()
      await closed
    }
    await stopBroker()
    rmSync(directory, { recursive: true, force: true })
  })

  const start = async (command: string, extra: string[] = [], reconnectPeriod = 100, maximumReconnectTimes = 20) => {
    const args = ['bench', command, '-c', '1', '-i', '0']
    if (command !== 'conn') args.push('-t', 'test/reconnect', '-v')
    child = spawn(
      process.execPath,
      [
        'bin/index.js',
        ...args,
        '-h',
        '127.0.0.1',
        '-p',
        String(port),
        '-V',
        '3.1.1',
        '-rp',
        String(reconnectPeriod),
        '--maximum-reconnect-times',
        String(maximumReconnectTimes),
        ...extra,
      ],
      { env: { ...process.env, HOME: directory, USERPROFILE: directory } },
    )
    child.stdout!.on('data', (data) => (output += data.toString()))
    child.stderr!.on('data', (data) => (output += data.toString()))
    await waitFor(() => output.includes('Starting'), 15000)
  }

  const waitFor = async (condition: () => boolean, timeout = 6000) => {
    const deadline = Date.now() + timeout
    while (!condition()) {
      if (Date.now() > deadline) throw new Error(`Benchmark timed out: ${output}`)
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
  }

  it.each(['conn', 'sub'])('limits regular %s to two retries after interrupted handshakes', async (command) => {
    interruptHandshakes = true
    const args = command === 'conn' ? [] : ['-t', 'test/reconnect']
    child = spawn(
      process.execPath,
      [
        'bin/index.js',
        command,
        '-h',
        '127.0.0.1',
        '-p',
        String(port),
        '-rp',
        '30',
        '--maximum-reconnect-times',
        '2',
        ...args,
      ],
      { env: { ...process.env, HOME: directory, USERPROFILE: directory } },
    )
    await waitFor(() => child!.exitCode !== null)
    expect(child!.exitCode).toBe(1)
    expect(connections).toHaveLength(3)
  })

  it('uses the configured retry limit when the options file omits it', async () => {
    interruptHandshakes = true
    mkdirSync(join(directory, '.mqttx-cli'))
    writeFileSync(join(directory, '.mqttx-cli', 'config'), '[mqtt]\nmax_reconnect_times = 2')
    const file = join(directory, 'options.json')
    writeFileSync(file, JSON.stringify({ conn: { hostname: '127.0.0.1', port, mqttVersion: 4, reconnectPeriod: 30 } }))
    child = spawn(process.execPath, ['bin/index.js', 'conn', '--load-options', file], {
      env: { ...process.env, HOME: directory, USERPROFILE: directory },
    })
    child.stdout!.on('data', (data) => (output += data.toString()))
    child.stderr!.on('data', (data) => (output += data.toString()))
    await waitFor(() => child!.exitCode !== null || connections.length > 3)
    expect(output).toContain('[2/2]')
    expect(connections).toHaveLength(3)
  })

  it.each(['conn', 'sub', 'pub'])('recovers a regular %s command after a refused connection', async (command) => {
    await stopBroker()
    const args = command === 'conn' ? [] : ['-t', 'test/reconnect']
    if (command === 'pub') args.push('-m', 'once')
    child = spawn(
      process.execPath,
      ['bin/index.js', command, '-h', '127.0.0.1', '-p', String(port), '-V', '3.1.1', '-rp', '50', ...args],
      { env: { ...process.env, HOME: directory, USERPROFILE: directory } },
    )
    child.stdout!.on('data', (data) => (output += data.toString()))
    child.stderr!.on('data', (data) => (output += data.toString()))
    await waitFor(() => output.includes('ECONNREFUSED'))
    await listen()
    await waitFor(() => output.includes('Connected'))
    if (command === 'pub') {
      await waitFor(() => child!.exitCode !== null)
      expect(child!.exitCode).toBe(0)
      expect(publications).toEqual(['once'])
    }
    if (command === 'sub') {
      await waitFor(() => output.includes('Subscribed to test/reconnect'))
      connections[0].socket.destroy()
      await waitFor(() => subscribeRequests === 2)
      connections[1].socket.write(
        generate({
          cmd: 'publish',
          topic: 'test/reconnect',
          payload: 'after-reconnect',
          qos: 0,
          retain: false,
          dup: false,
        }),
      )
      await waitFor(() => output.includes('after-reconnect'))
      expect(child!.exitCode).toBeNull()
    }
  })

  it.each(['conn', 'pub', 'sub'])('%s retries an initially refused connection and becomes ready', async (command) => {
    await stopBroker()
    await start(command, command === 'pub' ? ['-im', '20', '-L', '1'] : [])
    await waitFor(() => output.includes('ECONNREFUSED'))
    expect(child!.exitCode).toBeNull()
    await listen()
    await waitFor(() => output.includes('Created 1 connections'))
    expect(output).toContain('Reconnecting')
    if (command === 'pub') {
      await waitFor(() => child!.exitCode !== null)
      expect(child!.exitCode).toBe(0)
      expect(publications).toHaveLength(1)
    } else if (command === 'sub') {
      await waitFor(() => output.includes('All connections subscribed'))
    }
  })

  it('retries a subscription interrupted before SUBACK and becomes ready', async () => {
    interruptSubscription = (request) => request === 1
    await start('sub', [], 25, 1)
    await waitFor(() => output.includes('All connections subscribed') || child!.exitCode !== null)
    expect(child!.exitCode).toBeNull()
    expect(output).toContain('All connections subscribed')
    expect(connections).toHaveLength(2)
    expect(subscribeRequests).toBe(2)

    connections[1].socket.end()
    await waitFor(() => subscribeRequests >= 3 || child!.exitCode !== null)
    expect(child!.exitCode).toBeNull()
    expect(connections).toHaveLength(3)
    expect(subscribeRequests).toBe(3)
  })

  it.each([
    { period: 0, attempts: 1 },
    { period: 25, attempts: 2 },
  ])('stops when SUBACK is always interrupted with reconnect period $period', async ({ period, attempts }) => {
    interruptSubscription = () => true
    await start('sub', [], period, 1)
    await waitFor(() => child!.exitCode !== null)
    expect(child!.exitCode).toBe(1)
    expect(connections).toHaveLength(attempts)
    expect(subscribeRequests).toBe(attempts)
  })

  it.each([0, 1])('resumes QoS %i split replay after a refused reconnect attempt', async (qos) => {
    const file = join(directory, 'messages.txt')
    const messages = ['one', 'two', 'three', 'four']
    writeFileSync(file, messages.join('\n'))
    await start('pub', ['-q', String(qos), '--file-read', file, '--split', '-im', '250'])
    await waitFor(() => publications.length === 1)
    await stopBroker()
    await waitFor(() => output.includes('ECONNREFUSED'))
    await listen()
    await waitFor(() => child!.exitCode !== null)
    expect(child!.exitCode).toBe(0)
    expect(output).toContain('Reconnected')
    expect(output).toContain('All 4 messages from')
    expect(publications).toEqual(messages)
  })

  it.each(['conn', 'pub', 'sub'])('%s fails without retrying when reconnection is disabled', async (command) => {
    port = REFUSED_PORT
    await start(command, [], 0)
    await waitFor(() => child!.exitCode !== null)
    expect(child!.exitCode).toBe(1)
    expect(output).toContain('ECONNREFUSED')
    expect(output).not.toContain('Reconnecting')
  })

  it.each(['conn', 'pub', 'sub'])('%s stops after exhausting its retry budget', async (command) => {
    port = REFUSED_PORT
    await start(command, [], 50, 2)
    await waitFor(() => child!.exitCode !== null)
    expect(child!.exitCode).toBe(1)
    expect(output.match(/Reconnecting/g)).toHaveLength(2)
    expect(output).toContain('Exceed the maximum reconnect times limit')
  })

  it.each(['conn', 'pub', 'sub'])('%s fails when one client exhausts retries before ready', async (command) => {
    interruptClientId = 'reconnect-test_2'
    await start(command, ['-c', '2', '-I', 'reconnect-test', ...(command === 'pub' ? ['-im', '20'] : [])], 50, 2)
    await waitFor(() => output.includes('[1/2] - Connected'))
    await waitFor(() => child!.exitCode !== null)
    expect(child!.exitCode).toBe(1)
    expect(output).toContain('Exceed the maximum reconnect times limit')
    if (command === 'pub') expect(publications).toHaveLength(0)
  })

  it('stops an exhausted client at the retry limit while the other client stays connected', async () => {
    await start('conn', ['-c', '2', '-I', 'reconnect-test'], 50, 2)
    await waitFor(() => output.includes('Created 2 connections'))
    const [first, second] = connections
    interruptHandshakes = true
    first.socket.end()
    await waitFor(() => output.includes('Exceed the maximum reconnect times limit'))
    expect(child!.exitCode).toBeNull()

    second.socket.end()
    await waitFor(() => child!.exitCode !== null)
    expect(child!.exitCode).toBe(1)
    for (const { clientId } of [first, second]) {
      expect(connections.filter((connection) => connection.clientId === clientId)).toHaveLength(3)
    }
  })

  it.each(['conn', 'pub', 'sub'])('%s still terminates on an MQTT authentication rejection', async (command) => {
    rejectConnections = true
    await start(command)
    await waitFor(() => child!.exitCode !== null)
    expect(child!.exitCode).toBe(1)
    expect(output).toContain('Connection refused: Not authorized')
    expect(output).not.toContain('Reconnecting')
  })

  it.each(['conn', 'pub', 'sub'])('%s fails after repeated interrupted MQTT handshakes', async (command) => {
    interruptHandshakes = true
    await start(command, [], 50, 2)
    await waitFor(() => child!.exitCode !== null)
    expect(child!.exitCode).toBe(1)
    expect(output.match(/Reconnecting/g)).toHaveLength(2)
    expect(output).toContain('Exceed the maximum reconnect times limit')
  })

  it.each(['conn', 'pub', 'sub'])(
    '%s fails on an interrupted handshake when reconnection is disabled',
    async (command) => {
      interruptHandshakes = true
      await start(command, [], 0)
      await waitFor(() => child!.exitCode !== null)
      expect(child!.exitCode).toBe(1)
      expect(output).not.toContain('Reconnecting')
    },
  )

  it('fails a silent handshake close when a negative reconnect period disables retries', async () => {
    interruptHandshakes = true
    await start('conn', [], -1)
    await waitFor(() => child!.exitCode !== null)
    expect(child!.exitCode).toBe(1)
    expect(connections).toHaveLength(1)
  })

  it.each(['limit', 'split'])('succeeds if the broker closes after acknowledging the completed %s', async (mode) => {
    closeAfterPuback = true
    const file = join(directory, 'messages.txt')
    writeFileSync(file, 'done')
    const args = mode === 'limit' ? ['-L', '1', '-m', 'done'] : ['--file-read', file, '--split']
    await start('pub', ['-q', '1', '-im', '20', ...args], 0)
    await waitFor(() => child!.exitCode !== null)
    expect(child!.exitCode).toBe(0)
    expect(output).toContain(mode === 'limit' ? 'All 1 messages have been sent' : 'All 1 messages from')
    expect(publications).toEqual(['done'])
  })

  it('fails an interrupted split replay when reconnection is disabled', async () => {
    const file = join(directory, 'messages.txt')
    writeFileSync(file, 'one\ntwo')
    await start('pub', ['--file-read', file, '--split', '-im', '250'], 0)
    await waitFor(() => publications.length === 1)
    await stopBroker()
    await waitFor(() => child!.exitCode !== null)
    expect(child!.exitCode).toBe(1)
    expect(output).not.toContain('Reconnecting')
  })

  it.each(['conn', 'pub', 'sub'])('%s fails without retrying an untrusted TLS certificate', async (command) => {
    await stopBroker()
    const fixtures = join(__dirname, '../../../../tests/unit/fixtures')
    server = createTlsServer({
      key: readFileSync(join(fixtures, 'test-key.pem')),
      cert: readFileSync(join(fixtures, 'test-cert.pem')),
    })
    await listen()
    await start(command, ['-l', 'mqtts'])
    await waitFor(() => child!.exitCode !== null)
    expect(child!.exitCode).toBe(1)
    expect(output).toMatch(/self.signed certificate/i)
    expect(output).not.toContain('Reconnecting')
  })

  it('terminates after retry exhaustion even with an unacknowledged QoS 1 publish', async () => {
    acknowledgePublications = false
    await start('pub', ['-q', '1', '-im', '20', '-L', '1'], 50, 2)
    await waitFor(() => publications.length === 1)
    await stopBroker()
    await waitFor(() => child!.exitCode !== null)
    expect(child!.exitCode).toBe(1)
    expect(output.match(/Reconnecting/g)).toHaveLength(2)
  })
})
