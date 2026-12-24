import assert from 'node:assert/strict'
import test from 'node:test'
import { broker, run, target } from '../harness'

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
