import assert from 'node:assert/strict'
import { once } from 'node:events'
import type { Socket } from 'node:net'
import test from 'node:test'
import { broker, run, target } from './harness'
import './behavior.test'

assert.equal(target, 'rust')
assert.ok(process.env.MQTTX_BIN, 'Point MQTTX_BIN at the staged executable')
assert.ok(process.env.MQTTX_VERSION, 'Set MQTTX_VERSION to the expected crate version')

test('the staged executable reports the expected version and exposes all six commands', async (t) => {
  for (const flag of ['-v', '--version']) {
    const { code, stdout, stderr } = await run(t, [flag]).exit()
    assert.equal(code, 0, stderr)
    assert.equal(stdout.split(/\r?\n/)[0], process.env.MQTTX_VERSION)
  }
  for (const prefix of [[], ['bench']]) {
    for (const command of ['conn', 'pub', 'sub']) {
      const { code, stdout, stderr } = await run(t, [...prefix, command, '--help']).exit()
      assert.equal(code, 0, stderr)
      assert.ok(stdout.includes(['mqttx', ...prefix, command].join(' ')), stdout)
    }
  }
})

for (const qos of [0, 1, 2]) {
  test('packaged bench pub sends exactly the global limit at QoS ' + qos, async (t) => {
    const peers = new Set<Socket>()
    const { args, packets } = await broker(t, 5, (p, peer) => {
      if (p.cmd === 'connect') {
        peers.add(peer.socket)
        peer.accept()
      }
      if (p.cmd === 'publish' && p.qos > 0) {
        peer.send({ cmd: p.qos === 1 ? 'puback' : 'pubrec', messageId: p.messageId })
      }
      if (p.cmd === 'pubrel') peer.send({ cmd: 'pubcomp', messageId: p.messageId })
    })
    // Choose a limit that does not divide evenly across the publishers.
    const limit = 101
    const pub = run(t, [
      'bench',
      'pub',
      ...args,
      '-c',
      '4',
      '-i',
      '0',
      '-t',
      'package/%i',
      '-q',
      String(qos),
      '-im',
      '0.5',
      '-L',
      String(limit),
    ])
    assert.equal((await pub.exit()).code, 0, pub.output())
    // The child can exit before the peer reads the last QoS 0 packets.
    // Drain every stream so an extra PUBLISH also fails the count below.
    assert.equal(peers.size, 4)
    const signal = AbortSignal.timeout(3000)
    await Promise.all([...peers].filter((s) => !s.readableEnded).map((s) => once(s, 'end', { signal })))
    assert.equal(packets.filter((p) => p.cmd === 'connect').length, 4)
    const sent = packets.filter((p) => p.cmd === 'publish')
    assert.equal(sent.length, limit)
    assert.ok(sent.every((p) => p.qos === qos))
    assert.equal(packets.filter((p) => p.cmd === 'pubrel').length, qos === 2 ? limit : 0)
  })
}
