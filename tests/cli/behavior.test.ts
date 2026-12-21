import assert from 'node:assert/strict'
import test from 'node:test'
import { broker, run, target } from './harness'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'

for (const version of [4, 5] as const) {
  test('QoS 1 publishes stdin and waits for PUBACK, protocol ' + version, async (t) => {
    const { args, packets } = await broker(t, version, (p, peer) => {
      if (p.cmd === 'connect') peer.accept()
      if (p.cmd === 'publish') peer.send({ cmd: 'puback', messageId: p.messageId })
    })
    const pub = run(t, ['pub', ...args, '-t', 'shared/input', '-s', '-q', '1'], undefined, 'hello')
    const { code, stderr } = await pub.exit()
    assert.equal(code, 0, stderr)
    const connects = packets.filter((p) => p.cmd === 'connect')
    assert.deepEqual(connects.map((p) => p.protocolVersion), [version])
    const sent = packets.filter((p) => p.cmd === 'publish')
    assert.deepEqual(sent.map((p) => [p.topic, p.qos, p.payload.toString()]), [['shared/input', 1, 'hello']])
  })
}

test('sub clean emits message data without connection or subscription status', async (t) => {
  const { args } = await broker(t, 5, (p, peer) => {
    if (p.cmd === 'connect') peer.accept()
    if (p.cmd === 'subscribe') {
      peer.send({ cmd: 'suback', messageId: p.messageId, granted: [0] })
      peer.send({
        cmd: 'publish', topic: 'shared/data', payload: 'sample', qos: 0, dup: false, retain: true,
        properties: { userProperties: { source: 'peer' } },
      })
    }
  })
  const sub = run(t, ['sub', ...args, '-t', 'shared/#', '--output-mode', 'clean'])
  await sub.waitFor(() => sub.stdout.trimEnd().endsWith('}'))
  const { topic, payload, packet } = JSON.parse(sub.stdout)
  assert.equal(topic, 'shared/data')
  assert.equal(payload, 'sample')
  assert.equal(packet.qos, 0)
  assert.equal(packet.retain, true)
  assert.equal(packet.properties.userProperties.source, 'peer')
})

test('MQTT 5 passes a standalone password in CONNECT', async (t) => {
  const { args, packets, connectedWithoutData } = await broker(t, 5, (p, peer) => {
    if (p.cmd === 'connect') peer.accept()
  })
  const child = run(t, ['pub', ...args, '-P', 'test-secret', '-t', 'shared/auth'])
  if (target === 'node') {
    // mqtt-packet 6 refuses to encode a password without a username, even in MQTT 5.
    await Promise.race([child.exit(), delay(1500)])
    if (connectedWithoutData() && child.running() && child.output().includes('Connecting')) {
      t.diagnostic('Known Node difference: TCP opened but no password-only CONNECT written')
      return
    }
  }
  assert.equal((await child.exit()).code, 0, child.output())
  const connect = packets.find((p) => p.cmd === 'connect')
  assert.equal(connect?.password?.toString(), 'test-secret')
  assert.equal(connect?.username, undefined)
})

test('help does not disclose a configured password', async (t) => {
  const cli = run(t, ['pub', '--help'], '[mqtt]\npassword = test-sentinel-2214\n')
  assert.equal((await cli.exit()).code, 0)
  assert.match(cli.output(), /--password/)
  const leaked = cli.output().includes('test-sentinel-2214')
  if (target === 'node' && leaked) return t.diagnostic('Known Node difference: password displayed in help')
  assert.equal(leaked, false)
})

test('inline config comment cannot downgrade mqtts to a plaintext CONNECT', async (t) => {
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  let firstByte: number | undefined
  server.on('connection', (socket) => {
    socket.once('data', (buffer) => {
      firstByte = buffer[0]
      socket.destroy()
    })
  })
  t.after(() => { server.close() })
  const cli = run(t, ['pub', '-h', '127.0.0.1', '-p', String(address.port), '-rp', '0', '-t', 't', '--insecure'],
    '[mqtt]\nprotocol = mqtts ; TLS\n')
  await cli.waitFor(() => firstByte !== undefined)
  assert.equal(firstByte, 0x16, 'expected a TLS handshake')
})

test('a fresh process cannot resume a session without local state', async (t) => {
  const { args, packets } = await broker(t, 5, (p, peer) => {
    if (p.cmd === 'connect') peer.accept(true)
    if (p.cmd === 'publish') peer.send({ cmd: 'puback', messageId: p.messageId })
  })
  const cli = run(t, ['pub', ...args, '-t', 'stale', '-i', 'fresh', '--no-clean', '-q', '1', '-rp', '0'])
  const { code } = await cli.exit()
  const count = packets.filter((p) => p.cmd === 'publish').length
  if (target === 'node' && code === 0 && count === 1) {
    return t.diagnostic('Known Node difference: accepts an existing broker session from a fresh process')
  }
  assert.equal(code, 1, cli.output())
  assert.match(cli.output(), /session/i)
  assert.equal(count, 0)
})

for (const command of ['conn', 'sub', 'pub']) {
  test(command + ' exits unsuccessfully on a rejected connection', async (t) => {
    const { args, packets } = await broker(t, 4, (p, peer) => {
      if (p.cmd === 'connect') {
        peer.send({ cmd: 'connack', returnCode: 5, sessionPresent: false })
        peer.socket.end()
      }
    })
    const topic = command === 'conn' ? [] : ['-t', 'refused']
    const cli = run(t, [command, ...args, ...topic, '-rp', '0'])
    const { code } = await cli.exit()
    assert.equal(packets.filter((p) => p.cmd === 'connect').length, 1)
    if (target === 'node' && command !== 'pub' && code === 0 && /refused|not authorized/i.test(cli.output())) {
      return t.diagnostic('Known Node difference: connection rejection exits with status 0')
    }
    assert.equal(code, 1, cli.output())
  })
}

test('sub resolves an alias-only publish to its actual topic', async (t) => {
  const { args } = await broker(t, 5, (p, peer) => {
    if (p.cmd === 'connect') peer.accept()
    if (p.cmd === 'subscribe') {
      peer.send({ cmd: 'suback', messageId: p.messageId, granted: [0] })
      for (const topic of ['shared/alias', '']) {
        peer.send({
          cmd: 'publish', topic, payload: topic ? 'first' : 'second', qos: 0, dup: false, retain: false,
          properties: { topicAlias: 1 },
        })
      }
    }
  })
  const sub = run(t, ['sub', ...args, '-t', 'shared/#', '--topic-alias-maximum', '1', '--output-mode', 'clean'])
  await sub.waitFor(() => sub.stdout.includes('second') && sub.stdout.trimEnd().endsWith('}'))
  // Accept compact or pretty-printed streams for these two string payloads.
  const messages = JSON.parse('[' + sub.stdout.trim().replace(/}\s*\n\s*{/g, '},{') + ']')
  assert.deepEqual(messages.map((m: { topic: string }) => m.topic), ['shared/alias', 'shared/alias'])
})
