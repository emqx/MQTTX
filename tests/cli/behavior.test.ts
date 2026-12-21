import assert from 'node:assert/strict'
import test from 'node:test'
import { broker, run } from './harness'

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
