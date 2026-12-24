import assert from 'node:assert/strict'
import test from 'node:test'
import { broker, knownNode, run } from '../harness'

test('bench pub preserves every QoS 0 payload after a large CONNACK', async (t) => {
  const { args, packets, waitForDisconnects } = await broker(t, 5, (p, peer) => {
    if (p.cmd === 'connect') {
      // Larger than the initial receive buffer of a benchmark publisher.
      peer.send({
        cmd: 'connack',
        sessionPresent: false,
        reasonCode: 0,
        properties: { userProperties: { info: 'a'.repeat(8192) } },
      })
    }
  })
  const body = 'mqttx'.repeat(512)
  const cli = run(t, [
    'bench',
    'pub',
    ...args,
    '-c',
    '2',
    '-i',
    '0',
    '-q',
    '0',
    '-t',
    'shared/%i',
    '-m',
    body,
    '-up',
    'source: bench',
    '-im',
    '1',
    '-L',
    '37',
    '--max-inflight',
    '16',
  ])
  assert.equal((await cli.exit()).code, 0, cli.output())
  assert.equal(await waitForDisconnects(), 2)
  const sent = packets.filter((p) => p.cmd === 'publish')
  assert.equal(sent.length, 37)
  for (const packet of sent) {
    assert.equal(packet.qos, 0)
    assert.equal(packet.payload.toString(), body)
    assert.equal(packet.properties?.userProperties?.source, 'bench')
  }
})

test('bench pub enforces a global -L and per-connection inflight limit', async (t) => {
  const counts = new Map<number, number>()
  let peak = 0
  const { args, packets } = await broker(t, 5, (p, peer) => {
    if (p.cmd === 'connect') peer.accept()
    if (p.cmd === 'publish') {
      const count = (counts.get(peer.connection) ?? 0) + 1
      peak = Math.max(peak, count)
      counts.set(peer.connection, count)
      setTimeout(() => {
        counts.set(peer.connection, counts.get(peer.connection)! - 1)
        peer.send({ cmd: 'puback', messageId: p.messageId })
      }, 35)
    }
  })
  const cli = run(t, [
    'bench',
    'pub',
    ...args,
    '-t',
    'many/%i',
    '-c',
    '3',
    '-i',
    '0',
    '-q',
    '1',
    '-im',
    '1',
    '-L',
    '17',
    '--max-inflight',
    '2',
  ])
  assert.equal((await cli.exit()).code, 0, cli.output())
  assert.equal(packets.filter((p) => p.cmd === 'publish').length, 17)
  assert.ok(peak > 0 && peak <= 2)
  assert.deepEqual([...counts.values()], [0, 0, 0])
})

test('bench pub counts a rejected PUBACK exactly once and fails at the limit', async (t) => {
  let count = 0
  const { args } = await broker(t, 5, (p, peer) => {
    if (p.cmd === 'connect') peer.accept()
    if (p.cmd === 'publish') {
      peer.send({ cmd: 'puback', messageId: p.messageId, reasonCode: ++count === 2 ? 0x87 : 0 })
    }
  })
  const cli = run(t, ['bench', 'pub', ...args, '-c', '1', '-q', '1', '-t', 'shared/ack', '-im', '5', '-L', '4'])
  assert.equal((await cli.exit()).code, 1, cli.output())
  assert.equal(count, 4)
  assert.match(cli.output(), /failed: 1|1 of 4 messages failed/i)
})

for (const limit of [0, 12]) {
  test('bench pub handles stdout closing before CONNACK, limit ' + limit, async (t) => {
    let accept: (() => void) | undefined
    const { args, packets } = await broker(t, 5, (p, peer) => {
      if (p.cmd === 'connect') accept = () => peer.accept()
      if (p.cmd === 'publish') peer.send({ cmd: 'puback', messageId: p.messageId })
    })
    const flags = ['-c', '1', '-q', '1', '-t', 'shared/pipe', '-im', '5', '-L', String(limit)]
    const pub = run(t, ['bench', 'pub', ...args, ...flags])
    await pub.waitFor(() => !!accept)
    await pub.closeStdout()
    assert.ok(accept)
    accept()
    const { code, stderr } = await pub.exit()
    const count = packets.filter((p) => p.cmd === 'publish').length
    if (knownNode(t, code === 1 && count === 0 && /write EPIPE/.test(stderr), 'EPIPE before the first publish')) return
    // Unlimited runs stop before sending. Bounded runs finish all submissions.
    assert.equal(count, limit, pub.output())
    assert.equal(code, 0, pub.output())
    assert.equal(packets.at(-1)?.cmd, 'disconnect')
  })
}

test('bench pub reports a rejected PUBACK even when stdout is closed', async (t) => {
  let reject: (() => void) | undefined
  const { args, packets } = await broker(t, 5, (p, peer) => {
    if (p.cmd === 'connect') peer.accept()
    if (p.cmd === 'publish') reject = () => peer.send({ cmd: 'puback', messageId: p.messageId, reasonCode: 0x87 })
  })
  const pub = run(t, ['bench', 'pub', ...args, '-c', '1', '-q', '1', '-t', 'shared/pipe', '-L', '1'])
  await pub.waitFor(() => !!reject)
  await pub.closeStdout()
  assert.ok(reject)
  reject()
  const { code, stderr } = await pub.exit()
  assert.equal(packets.filter((p) => p.cmd === 'publish').length, 1)
  assert.equal(code, 1, pub.output())
  assert.match(stderr, /not authorized/i)
  if (knownNode(t, /write EPIPE/.test(stderr), 'EPIPE after a rejected PUBACK')) return
  assert.doesNotMatch(stderr, /EPIPE|panicked/)
})

test('bench pub settles pending operations after a disconnect without reusing -L slots', async (t) => {
  let count = 0
  const { args } = await broker(t, 5, (p, peer) => {
    if (p.cmd === 'connect') peer.accept()
    if (p.cmd === 'publish') {
      count++
      if (count === 2) peer.socket.end()
      if (peer.connection > 1) peer.send({ cmd: 'puback', messageId: p.messageId })
    }
  })
  const cli = run(t, [
    'bench',
    'pub',
    ...args,
    '-c',
    '1',
    '-q',
    '1',
    '-t',
    'shared/disconnect',
    '-im',
    '5',
    '-rp',
    '30',
    '-L',
    '4',
    '--max-inflight',
    '2',
  ])
  const { code } = await cli.exit()
  if (knownNode(t, code === 0 && count === 6, 'two unconfirmed publications sent again after clean reconnect')) return
  assert.equal(count, 4, cli.output())
  assert.equal(code, 1, cli.output())
  assert.match(cli.output(), /unknown: 2/i)
})

test('bench conn counts a reconnected client once', async (t) => {
  let disconnect: (() => void) | undefined
  let interrupted: string | undefined
  const { args, packets } = await broker(t, 4, (p, peer) => {
    if (p.cmd !== 'connect') return
    if (peer.connection === 1) {
      interrupted = p.clientId
      disconnect = () => peer.socket.end()
    }
    peer.accept()
  })
  const conn = run(t, ['bench', 'conn', ...args, '-c', '2', '-i', '0', '-rp', '30', '-I', 'shared-%i'])
  await conn.waitFor((out) => out.includes('Created 2 connections'))
  assert.ok(disconnect)
  disconnect()
  await conn.waitFor((out) => /Reconnected/.test(out))
  if (process.platform !== 'win32') {
    conn.signal()
    assert.equal((await conn.exit()).code, 130, conn.output())
    assert.match(conn.output(), /Connected total: 2\/2/)
  }
  const connects = packets.filter((p) => p.cmd === 'connect')
  assert.equal(connects.length, 3)
  assert.equal(connects[2].clientId, interrupted)
})

// On Windows child.kill('SIGINT') terminates the process without sending console Ctrl+C.
const interruptOptions = { skip: process.platform === 'win32' && 'Requires a Unix signal' }
for (const command of ['conn', 'pub', 'sub']) {
  test('bench ' + command + ' reports partial progress on SIGINT during startup', interruptOptions, async (t) => {
    const { args, packets } = await broker(t, 5, (p, peer) => {
      // Hold the second CONNACK so interrupt handling is independent of timer resolution.
      if (p.cmd === 'connect' && peer.connection === 1) peer.accept()
      if (p.cmd === 'subscribe') peer.send({ cmd: 'suback', messageId: p.messageId, granted: [0] })
    })
    const topic = command === 'conn' ? [] : ['-t', 'shared/interrupt']
    const cli = run(t, ['bench', command, ...args, ...topic, '-c', '2', '-i', '0'])
    await cli.waitFor(
      (out) => packets.filter((p) => p.cmd === 'connect').length === 2 && out.includes('[1/2] - Connected'),
    )
    cli.signal()
    assert.equal((await cli.exit()).code, 130, cli.output())
    const summary =
      command === 'conn' ? 'Connected total: 1/2' : command === 'pub' ? 'Published total: 0' : 'Received total: 0'
    assert.equal(cli.output().split(summary).length, 2, cli.output())
    assert.equal(packets.filter((p) => p.cmd === 'publish').length, 0)
  })
}
