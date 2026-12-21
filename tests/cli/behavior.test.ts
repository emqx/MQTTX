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
      'pub', ...args, '-i', 'test-pub', '-t', 'shared/receipt', '-q', '1', '--no-clean',
      '-rp', scenario === 'disabled' ? '0' : '30', '--maximum-reconnect-times', '1',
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
      if (target === 'node' && scenario === 'lost' && !sent[1].dup && code === 0) {
        return t.diagnostic('Known Node difference: sends again after MQTT 5 session loss')
      }
    }
    assert.equal(sent.length, resume ? 2 : 1)
    if (resume && !sent[1].dup && target === 'node' && code === 0) {
      return t.diagnostic('Known Node difference: resumed PUBLISH lacks DUP')
    }
    if (resume) assert.equal(sent[1].dup, true)
    if (scenario === 'lost' || scenario === 'disabled') {
      assert.equal(code, 1, cli.output())
      if (target === 'node' && scenario === 'disabled' && !/outcome unknown/i.test(cli.output())) {
        return t.diagnostic('Known Node difference: does not distinguish an unknown outcome')
      }
      assert.match(cli.output(), /outcome unknown/i)
    } else {
      assert.equal(code, 0, cli.output())
    }
  })
}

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
    'pub', ...args, '-t', 'shared/qos2', '-q', '2', '--no-clean', '-i', 'qos2-resume',
    '--session-expiry-interval', '60', '-rp', '30', '--maximum-reconnect-times', '1',
  ])
  assert.equal((await cli.exit()).code, 0, cli.output())
  const sent = packets.filter((p) => p.cmd === 'publish')
  assert.equal(sent.length, 1)
  const releases = packets.filter((p) => p.cmd === 'pubrel')
  assert.deepEqual(releases.map((p) => p.messageId), [sent[0].messageId, sent[0].messageId])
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

for (const command of [['sub'], ['bench', 'sub', '-c', '1']]) {
  for (const period of [0, 25]) {
    test(command.join(' ') + ' stops if every SUBACK is interrupted, -rp ' + period, async (t) => {
      const { args, packets } = await broker(t, 4, (p, peer) => {
        if (p.cmd === 'connect') {
          // Stop a client that exceeded its retry budget, including on regressions.
          if (peer.connection > 2) {
            peer.send({ cmd: 'connack', returnCode: 5, sessionPresent: false })
            peer.socket.end()
          } else peer.accept()
        }
        if (p.cmd === 'subscribe') peer.socket.end()
      })
      const sub = run(t, [...command, ...args, '-t', 'shared/retry', '-rp', String(period), '--maximum-reconnect-times', '1'])
      const { code } = await sub.exit()
      const connections = packets.filter((p) => p.cmd === 'connect').length
      const subscriptions = packets.filter((p) => p.cmd === 'subscribe').length
      assert.doesNotMatch(sub.output(), /Subscribed to |All connections subscribed/)
      if (target === 'node' && command[0] === 'sub' && period && code === 1 &&
          subscriptions === 1 && connections === 1 && /Connection closed/i.test(sub.output())) {
        return t.diagnostic('Known Node difference: sub exits on a lost SUBACK without retrying')
      }
      assert.equal(subscriptions, period ? 2 : 1)
      assert.equal(connections, subscriptions)
      assert.equal(code, 1, sub.output())
    })
  }

  test(command.join(' ') + ' does not report a rejected subscription as ready', async (t) => {
    const { args } = await broker(t, 4, (p, peer) => {
      if (p.cmd === 'connect') peer.accept()
      if (p.cmd === 'subscribe') peer.send({ cmd: 'suback', messageId: p.messageId, granted: [128] })
    })
    const sub = run(t, [...command, ...args, '-t', 'shared/no', '-rp', '0'])
    assert.equal((await sub.exit()).code, 1, sub.output())
    assert.doesNotMatch(sub.output(), /Subscribed to |All connections subscribed/)
  })
}

test('successful SUBACK restores the bench sub retry budget', async (t) => {
  let disconnect: (() => void) | undefined
  const { args, packets } = await broker(t, 4, (p, peer) => {
    if (p.cmd === 'connect') peer.accept()
    if (p.cmd === 'subscribe') {
      if (peer.connection !== 1) peer.send({ cmd: 'suback', messageId: p.messageId, granted: [0] })
      if (peer.connection === 1) peer.socket.end()
      if (peer.connection === 2) disconnect = () => peer.socket.end()
    }
  })
  const sub = run(t, ['bench', 'sub', ...args, '-c', '1', '-t', 'shared/ok', '-rp', '25', '--maximum-reconnect-times', '1'])
  await sub.waitFor((out) => out.includes('All connections subscribed'))
  assert.ok(disconnect)
  disconnect()
  await sub.waitFor(() => packets.filter((p) => p.cmd === 'connect').length >= 3)
  assert.equal(packets.filter((p) => p.cmd === 'connect').length, 3)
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
    'bench', 'pub', ...args, '-t', 'many/%i', '-c', '3', '-i', '0', '-q', '1',
    '-im', '1', '-L', '17', '--max-inflight', '2',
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
    'bench', 'pub', ...args, '-c', '1', '-q', '1', '-t', 'shared/disconnect', '-im', '5',
    '-rp', '30', '-L', '4', '--max-inflight', '2',
  ])
  const { code } = await cli.exit()
  if (target === 'node' && code === 0 && count === 6) {
    return t.diagnostic('Known Node difference: two unconfirmed publications sent again after clean reconnect')
  }
  assert.equal(count, 4, cli.output())
  assert.equal(code, 1, cli.output())
  assert.match(cli.output(), /unknown: 2/i)
})

test('script aliases preserve CONNECT properties and message arguments that look like flags', async (t) => {
  const { args, packets } = await broker(t, 5, (p, peer) => {
    if (p.cmd === 'connect') peer.accept()
  })
  const cli = run(t, [
    'pub', ...args, '-t', 'shared/aliases', '-m', '-im', '-se', '60', '-up', 'source: cli',
    '-Cup', 'device: sensor', '-Wt', 'gone', '-Wm', 'offline', '-Wq', '1', '-Wr',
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

for (const args of [['pub', '-t', 'test', '-q', '3'], ['bench', 'conn', '-c', '0']]) {
  test('invalid arguments fail before connecting: ' + args.join(' '), async (t) => {
    const cli = run(t, args)
    assert.equal((await cli.exit()).code, 1, cli.output())
  })
}

test('Rust preview gives a Node hint for unsupported features', { skip: target !== 'rust' }, async (t) => {
  for (const args of [
    ['simulate'], ['conn', '-l', 'ws'], ['conn', '-V', '3.1'], ['pub', '-t', 'x', '-b'],
    ['sub', '-t', 'x', '--protobuf-path', 'data.proto'], ['conn', '-am', 'SCRAM-SHA-256'],
  ]) {
    const cli = run(t, args)
    assert.equal((await cli.exit()).code, 2, cli.output())
    assert.match(cli.output(), /npx mqttx-cli/)
  }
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
    assert.deepEqual(sent.map((p) => p.payload.toString()), expected)
    assert.ok(sent.every((p) => p.retain === flags.includes('-r')))
  })
}

test('sub becomes ready only after SUBACK and accepts a wildcard filter', async (t) => {
  let acknowledge: (() => void) | undefined
  const { args, packets } = await broker(t, 5, (p, peer) => {
    if (p.cmd === 'connect') peer.accept()
    if (p.cmd === 'subscribe') {
      acknowledge = () => peer.send({ cmd: 'suback', messageId: p.messageId, granted: [1] })
    }
  })
  const sub = run(t, ['sub', ...args, '-t', 'shared/+', '-q', '1', '-si', '17'])
  await sub.waitFor(() => acknowledge !== undefined)
  assert.doesNotMatch(sub.output(), /Subscribed to /)
  assert.ok(acknowledge)
  acknowledge()
  await sub.waitFor((out) => out.includes('Subscribed to shared/+'))
  const request = packets.find((p) => p.cmd === 'subscribe')
  assert.ok(request?.properties && 'subscriptionIdentifier' in request.properties)
  assert.equal(request.properties.subscriptionIdentifier, 17)
  assert.equal(request?.subscriptions[0].qos, 1)
})
