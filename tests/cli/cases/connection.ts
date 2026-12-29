import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { broker, knownNode, nodeV1141, run, target } from '../harness'

test('pub displays escaped MQTT 5 response information only when requested', async (t) => {
  const { args, packets } = await broker(t, 5, (p, peer) => {
    if (p.cmd !== 'connect') return
    const properties = { topicAliasMaximum: 1, responseInformation: 'reply/"one"\u2028tail' }
    peer.send({ cmd: 'connack', reasonCode: 0, sessionPresent: false, properties })
  })
  for (const requested of [true, false]) {
    const flags = requested ? ['--req-response-info'] : []
    const cli = run(t, ['pub', ...args, '-t', 'shared/response', ...flags])
    const { code, stdout, stderr } = await cli.exit()
    assert.equal(code, 0, cli.output())
    assert.doesNotMatch(stdout, /Response Information/)
    assert.deepEqual(
      stderr.match(/Response Information:.*/g) ?? [],
      requested ? ['Response Information: "reply/\\"one\\"\\u2028tail"'] : [],
    )
  }
  const connects = packets.filter((p) => p.cmd === 'connect')
  assert.deepEqual(
    connects.map((p) => !!p.properties?.requestResponseInformation),
    [true, false],
  )
})

test('MQTT 5 passes a standalone password in CONNECT', async (t) => {
  const { args, packets, waitForDisconnects, connectedWithoutData } = await broker(t, 5, (p, peer) => {
    if (p.cmd === 'connect') peer.accept()
  })
  const child = run(t, ['pub', ...args, '-P', 'test-secret', '-t', 'shared/auth'])
  if (nodeV1141) {
    // At the tag TCP opens, but mqtt-packet writes no CONNECT. Check that
    // exact state instead of treating a process timeout as a known issue.
    await child.waitFor((out) => connectedWithoutData() && out.includes('Connecting'))
    await Promise.race([child.exit(), delay(1000)])
    assert.doesNotMatch(child.output(), /test-secret|Reconnecting/)
    if (knownNode(t, connectedWithoutData() && child.running(), 'v1.14.1 opens TCP without writing CONNECT')) return
  }
  const { code } = await child.exit()
  if (target === 'node' && code === 1) {
    assert.equal(await waitForDisconnects(), 0)
    assert.doesNotMatch(child.output(), /test-secret|Reconnecting/)
    if (
      knownNode(
        t,
        /requires a username when a password is provided/i.test(child.output()),
        'password-only CONNECT is unsupported',
      )
    )
      return
  }
  assert.equal(code, 0, child.output())
  const connect = packets.find((p) => p.cmd === 'connect')
  assert.equal(connect?.password?.toString(), 'test-secret')
  assert.equal(connect?.username, undefined)
})

test('help does not disclose a configured password', async (t) => {
  const cli = run(t, ['pub', '--help'], '[mqtt]\npassword = test-sentinel-2214\n')
  assert.equal((await cli.exit()).code, 0)
  assert.match(cli.output(), /--password/)
  const leaked = cli.output().includes('test-sentinel-2214')
  if (knownNode(t, leaked, 'password displayed in help')) return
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
  t.after(() => {
    server.close()
  })
  const cli = run(
    t,
    ['pub', '-h', '127.0.0.1', '-p', String(address.port), '-rp', '0', '-t', 't', '--insecure'],
    '[mqtt]\nprotocol = mqtts ; TLS\n',
  )
  await cli.waitFor(() => firstByte !== undefined)
  assert.equal(firstByte, 0x16, 'expected a TLS handshake')
})

test('an invalid configured protocol cannot fall back to plaintext', async (t) => {
  const { args, packets } = await broker(t, 5, (p, peer) => {
    if (p.cmd === 'connect') peer.accept()
  })
  const cli = run(t, ['pub', ...args, '-t', 'shared/config', '-rp', '0'], '[mqtt]\nprotocol = mqtts-typo\n')
  const { code } = await cli.exit()
  const sent = packets.map((p) => p.cmd)
  if (
    knownNode(
      t,
      code === 0 && /Invalid protocol/.test(cli.output()) && sent[0] === 'connect' && sent[1] === 'publish',
      'invalid protocol uses default plaintext transport',
    )
  )
    return
  assert.equal(code, 1, cli.output())
  assert.match(cli.output(), /protocol/i)
  assert.deepEqual(sent, [])
})

test('a fresh process cannot resume a session without local state', async (t) => {
  const { args, packets } = await broker(t, 5, (p, peer) => {
    if (p.cmd === 'connect') peer.accept(true)
    if (p.cmd === 'publish') peer.send({ cmd: 'puback', messageId: p.messageId })
  })
  const cli = run(t, ['pub', ...args, '-t', 'stale', '-i', 'fresh', '--no-clean', '-q', '1', '-rp', '0'])
  const { code } = await cli.exit()
  const count = packets.filter((p) => p.cmd === 'publish').length
  if (knownNode(t, code === 0 && count === 1, 'accepts an existing broker session from a fresh process')) return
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
    if (
      command !== 'pub' &&
      knownNode(
        t,
        code === 0 && /refused|not authorized/i.test(cli.output()),
        'connection rejection exits with status 0',
      )
    )
      return
    assert.equal(code, 1, cli.output())
  })
}

for (const seconds of [0, 2]) {
  test('MQTT 5 CONNECT carries the requested keepalive: ' + seconds, async (t) => {
    const { args, packets } = await broker(t, 5, (p, peer) => {
      if (p.cmd === 'connect') peer.accept()
    })
    const cli = run(t, ['pub', ...args, '-t', 'shared/keepalive', '-k', String(seconds)])
    assert.equal((await cli.exit()).code, 0, cli.output())
    const connect = packets.find((p) => p.cmd === 'connect')
    assert.equal(connect?.cmd === 'connect' && connect.keepalive, seconds)
  })
}
