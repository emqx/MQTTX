import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { TestContext } from 'node:test'
import { broker, knownNode, nodeV1141, run, target } from '../harness'

function optionsPath(t: TestContext, name: string) {
  const dir = mkdtempSync(join(tmpdir(), 'mqttx-options-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return join(dir, name)
}

// MQTT.js 4 logs only the CONNECT command. MQTT.js 5 can dump the full
// packet to stderr. Reject any other disclosure, including a second copy.
function debugPassword(output: string, password: string) {
  const lines = output.split(/\r?\n/).filter((line) => line.includes('sentinel'))
  if (target === 'node' && !nodeV1141 && lines.length > 0) {
    assert.ok(/mqttjs:client _writePacket :: packet: \{\r?\n  cmd: 'connect',/.test(output))
    assert.equal(lines.length, 1)
    assert.ok(lines[0] === `  password: '${password}',`)
    return true
  }
  assert.equal(lines.length, 0, 'debug output disclosed a password')
  return false
}

test('pub loads a Node YAML section before topic validation and saves explicit overrides', async (t) => {
  const { args, packets } = await broker(t, 4, (packet, peer) => {
    if (packet.cmd === 'connect') peer.accept()
    if (packet.cmd === 'publish') peer.send({ cmd: 'puback', messageId: packet.messageId })
  })
  const source = optionsPath(t, 'options.yml')
  const dest = optionsPath(t, 'copy.json')
  writeFileSync(
    source,
    [
      'pub:',
      '  topic: shared/options',
      '  mqttVersion: 4',
      '  hostname: 127.0.0.1',
      '  port: ' + args[3],
      '  clientId: loaded-client',
      '  protocol: mqtt',
      '  clean: true',
      '  path: /mqtt',
      '  username: saved',
      '  password: from-file',
      '  qos: 0',
      '  message: old',
    ].join('\n'),
  )
  writeFileSync(dest, JSON.stringify({ simulate: { file: 'unrelated.js' }, pub: { stale: true } }))
  const pub = run(t, ['pub', '-lo', source, '-so', dest, '-q', '1', '-m', 'replacement'])
  assert.equal((await pub.exit()).code, 0, pub.output())
  const connect = packets.find((p) => p.cmd === 'connect')
  assert.equal(connect?.password?.toString(), 'from-file')
  const sent = packets.find((p) => p.cmd === 'publish')
  assert.equal(sent?.topic, 'shared/options')
  assert.equal(sent?.qos, 1)
  assert.equal(sent?.payload.toString(), 'replacement')
  const saved = JSON.parse(readFileSync(dest, 'utf8'))
  assert.equal(saved.pub.message, 'replacement')
  assert.equal(saved.pub.qos, 1)
  assert.equal(saved.pub.password, 'from-file')
  assert.equal(saved.pub.stale, undefined)
  assert.equal(saved.pub.loadOptions, undefined)
  assert.equal(saved.pub.saveOptions, undefined)
  assert.deepEqual(saved.simulate, { file: 'unrelated.js' })
})

test('saved options carry active credentials but never inherit them across brokers', async (t) => {
  const first = await broker(t, 5, (packet, peer) => {
    if (packet.cmd === 'connect') peer.accept()
  })
  const second = await broker(t, 5, (packet, peer) => {
    if (packet.cmd === 'connect') peer.accept()
  })
  const profile = [
    '[mqtt]',
    'host = 127.0.0.1',
    'port = ' + first.args[3],
    'max_reconnect_times = 0',
    'username = tester',
    'password = "sentinel#;secret"',
  ].join('\n')
  const file = optionsPath(t, 'active.json')
  const pub = run(t, ['pub', '-t', 'test/options', '-so', file, '--debug'], profile)
  const result = await pub.exit()
  assert.equal(result.code, 0)
  assert.doesNotMatch(result.stdout, /sentinel/)
  assert.match(result.stderr, target === 'rust' ? /\[debug\] CONNACK/ : /mqttjs:client _handleConnack/)
  const leaked = debugPassword(result.stderr, 'sentinel#;secret')
  const saved = JSON.parse(readFileSync(file, 'utf8')).pub
  assert.equal(saved.username, 'tester')
  assert.equal(saved.password, 'sentinel#;secret')
  if (target === 'rust' && process.platform !== 'win32') assert.equal(statSync(file).mode & 0o077, 0)
  const firstConnect = first.packets.find((p) => p.cmd === 'connect')
  assert.equal(firstConnect?.password?.toString(), saved.password)
  assert.equal(firstConnect?.clientId, saved.clientId)
  for (const flags of [
    ['-lo', file],
    ['-t', 'test/config'],
  ]) {
    const other = run(t, ['pub', ...second.args, ...flags], profile)
    assert.equal((await other.exit()).code, 0, other.output())
    assert.doesNotMatch(other.output(), /sentinel/)
  }
  // A file selecting another broker must not receive the profile's credentials
  // even when the command line has no explicit connection flags.
  const pubOptions = {
    topic: 'other',
    message: 'replay',
    hostname: '127.0.0.1',
    port: Number(second.args[3]),
    mqttVersion: 5,
    protocol: 'mqtt',
  }
  writeFileSync(file, JSON.stringify({ pub: pubOptions }))
  const replay = run(t, ['pub', '-lo', file], profile)
  assert.equal((await replay.exit()).code, 0, replay.output())
  assert.doesNotMatch(replay.output(), /sentinel/)
  const connects = second.packets.filter((p) => p.cmd === 'connect')
  assert.deepEqual(
    second.packets.filter((p) => p.cmd === 'publish').map((p) => p.topic),
    ['test/options', 'test/config', 'other'],
  )
  assert.equal(connects.length, 3)
  assert.equal(connects[2].username, undefined)
  assert.equal(connects[2].password, undefined)
  const switched = connects.slice(0, 2)
  const reused = switched.every((p) => p.username === 'tester' && p.password?.toString() === saved.password)
  if (
    knownNode(
      t,
      reused && saved.maximumReconnectTimes === 10,
      'both options and profile forward credentials when switching brokers, zero retries becomes ten' +
        (leaked ? ', debug logs the password' : ''),
    )
  )
    return
  assert.equal(leaked, false)
  assert.equal(saved.maximumReconnectTimes, 0)
  for (const connect of switched) {
    assert.equal(connect.username, undefined)
    assert.equal(connect.password, undefined)
  }
})

test('timestamped diagnostics never enter clean JSON output', async (t) => {
  const { args } = await broker(t, 5, (packet, peer) => {
    if (packet.cmd === 'connect') peer.accept()
    if (packet.cmd === 'subscribe') {
      peer.send({ cmd: 'suback', messageId: packet.messageId, granted: [0] })
      peer.send({ cmd: 'publish', topic: 'test/log', payload: 'message', qos: 0, dup: false, retain: false })
    }
  })
  const file = optionsPath(t, 'sub.yaml')
  const sub = run(
    t,
    [
      'sub',
      ...args,
      '-t',
      'test/#',
      '--output-mode',
      'clean',
      '--debug',
      '-so',
      file,
      '-u',
      'tester',
      '-P',
      'sentinel',
    ],
    '[default]\noutput = log\n',
  )
  const ack =
    target === 'rust'
      ? /\[\d{4}-\d\d-\d\d\] \[\d\d:\d\d:\d\d\] \[debug\] SUBACK/
      : /mqttjs:client _handleAck :: packet type suback/
  await sub.waitFor((out) => sub.stdout.trimEnd().endsWith('}') && ack.test(out))
  assert.doesNotMatch(sub.stdout, /sentinel/)
  const leaked = debugPassword(sub.output(), 'sentinel')
  const header = sub.stdout.match(/^\[[^\]\r\n]+\] \[[^\]\r\n]+\] › ✔ +Configurations saved to ([^\r\n]+)\r?\n/)
  if (header) assert.equal(header[1], file)
  const message = JSON.parse(sub.stdout.slice(header?.[0].length ?? 0))
  assert.equal(message.topic, 'test/log')
  assert.equal(message.payload, 'message')
  if (
    knownNode(
      t,
      !!header,
      'output=log writes a save notice before clean JSON' + (leaked ? ' and debug logs the password' : ''),
    )
  )
    return
  assert.equal(header, null)
  assert.equal(leaked, false)
})

test('changing username never reuses a file password and colon-separated values survive replay', async (t) => {
  const { args, packets } = await broker(t, 5, (p, peer) => {
    if (p.cmd === 'connect') peer.accept()
  })
  const file = optionsPath(t, 'identity.yaml')
  const saved = optionsPath(t, 'updated.json')
  writeFileSync(
    file,
    [
      'pub:',
      '  hostname: 127.0.0.1',
      '  port: ' + args[3],
      '  topic: options',
      '  protocol: mqtt',
      '  mqttVersion: 5',
      '  message: hello',
      '  username: alice',
      '  password: previous-sentinel',
      '  userProperties:',
      '    label: "key: value: end"',
    ].join('\n'),
  )
  const passwords: (string | undefined)[] = []
  for (const flags of [[], ['-P', 'replacement-sentinel']]) {
    const cli = run(t, ['pub', '-lo', file, '-so', saved, '-u', 'bob', ...flags])
    assert.equal((await cli.exit()).code, 0, cli.output())
    assert.doesNotMatch(cli.output(), /sentinel/)
    const data = JSON.parse(readFileSync(saved, 'utf8')).pub
    assert.equal(data.username, 'bob')
    passwords.push(data.password)
    assert.equal(data.userProperties.label, 'key: value: end')
  }
  const connections = packets.filter((p) => p.cmd === 'connect')
  assert.deepEqual(
    connections.map((p) => p.username),
    ['bob', 'bob'],
  )
  assert.deepEqual(
    connections.map((p) => p.password?.toString()),
    passwords,
  )
  assert.equal(passwords[1], 'replacement-sentinel')
  assert.deepEqual(
    packets.filter((p) => p.cmd === 'publish').map((p) => p.properties?.userProperties?.label),
    ['key: value: end', 'key: value: end'],
  )
  if (knownNode(t, passwords[0] === 'previous-sentinel', 'changing username saves and sends the previous password'))
    return
  assert.equal(passwords[0], undefined)
})

test('a partial options file cannot forward credentials to a profile-selected endpoint', async (t) => {
  const { args, packets } = await broker(t, 5, (packet, peer) => {
    if (packet.cmd === 'connect') peer.accept()
  })
  const file = optionsPath(t, 'partial.json')
  const pub = {
    topic: 'partial',
    message: 'replay',
    hostname: '127.0.0.1',
    port: Number(args[3]),
    mqttVersion: 5,
    username: 'stored',
    password: 'partial-sentinel',
  }
  writeFileSync(file, JSON.stringify({ pub }))
  const child = run(t, ['pub', '-lo', file], '[mqtt]\nprotocol = mqtt\n')
  assert.equal((await child.exit()).code, 0, child.output())
  assert.doesNotMatch(child.output(), /sentinel/)
  const connections = packets.filter((p) => p.cmd === 'connect')
  assert.equal(connections.length, 1)
  assert.deepEqual(
    packets.filter((p) => p.cmd === 'publish').map((p) => p.topic),
    ['partial'],
  )
  const { username, password } = connections[0]
  if (
    knownNode(
      t,
      username === pub.username && password?.toString() === pub.password,
      'a partial endpoint reuses the saved credentials',
    )
  )
    return
  assert.equal(username, undefined)
  assert.equal(password, undefined)
})

test('explicit connection options take precedence over invalid numeric INI defaults', async (t) => {
  const { args, packets } = await broker(t, 5, (p, peer) => {
    if (p.cmd === 'connect') peer.accept()
  })
  const profile = '[mqtt]\nport = bad\nmax_reconnect_times = bad\n'
  const cli = run(t, ['pub', ...args, '-t', 'override', '--maximum-reconnect-times', '1'], profile)
  assert.equal((await cli.exit()).code, 0, cli.output())
  assert.deepEqual(
    packets.filter((p) => p.cmd === 'publish').map((p) => p.topic),
    ['override'],
  )
})
