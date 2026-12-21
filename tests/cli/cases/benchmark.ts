import assert from 'node:assert/strict'
import test from 'node:test'
import { broker, knownNode, run } from '../harness'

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
  conn.signal()
  assert.equal((await conn.exit()).code, 130, conn.output())
  assert.match(conn.output(), /Connected total: 2\/2/)
  const connects = packets.filter((p) => p.cmd === 'connect')
  assert.equal(connects.length, 3)
  assert.equal(connects[2].clientId, interrupted)
})

for (const command of ['conn', 'pub', 'sub']) {
  test('bench ' + command + ' reports partial progress on SIGINT during startup', async (t) => {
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
