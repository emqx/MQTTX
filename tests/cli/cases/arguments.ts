import assert from 'node:assert/strict'
import test from 'node:test'
import { broker, knownNode, nodeV1141, run, target } from '../harness'

test('script aliases preserve CONNECT properties and message arguments that look like flags', async (t) => {
  const { args, packets } = await broker(t, 5, (p, peer) => {
    if (p.cmd === 'connect') peer.accept()
  })
  const cli = run(t, [
    'pub',
    ...args,
    '-t',
    'shared/aliases',
    '-m',
    '-im',
    '-se',
    '60',
    '-up',
    'source: cli',
    '-Cup',
    'device: sensor',
    '-Wt',
    'gone',
    '-Wm',
    'offline',
    '-Wq',
    '1',
    '-Wr',
  ])
  assert.equal((await cli.exit()).code, 0, cli.output())
  const connect = packets.find((p) => p.cmd === 'connect')
  const publish = packets.find((p) => p.cmd === 'publish')
  assert.equal(connect?.properties?.sessionExpiryInterval, 60)
  assert.equal(connect?.properties?.userProperties?.device, 'sensor')
  assert.equal(connect?.will?.topic, 'gone')
  assert.equal(connect?.will?.payload.toString(), 'offline')
  assert.equal(connect?.will?.qos, 1)
  assert.equal(connect?.will?.retain, true)
  assert.equal(publish?.properties?.userProperties?.source, 'cli')
  assert.equal(publish?.payload.toString(), '-im')
})

for (const args of [
  ['pub', '-t', 'test', '-q', '3'],
  ['bench', 'conn', '-c', '0'],
]) {
  test('invalid arguments fail before connecting: ' + args.join(' '), async (t) => {
    const cli = run(t, args)
    assert.equal((await cli.exit()).code, 1, cli.output())
  })
}

test('Rust preview gives a Node hint for unsupported features', { skip: target !== 'rust' }, async (t) => {
  for (const args of [
    ['simulate'],
    ['conn', '-l', 'ws'],
    ['conn', '-V', '3.1'],
    ['pub', '-t', 'x', '-b'],
    ['bench', 'pub', '-t', 'x', '--file-read', 'messages.txt', '--split'],
    ['sub', '-t', 'x', '--file-save', 'data.bin'],
    ['sub', '-t', 'x', '--protobuf-path', 'data.proto'],
    ['conn', '-am', 'SCRAM-SHA-256'],
  ]) {
    const cli = run(t, args)
    assert.equal((await cli.exit()).code, 2, cli.output())
    assert.match(cli.output(), /npx mqttx-cli/)
  }
})

test('MQTT 5 --no-clean requests session recovery with the edition default expiry', async (t) => {
  const { args, packets } = await broker(t, 5, (p, peer) => {
    if (p.cmd === 'connect') peer.accept()
  })
  const pub = run(t, ['pub', ...args, '-i', 'session-defaults', '--no-clean', '-t', 'shared/defaults'])
  assert.equal((await pub.exit()).code, 0, pub.output())
  const connect = packets.find((p) => p.cmd === 'connect')
  assert.equal(connect?.clean, false)
  assert.equal(connect.properties?.sessionExpiryInterval ?? 0, target === 'rust' ? 0 : 0xffffffff)
})

test('initial QoS 0 PUBLISH cannot carry DUP or a Subscription Identifier', async (t) => {
  let invalid = 0
  for (const cmd of [['pub'], ['bench', 'pub', '-c', '1', '-L', '1', '-im', '2']]) {
    for (const flags of [['-d'], ['--dup'], ['-si', '2'], ['--subscription-identifier=2']]) {
      const { args, packets, waitForDisconnects } = await broker(t, 5, (p, peer) => {
        if (p.cmd === 'connect') peer.accept()
      })
      const dup = flags[0] === '-d' || flags[0] === '--dup'
      const cli = run(t, [...cmd, ...args, '-t', 'test', '-m', 'item', '-rp', '0', ...flags])
      const { code } = await cli.exit()
      if (target === 'rust') {
        assert.equal(code, 1, cli.output())
        assert.match(cli.output(), dup ? /DUP/ : /subscription-identifier/)
        assert.doesNotMatch(cli.output(), /npx|Connecting/)
        assert.equal(await waitForDisconnects(), 0)
        continue
      }
      assert.equal(await waitForDisconnects(), 1)
      const sent = packets.filter((p) => p.cmd === 'publish')
      if (!nodeV1141 && !dup) {
        assert.equal(code, 1, cli.output())
        assert.match(cli.output(), /must not send a Subscription Identifier/)
        assert.equal(sent.length, 0)
        continue
      }
      assert.equal(code, 0, cli.output())
      assert.equal(sent.length, 1)
      const [message] = sent
      assert.deepEqual([message.topic, message.qos, message.payload.toString()], ['test', 0, 'item'])
      assert.equal(message.dup, nodeV1141 && dup)
      assert.equal(message.properties?.subscriptionIdentifier, nodeV1141 && !dup ? 2 : undefined)
      if (message.dup || message.properties?.subscriptionIdentifier) invalid++
    }
  }
  if (knownNode(t, invalid === 8, 'v1.14.1 sends DUP or a Subscription Identifier on initial QoS 0 PUBLISH')) return
  assert.equal(invalid, 0)
})
