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
