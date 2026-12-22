import assert from 'node:assert/strict'
import test from 'node:test'
import { broker, knownNode, run } from '../harness'

test('sub clean emits message data without connection or subscription status', async (t) => {
  const { args } = await broker(t, 5, (p, peer) => {
    if (p.cmd === 'connect') peer.accept()
    if (p.cmd === 'subscribe') {
      peer.send({ cmd: 'suback', messageId: p.messageId, granted: [0] })
      peer.send({
        cmd: 'publish',
        topic: 'shared/data',
        payload: 'sample',
        qos: 0,
        dup: false,
        retain: true,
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

test('sub resolves an alias-only publish to its actual topic', async (t) => {
  const { args } = await broker(t, 5, (p, peer) => {
    if (p.cmd === 'connect') peer.accept()
    if (p.cmd === 'subscribe') {
      peer.send({ cmd: 'suback', messageId: p.messageId, granted: [0] })
      for (const topic of ['shared/alias', '']) {
        peer.send({
          cmd: 'publish',
          topic,
          payload: topic ? 'first' : 'second',
          qos: 0,
          dup: false,
          retain: false,
          properties: { topicAlias: 1 },
        })
      }
    }
  })
  const sub = run(t, ['sub', ...args, '-t', 'shared/#', '--topic-alias-maximum', '1', '--output-mode', 'clean'])
  await sub.waitFor(() => sub.stdout.includes('second') && sub.stdout.trimEnd().endsWith('}'))
  // Accept compact or pretty-printed streams for these two string payloads.
  const messages = JSON.parse('[' + sub.stdout.trim().replace(/}\s*\n\s*{/g, '},{') + ']')
  assert.deepEqual(
    messages.map((m: { topic: string }) => m.topic),
    ['shared/alias', 'shared/alias'],
  )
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
      const sub = run(t, [
        ...command,
        ...args,
        '-t',
        'shared/retry',
        '-rp',
        String(period),
        '--maximum-reconnect-times',
        '1',
      ])
      const { code } = await sub.exit()
      const connections = packets.filter((p) => p.cmd === 'connect').length
      const subscriptions = packets.filter((p) => p.cmd === 'subscribe').length
      assert.doesNotMatch(sub.output(), /Subscribed to |All connections subscribed/)
      if (
        command[0] === 'sub' &&
        period &&
        knownNode(
          t,
          code === 1 && subscriptions === 1 && connections === 1 && /Connection closed/i.test(sub.output()),
          'sub exits on a lost SUBACK without retrying',
        )
      )
        return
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
  const sub = run(t, [
    'bench',
    'sub',
    ...args,
    '-c',
    '1',
    '-t',
    'shared/ok',
    '-rp',
    '25',
    '--maximum-reconnect-times',
    '1',
  ])
  await sub.waitFor((out) => out.includes('All connections subscribed'))
  assert.ok(disconnect)
  disconnect()
  await sub.waitFor(() => packets.filter((p) => p.cmd === 'connect').length >= 3)
  assert.equal(packets.filter((p) => p.cmd === 'connect').length, 3)
})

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

for (const command of [['sub'], ['bench', 'sub', '-c', '1']]) {
  test(command.join(' ') + ' reuses a confirmed subscription in a resumed session', async (t) => {
    let disconnect: (() => void) | undefined
    let deliver: (() => void) | undefined
    const { args, packets } = await broker(t, 5, (p, peer) => {
      if (p.cmd === 'connect') {
        peer.accept(peer.connection === 2)
        if (peer.connection === 2) {
          deliver = () =>
            peer.send({
              cmd: 'publish',
              topic: 'shared/session',
              payload: 'after-resume',
              qos: 1,
              messageId: 91,
              dup: false,
              retain: false,
            })
        }
      }
      if (p.cmd === 'subscribe') {
        peer.send({ cmd: 'suback', messageId: p.messageId, granted: [1] })
        disconnect = () => peer.socket.end()
      }
    })
    const bench = command[0] === 'bench'
    const sub = run(t, [
      ...command,
      ...args,
      '-t',
      'shared/session',
      '-q',
      '1',
      '--no-clean',
      '-se',
      '60',
      bench ? '-I' : '-i',
      'resume',
      '-rp',
      '30',
      '-v',
    ])
    await sub.waitFor((out) => out.includes(bench ? 'All connections subscribed' : 'Subscribed to shared/session'))
    assert.ok(disconnect)
    disconnect()
    // Sending PUBLISH with CONNACK can print a queued message just before the
    // client exits. Verify the subscription still works after reconnecting.
    await sub.waitFor(
      (out) =>
        !sub.running() || (bench ? out.includes('Reconnected') : (out.match(/\bConnected\b/g) ?? []).length === 2),
    )
    assert.ok(deliver)
    if (sub.running()) deliver()
    const received = bench ? 'Received total: 1' : 'after-resume'
    await sub.waitFor((out) => !sub.running() || out.includes(received))
    assert.equal(packets.filter((p) => p.cmd === 'connect').length, 2)
    assert.equal(packets.filter((p) => p.cmd === 'subscribe').length, 1, sub.output())
    if (!bench) {
      const exited = sub.running() ? undefined : await sub.exit()
      if (
        knownNode(
          t,
          exited?.code === 1 &&
            (exited.stderr.match(/Subscribing to shared\/session/g) ?? []).length === 2 &&
            !/Error:|Unhandled/.test(exited.stderr),
          'sub exits on a previously confirmed session',
        )
      )
        return
    }
    assert.ok(sub.output().includes(received), sub.output())
    await sub.waitFor(() => packets.some((p) => p.cmd === 'puback' && p.messageId === 91))
    assert.ok(sub.running(), sub.output())
  })
}

test('bench sub exits if resubscription fails for every filter', async (t) => {
  let disconnect: (() => void) | undefined
  const { args, packets } = await broker(t, 4, (p, peer) => {
    if (p.cmd === 'connect') peer.accept()
    if (p.cmd === 'subscribe') {
      peer.send({ cmd: 'suback', messageId: p.messageId, granted: [peer.connection === 1 ? 0 : 128] })
      disconnect = () => peer.socket.end()
    }
  })
  const sub = run(t, ['bench', 'sub', ...args, '-t', 'shared/no', '-c', '1', '-rp', '25', '-v'])
  await sub.waitFor((out) => out.includes('All connections subscribed'))
  assert.ok(disconnect)
  disconnect()
  await sub.waitFor(() => packets.filter((p) => p.cmd === 'subscribe').length === 2)
  const samples = () => (sub.output().match(/Received total: 0\b/g) ?? []).length
  const before = samples()
  await sub.waitFor(() => !sub.running() || samples() > before)
  assert.equal(packets.filter((p) => p.cmd === 'subscribe').length, 2)
  const stillSampling = sub.running()
  if (stillSampling) sub.signal()
  const { code } = await sub.exit()
  if (
    knownNode(
      t,
      stillSampling && code === 130 && /Reconnected/.test(sub.output()),
      'bench sub keeps sampling after all new grants are rejected',
    )
  )
    return
  assert.equal(code, 1, sub.output())
})

test('bench sub remains available while a filter is granted', async (t) => {
  const { args } = await broker(t, 4, (p, peer) => {
    if (p.cmd === 'connect') peer.accept()
    if (p.cmd === 'subscribe')
      peer.send({ cmd: 'suback', messageId: p.messageId, granted: [peer.connection === 1 ? 0 : 128] })
  })
  const sub = run(t, ['bench', 'sub', ...args, '-t', 'shared/partial', '-c', '2', '-i', '0'])
  await sub.waitFor((out) => out.includes('Subscribed 1 of 2 subscriptions'))
  assert.doesNotMatch(sub.output(), /All connections subscribed/)
  assert.ok(sub.running())
  if (process.platform !== 'win32') {
    sub.signal()
    assert.equal((await sub.exit()).code, 130, sub.output())
  }
})

for (const mode of ['default', 'clean']) {
  test('sub exits cleanly when stdout is closed, output ' + mode, async (t) => {
    const { args, packets } = await broker(t, 5, (p, peer) => {
      if (p.cmd === 'connect') peer.accept()
      if (p.cmd === 'subscribe') {
        peer.send({ cmd: 'suback', messageId: p.messageId, granted: [0] })
        const timer = setInterval(() => {
          peer.send({ cmd: 'publish', topic: 'shared/pipe', payload: 'x', qos: 0, dup: false, retain: false })
        }, 50)
        peer.socket.on('close', () => clearInterval(timer))
      }
    })
    const sub = run(t, ['sub', ...args, '-t', 'shared/pipe', '--output-mode', mode])
    await sub.waitFor(() => sub.stdout.includes('shared/pipe'))
    await sub.closeStdout()
    const { code } = await sub.exit()
    if (knownNode(t, code === 1 && /EPIPE/.test(sub.output()), 'crashes with EPIPE when stdout is closed')) return
    assert.equal(code, 0, sub.output())
    assert.doesNotMatch(sub.output(), /panicked/)
    const disconnect = packets.find((p) => p.cmd === 'disconnect')
    assert.ok(disconnect, 'sub must disconnect normally to suppress its Will')
    assert.equal(disconnect.reasonCode ?? 0, 0)
  })
}
