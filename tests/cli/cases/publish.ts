import assert from 'node:assert/strict'
import type { Socket } from 'node:net'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { broker, knownNode, run, target } from '../harness'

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
    assert.deepEqual(
      connects.map((p) => p.protocolVersion),
      [version],
    )
    const sent = packets.filter((p) => p.cmd === 'publish')
    assert.deepEqual(
      sent.map((p) => [p.topic, p.qos, p.payload.toString()]),
      [['shared/input', 1, 'hello']],
    )
  })
}

for (const scenario of ['confirmed', 'resume', 'lost', 'disabled', 'v311'] as const) {
  test('pub QoS 1 disconnect: ' + scenario, async (t) => {
    const version = scenario === 'v311' ? 4 : 5
    const { args, packets } = await broker(t, version, (p, peer) => {
      if (p.cmd === 'connect') peer.accept(peer.connection > 1 && scenario === 'resume')
      if (p.cmd === 'publish') {
        if (scenario === 'confirmed' || peer.connection > 1) peer.send({ cmd: 'puback', messageId: p.messageId })
        if (peer.connection === 1) peer.socket.end()
      }
    })
    const cli = run(t, [
      'pub',
      ...args,
      '-i',
      'test-pub',
      '-t',
      'shared/receipt',
      '-q',
      '1',
      '--no-clean',
      '-rp',
      scenario === 'disabled' ? '0' : '30',
      '--maximum-reconnect-times',
      '1',
      ...(version === 5 ? ['--session-expiry-interval', '60'] : []),
    ])
    const { code } = await cli.exit()
    const sent = packets.filter((p) => p.cmd === 'publish')
    const connects = packets.filter((p) => p.cmd === 'connect')
    const resume = scenario === 'resume' || scenario === 'v311'
    assert.ok(sent.length > 0)
    assert.equal(sent[0].dup, false)
    assert.equal(connects.length, ['confirmed', 'disabled'].includes(scenario) ? 1 : 2, cli.output())
    if (sent.length === 2) {
      assert.equal(sent[1].messageId, sent[0].messageId)
      assert.equal(sent[1].topic, sent[0].topic)
      assert.equal(sent[1].payload.toString(), sent[0].payload.toString())
    }
    if (
      scenario === 'lost' &&
      knownNode(t, sent.length === 2 && !sent[1].dup && code === 0, 'sends again after MQTT 5 session loss')
    )
      return
    assert.equal(sent.length, resume ? 2 : 1)
    if (resume && knownNode(t, !sent[1].dup && code === 0, 'resumed PUBLISH lacks DUP')) return
    if (resume) assert.equal(sent[1].dup, true)
    if (scenario === 'lost' || scenario === 'disabled') {
      assert.equal(code, 1, cli.output())
      if (
        scenario === 'disabled' &&
        knownNode(t, !/outcome unknown/i.test(cli.output()), 'does not distinguish an unknown outcome')
      )
        return
      assert.match(cli.output(), /outcome unknown/i)
    } else {
      assert.equal(code, 0, cli.output())
    }
  })
}

for (const qos of [1, 2]) {
  test('pub with a clean session does not resend after a disconnect, QoS ' + qos, async (t) => {
    const { args, packets } = await broker(t, 5, (p, peer) => {
      if (p.cmd === 'connect') peer.accept()
      if (p.cmd === 'publish') {
        if (peer.connection === 1) peer.socket.end()
        else peer.send({ cmd: qos === 1 ? 'puback' : 'pubrec', messageId: p.messageId })
      }
      if (p.cmd === 'pubrel') peer.send({ cmd: 'pubcomp', messageId: p.messageId })
    })
    const cli = run(t, ['pub', ...args, '-t', 'shared/clean', '-q', String(qos), '-rp', '30'])
    const { code } = await cli.exit()
    const sent = packets.filter((p) => p.cmd === 'publish').length
    if (knownNode(t, code === 0 && sent === 2, 'sends again on a new clean session')) return
    assert.equal(sent, 1)
    assert.equal(code, 1, cli.output())
    assert.match(cli.output(), /outcome unknown/i)
  })
}

const terminalOptions = { skip: process.platform === 'win32' && 'Python pty requires Unix' }

for (const term of ['dumb', 'xterm-256color']) {
  test('interactive pub reconnects while waiting for input, TERM=' + term, terminalOptions, async (t) => {
    const sent: [number, string][] = []
    let second: Socket | undefined
    const { args, packets } = await broker(t, 5, (p, peer) => {
      if (p.cmd === 'connect') {
        if (peer.connection === 2) second = peer.socket
        peer.accept()
      }
      if (p.cmd === 'publish') {
        sent.push([peer.connection, p.payload.toString()])
        if (peer.connection === 1) peer.socket.end()
      }
    })
    const cli = run(t, ['pub', ...args, '-t', 'shared/typed', '-s', '-M', '-rp', '30'], undefined, undefined, term)
    await cli.waitFor((out) => out.includes('Connected'))
    cli.type('before reconnect\n')
    // Both editions repeat this status after the second CONNACK.
    await cli.waitFor((out) => out.split('Connected').length === 3)
    assert.deepEqual(sent, [[1, 'before reconnect']])
    cli.type('after reconnect\n')
    if (target === 'node' && term === 'xterm-256color') {
      await delay(1500)
      assert.equal(packets.filter((p) => p.cmd === 'connect').length, 2)
      assert.ok(second && !second.destroyed && cli.running(), cli.output())
      if (knownNode(t, sent.length === 1, 'input after reconnect is not published with the spinner enabled')) return
    }
    await cli.waitFor(() => sent.length > 1)
    assert.deepEqual(sent, [
      [1, 'before reconnect'],
      [2, 'after reconnect'],
    ])
  })
}

test('interactive pub stops on a disconnect with retries disabled', terminalOptions, async (t) => {
  const { args, packets } = await broker(t, 5, (p, peer) => {
    if (p.cmd !== 'connect') return
    peer.accept()
    setTimeout(() => peer.socket.end(), 200)
  })
  const cli = run(
    t,
    ['pub', ...args, '-t', 'shared/typed', '-s', '-M', '-rp', '0'],
    undefined,
    undefined,
    'xterm-256color',
  )
  assert.equal((await cli.exit()).code, 1, cli.output())
  assert.equal(packets.filter((p) => p.cmd === 'connect').length, 1)
})

test('QoS 2 resumes PUBREL without issuing a new PUBLISH', async (t) => {
  const { args, packets } = await broker(t, 5, (p, peer) => {
    if (p.cmd === 'connect') peer.accept(peer.connection === 2)
    if (p.cmd === 'publish') peer.send({ cmd: 'pubrec', messageId: p.messageId })
    if (p.cmd === 'pubrel') {
      if (peer.connection === 1) peer.socket.end()
      else peer.send({ cmd: 'pubcomp', messageId: p.messageId })
    }
  })
  const cli = run(t, [
    'pub',
    ...args,
    '-t',
    'shared/qos2',
    '-q',
    '2',
    '--no-clean',
    '-i',
    'qos2-resume',
    '--session-expiry-interval',
    '60',
    '-rp',
    '30',
    '--maximum-reconnect-times',
    '1',
  ])
  assert.equal((await cli.exit()).code, 0, cli.output())
  const sent = packets.filter((p) => p.cmd === 'publish')
  assert.equal(sent.length, 1)
  const releases = packets.filter((p) => p.cmd === 'pubrel')
  assert.deepEqual(
    releases.map((p) => p.messageId),
    [sent[0].messageId, sent[0].messageId],
  )
})

test('a negative PUBACK is a definite failure', async (t) => {
  const { args } = await broker(t, 5, (p, peer) => {
    if (p.cmd === 'connect') peer.accept()
    if (p.cmd === 'publish') peer.send({ cmd: 'puback', messageId: p.messageId, reasonCode: 0x87 })
  })
  const cli = run(t, ['pub', ...args, '-t', 'forbidden', '-q', '1', '-rp', '0'])
  assert.equal((await cli.exit()).code, 1, cli.output())
  assert.doesNotMatch(cli.output(), /outcome unknown/i)
})

for (const { name, flags, input, expected } of [
  { name: 'multiline', flags: ['-s', '-M'], input: 'one\r\n\r\ntwo\n', expected: ['one', 'two'] },
  { name: 'stdin with newlines', flags: ['-s'], input: 'one\ntwo\n', expected: ['one\ntwo\n'] },
  { name: 'base64', flags: ['-f', 'base64', '-m', 'SGVsbG8='], expected: ['Hello'] },
  { name: 'hex', flags: ['-f', 'hex', '-m', '6162 63'], expected: ['abc'] },
  { name: 'empty retained', flags: ['-r', '-m', ''], expected: [''] },
]) {
  test('pub payload bytes: ' + name, async (t) => {
    const { args, packets } = await broker(t, 4, (p, peer) => {
      if (p.cmd === 'connect') peer.accept()
    })
    const cli = run(t, ['pub', ...args, '-t', 'shared/bytes', ...flags], undefined, input)
    assert.equal((await cli.exit()).code, 0, cli.output())
    const sent = packets.filter((p) => p.cmd === 'publish')
    assert.deepEqual(
      sent.map((p) => p.payload.toString()),
      expected,
    )
    assert.ok(sent.every((p) => p.retain === flags.includes('-r')))
  })
}

for (const { format, expected } of [
  { format: 'cbor', expected: '820121' },
  { format: 'msgpack', expected: '9201fe' },
]) {
  test('pub encodes native numbers: ' + format, async (t) => {
    const { args, packets } = await broker(t, 4, (p, peer) => {
      if (p.cmd === 'connect') peer.accept()
    })
    const cli = run(t, ['pub', ...args, '-t', 'shared/numbers', '-f', format, '-m', '[1,-2]'])
    assert.equal((await cli.exit()).code, 0, cli.output())
    const sent = packets.find((p) => p.cmd === 'publish')
    assert.ok(sent?.cmd === 'publish' && Buffer.isBuffer(sent.payload))
    assert.equal(sent.payload.toString('hex'), expected)
  })
}
