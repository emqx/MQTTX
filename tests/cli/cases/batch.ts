import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { broker, knownNode, run, target } from '../harness'

function tempFile(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'mqttx-batch-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return join(dir, 'items.txt')
}

const markers = (count: number) => ({ 'batch-format': 'v1', 'batch-size': String(count) })

for (const version of [4, 5] as const) {
  test('pub -b frames each -m separately, including empty values, MQTT ' + version, async (t) => {
    const { args, packets } = await broker(t, version, (p, peer) => {
      if (p.cmd === 'connect') peer.accept()
      if (p.cmd === 'publish') peer.send({ cmd: 'puback', messageId: p.messageId })
    })
    const flags = [
      '-b',
      '-t',
      'demo',
      '-q',
      '1',
      '-m',
      '41',
      '-m',
      '',
      '-m',
      'ff',
      '-f',
      'hex',
      '--batch-max-items',
      '2',
    ]
    const cli = run(t, ['pub', ...args, ...flags])
    assert.equal((await cli.exit()).code, 0, cli.output())
    assert.match(cli.output(), /Published 3 items in 2 batches/)
    const sent = packets.filter((p) => p.cmd === 'publish')
    assert.deepEqual(
      sent.map((p) => p.payload),
      [Buffer.from([1, 65, 0]), Buffer.from([1, 255])],
    )
    if (version === 4) {
      assert.deepEqual(
        sent.map((p) => p.topic),
        ['$batch/2/demo', '$batch/1/demo'],
      )
    } else {
      assert.deepEqual(
        sent.map((p) => p.topic),
        ['demo', 'demo'],
      )
      for (const [i, packet] of sent.entries()) {
        assert.deepEqual({ ...packet.properties?.userProperties }, markers(2 - i))
      }
    }
  })
}

test('pub keeps only the last -m outside batch mode', async (t) => {
  const { args, packets } = await broker(t, 5, (p, peer) => {
    if (p.cmd === 'connect') peer.accept()
  })
  const cli = run(t, ['pub', ...args, '-t', 'demo', '-m', 'first', '-m', 'last'])
  assert.equal((await cli.exit()).code, 0, cli.output())
  assert.deepEqual(
    packets.filter((p) => p.cmd === 'publish').map((p) => p.payload.toString()),
    ['last'],
  )
})

test('pub -b keeps empty lines and ignores one final separator in a file', async (t) => {
  const file = tempFile(t)
  const { args, packets } = await broker(t, 5, (p, peer) => {
    if (p.cmd === 'connect') peer.accept()
    if (p.cmd === 'publish') peer.send({ cmd: 'puback', messageId: p.messageId })
  })
  const cases = [
    ['\r\n'],
    ['\r\n', '--split'],
    ['\r\n', '--split', '\\n'],
    ['\n', '--split', '\n'],
    ['::', '--split', '::'],
  ]
  for (const [delimiter, ...split] of cases) {
    writeFileSync(file, [' a ', '', 'b', ''].join(delimiter))
    const cli = run(t, ['pub', ...args, '-t', 'demo', '-b', '--file-read', file, '-q', '1', ...split])
    assert.equal((await cli.exit()).code, 0, cli.output())
  }
  const expected = Buffer.from('\x03 a \x00\x01b')
  assert.deepEqual(
    packets.filter((p) => p.cmd === 'publish').map((p) => p.payload),
    cases.map(() => expected),
  )
})

test('pub -b checks all items before publishing and respects the broker limit', async (t) => {
  const { args, packets } = await broker(t, 5, (p, peer) => {
    if (p.cmd === 'connect') {
      peer.send({ cmd: 'connack', sessionPresent: false, reasonCode: 0, properties: { maximumPacketSize: 54 } })
    }
    if (p.cmd === 'publish') peer.send({ cmd: 'puback', messageId: p.messageId })
  })
  const command = ['pub', ...args, '-t', 'demo/topic', '-q', '1', '-b', '-m', 'A', '-m']
  const rejected = run(t, [...command, 'longer'])
  assert.equal((await rejected.exit()).code, 1, rejected.output())
  assert.match(rejected.output(), /Batch packet too large: 59 bytes/)
  const retained = run(t, [...command, 'B', '-r'])
  assert.equal((await retained.exit()).code, 1, retained.output())
  assert.equal(packets.filter((p) => p.cmd === 'publish').length, 0)
  const cli = run(t, [...command, 'B'])
  assert.equal((await cli.exit()).code, 0, cli.output())
  assert.deepEqual(
    packets.filter((p) => p.cmd === 'publish').map((p) => p.payload),
    [Buffer.from([1, 65]), Buffer.from([1, 66])],
  )
})

test('pub -b rejects a zero-width separator on real input before CONNECT', async (t) => {
  const file = tempFile(t)
  writeFileSync(file, 'alpha beta')
  const { args, packets } = await broker(t, 5, (packet, peer) => {
    if (packet.cmd === 'connect') peer.accept()
  })
  const cli = run(t, ['pub', ...args, '-t', 'demo', '-b', '--file-read', file, '--split', '\\b'])
  const { code } = await cli.exit()
  const sent = packets.filter((p) => p.cmd === 'publish')
  if (
    knownNode(
      t,
      code === 0 && sent.length === 1 && Buffer.from(sent[0].payload).equals(Buffer.from('\x05alpha\x01 \x04beta')),
      'JavaScript splits batches on zero-width word boundaries',
    )
  )
    return
  assert.equal(code, 1, cli.output())
  assert.match(cli.output(), /non-empty delimiter/)
  assert.deepEqual(packets, [])
})

test('batch option conflicts fail before CONNECT', async (t) => {
  const { args, packets } = await broker(t, 5, (_, peer) => peer.socket.destroy())
  for (const flags of [
    ['pub', '--split'],
    ['pub', '-b', '--split'],
    ['pub', '-b', '-q', '2'],
    ['pub', '-b', '-r', '-m', 'a', '-m', 'b', '--batch-max-items', '1'],
    ['pub', '-b', '-m', 'x'.repeat(1023), '--batch-max-bytes', '1024'],
    ['pub', '-b', '-up', 'batch-size: 2'],
    ['pub', '-b', '--batch-negotiate', '-Cup', 'batch-publish: v1'],
    ['sub', '-b', '-q', '2'],
    ['bench', 'pub', '-bi', '2'],
    ['bench', 'pub', '-b', '--split'],
  ]) {
    const cli = run(t, [...flags, ...args, '-t', 'demo', '-rp', '0'])
    assert.equal((await cli.exit()).code, 1, cli.output())
  }
  assert.equal(packets.length, 0)
})

for (const selected of [undefined, 'v1', ['v1', 'v1']]) {
  test('pub --batch-negotiate requires one selection, reply ' + String(selected), async (t) => {
    const { args, packets } = await broker(t, 5, (p, peer) => {
      if (p.cmd === 'connect') {
        const properties = selected ? { userProperties: { 'batch-publish': selected } } : {}
        peer.send({ cmd: 'connack', sessionPresent: false, reasonCode: 0, properties })
      }
    })
    const cli = run(t, ['pub', ...args, '-t', 'demo', '-b', '--batch-negotiate'])
    assert.equal((await cli.exit()).code, selected === 'v1' ? 0 : 1, cli.output())
    assert.equal(packets.find((p) => p.cmd === 'connect')?.properties?.userProperties?.['batch-publish'], 'v1')
    assert.equal(packets.filter((p) => p.cmd === 'publish').length, selected === 'v1' ? 1 : 0)
  })
}

test('pub --batch-negotiate prevents QoS 1 replay without a fresh selection on resume', async (t) => {
  const { args, packets, waitForDisconnects } = await broker(t, 5, (p, peer) => {
    if (p.cmd === 'connect') {
      if (peer.connection > 1) peer.accept(true)
      else {
        const properties = { userProperties: { 'batch-publish': 'v1' } }
        peer.send({ cmd: 'connack', sessionPresent: false, reasonCode: 0, properties })
      }
    }
    if (p.cmd === 'publish') {
      if (peer.connection === 1) peer.socket.destroy()
      else peer.send({ cmd: 'puback', messageId: p.messageId })
    }
  })
  const flags = [
    '-b',
    '-q',
    '1',
    '--batch-negotiate',
    '--no-clean',
    '-se',
    '60',
    '-rp',
    '20',
    '--maximum-reconnect-times',
    '1',
  ]
  const cli = run(t, ['pub', ...args, '-t', 'demo', ...flags, '-m', 'a', '-m', 'b'])
  assert.equal((await cli.exit()).code, 1, cli.output())
  if (target === 'rust') {
    // FlowSDK replays before the CLI can check the broker's new selection.
    assert.match(cli.output(), /before automatic QoS 1 replay/)
    assert.equal(await waitForDisconnects(), 0)
    assert.equal(packets.length, 0)
    return
  }
  assert.equal(await waitForDisconnects(), 2)
  assert.match(cli.output(), /Broker did not confirm batch-publish=v1 on session resume/)
  assert.match(cli.output(), /Delivery of unacknowledged batches is unknown/)
  const connects = packets.filter((p) => p.cmd === 'connect')
  assert.equal(connects.length, 2)
  assert.equal(connects[0].clientId, connects[1].clientId)
  for (const packet of connects) {
    assert.equal(packet.clean, false)
    assert.equal(packet.properties?.sessionExpiryInterval, 60)
    assert.equal(packet.properties?.userProperties?.['batch-publish'], 'v1')
  }
  const sent = packets.filter((p) => p.cmd === 'publish')
  assert.equal(sent.length, 1)
  assert.equal(sent[0].topic, 'demo')
  assert.equal(sent[0].qos, 1)
  assert.equal(sent[0].dup, false)
  assert.deepEqual({ ...sent[0].properties?.userProperties }, markers(2))
  assert.deepEqual(sent[0].payload, Buffer.from('\x01a\x01b'))
})

test('pub -b resumes an ordinary QoS 1 batch as a single intact DUP', async (t) => {
  const { args, packets } = await broker(t, 5, (p, peer) => {
    if (p.cmd === 'connect') peer.accept(peer.connection > 1)
    if (p.cmd === 'publish') {
      if (peer.connection === 1) peer.socket.destroy()
      else peer.send({ cmd: 'puback', messageId: p.messageId })
    }
  })
  const flags = ['-t', 'demo', '-b', '-q', '1', '--no-clean', '-se', '60', '-rp', '20', '-m', 'a', '-m', 'b']
  const cli = run(t, ['pub', ...args, ...flags])
  assert.equal((await cli.exit()).code, 0, cli.output())
  const sent = packets.filter((p) => p.cmd === 'publish')
  assert.equal(sent.length, 2)
  assert.deepEqual({ ...sent[1] }, { ...sent[0], dup: true })
})

async function subscription(t: TestContext, waitForReady = false) {
  let publish: (() => void) | undefined
  const { args, packets } = await broker(t, 5, (p, peer) => {
    if (p.cmd === 'connect') peer.accept()
    if (p.cmd === 'subscribe') {
      peer.send({ cmd: 'suback', messageId: p.messageId, granted: [1] })
      publish = () => {
        const base = { cmd: 'publish', qos: 1, dup: false, retain: false, topic: 'demo' } as const
        const properties = { userProperties: markers(2) }
        peer.send({ ...base, messageId: 1, properties, payload: Buffer.from([1, 65, 2, 66]) })
        peer.send({ ...base, messageId: 2, properties, payload: Buffer.from([1, 255, 0]) })
        peer.send({ ...base, messageId: 3, topic: '$batch/1/demo', payload: Buffer.from([1, 66]) })
        peer.send({ ...base, messageId: 4, payload: 'ordinary' })
      }
      if (!waitForReady) publish()
    }
  })
  return {
    args: [...args, '-t', 'demo', '-q', '1', '-b'],
    packets,
    send() {
      assert.ok(publish)
      publish()
    },
  }
}

test('sub -b rejects malformed batches atomically, acknowledges packets and preserves binary items', async (t) => {
  const file = tempFile(t)
  const { args, packets } = await subscription(t)
  const cli = run(t, [
    'sub',
    ...args,
    '--output-mode',
    'clean',
    '--file-write',
    file,
    '--delimiter',
    '|',
    '-f',
    'binary',
  ])
  await cli.waitFor(
    () =>
      packets.filter((p) => p.cmd === 'puback').length === 4 &&
      cli.stdout.trimEnd().endsWith('}') &&
      cli.stdout.includes('"messageId": 4'),
  )
  const outputs = JSON.parse('[' + cli.stdout.trim().replace(/}\s*\n\s*{/g, '},{') + ']')
  assert.equal(outputs[0].batch.error, 'TRUNCATED_ITEM')
  assert.equal(outputs[0].payload, '01410242')
  assert.equal(outputs[0].batch.items, undefined)
  assert.deepEqual(outputs[1].batch, {
    carrier: 'property',
    logicalTopic: 'demo',
    count: 2,
    items: [{ b64: '/w==' }, ''],
  })
  assert.deepEqual(outputs[2].batch, { carrier: 'topic', logicalTopic: 'demo', count: 1, items: ['B'] })
  assert.equal(outputs[3].batch, undefined)
  assert.deepEqual(readFileSync(file), Buffer.concat([Buffer.from([255]), Buffer.from('||B|ordinary|')]))
})

test('bench sub -b counts valid items, rejected packets and ordinary packets separately', async (t) => {
  const { args, send } = await subscription(t, true)
  const cli = run(t, ['bench', 'sub', ...args, '-c', '1', '-v'])
  // Benchmark counters may reset as the last SUBACK makes the run ready.
  await cli.waitFor((out) => out.includes('All connections subscribed'))
  send()
  await cli.waitFor((out) =>
    out.includes('Received total: 3 items (2 batch packets), failed: 1 packets, ordinary: 1 packets'),
  )
})

test('bench pub -b counts -L in packets and counts only acknowledged items', async (t) => {
  let count = 0
  const { args, packets } = await broker(t, 5, (p, peer) => {
    if (p.cmd === 'connect') peer.accept()
    if (p.cmd === 'publish') peer.send({ cmd: 'puback', messageId: p.messageId, reasonCode: ++count === 2 ? 0x83 : 0 })
  })
  const flags = ['-c', '2', '-t', 'test/%i', '-im', '2', '-q', '1', '-b', '-bi', '101', '-S', '1KB', '-L', '3']
  const cli = run(t, ['bench', 'pub', ...args, ...flags])
  assert.equal((await cli.exit()).code, 1, cli.output())
  const sent = packets.filter((p) => p.cmd === 'publish')
  assert.equal(sent.length, 3)
  for (const packet of sent) {
    assert.deepEqual({ ...packet.properties?.userProperties }, markers(101))
    const bytes = Buffer.from(packet.payload)
    assert.equal(bytes.length, 101 * 1026)
    assert.deepEqual(bytes.subarray(0, 2), Buffer.from([0x80, 8]))
    assert.deepEqual(bytes.subarray(0, 1026), bytes.subarray(-1026))
  }
  assert.match(cli.output(), /Published total: 202 items \(2 packets\), failed: 1 packets/)
})

for (const limit of [0, 5, 100]) {
  test('bench pub --split replays each client in order and respects global -L ' + limit, async (t) => {
    const file = tempFile(t)
    const delimiter = limit === 0 ? '\n' : '::'
    const fields = ['one', '', 'three', '']
    writeFileSync(file, fields.join(delimiter))
    const { args, packets } = await broker(t, 5, (p, peer) => {
      if (p.cmd === 'connect') peer.accept()
      if (p.cmd === 'publish') peer.send({ cmd: 'puback', messageId: p.messageId })
    })
    const split = delimiter === '\n' ? ['--split'] : ['--split', delimiter]
    const flags = [
      '-t',
      'demo/%i',
      '-c',
      '3',
      '-im',
      '2',
      '-q',
      '1',
      '--file-read',
      file,
      ...split,
      '-L',
      String(limit),
    ]
    const cli = run(t, ['bench', 'pub', ...args, ...flags])
    assert.equal((await cli.exit()).code, 0, cli.output())
    const sent = packets.filter((p) => p.cmd === 'publish')
    assert.equal(sent.length, limit === 5 ? 5 : 12)
    for (const i of [1, 2, 3]) {
      const messages = sent.filter((p) => p.topic === 'demo/' + i).map((p) => p.payload.toString())
      assert.deepEqual(messages, limit === 5 ? fields.slice(0, messages.length) : fields)
    }
  })
}

test('bench pub --split can still reach a global limit after losing a client', async (t) => {
  const file = tempFile(t)
  writeFileSync(file, 'A\nB\nC\nD')
  const { args, packets } = await broker(t, 5, (p, peer) => {
    if (p.cmd === 'connect') peer.accept()
    if (p.cmd === 'publish') {
      peer.send({ cmd: 'puback', messageId: p.messageId })
      // Let the client process its ACK, then disconnect before the next tick.
      if (p.topic === 'demo/2') setTimeout(() => peer.socket.end(), 50)
    }
  })
  const flags = ['-c', '2', '-i', '0', '-im', '250', '-t', 'demo/%i', '-q', '1', '-L', '5']
  const retry = ['-rp', '20', '--maximum-reconnect-times', '0']
  const cli = run(t, ['bench', 'pub', ...args, ...flags, ...retry, '--file-read', file, '--split'])
  assert.equal((await cli.exit()).code, 0, cli.output())
  const sent = packets.filter((p) => p.cmd === 'publish')
  assert.equal(sent.length, 5)
  const records = (topic: string) => sent.filter((p) => p.topic === topic).map((p) => p.payload.toString())
  assert.deepEqual(records('demo/2'), ['A'])
  assert.deepEqual(records('demo/1'), ['A', 'B', 'C', 'D'])
})

test('bench pub --split reports an unacknowledged record as unknown', async (t) => {
  const file = tempFile(t)
  writeFileSync(file, 'one')
  const { args, packets } = await broker(t, 5, (p, peer) => {
    if (p.cmd === 'connect') peer.accept()
    if (p.cmd === 'publish') {
      if (peer.connection === 1) peer.socket.end()
      else peer.send({ cmd: 'puback', messageId: p.messageId })
    }
  })
  const flags = ['-c', '1', '-t', 'demo', '-q', '1', '-im', '1', '-rp', '20']
  const cli = run(t, ['bench', 'pub', ...args, ...flags, '--file-read', file, '--split'])
  const { code } = await cli.exit()
  const sent = packets.filter((p) => p.cmd === 'publish').map((p) => p.payload.toString())
  if (
    knownNode(
      t,
      code === 0 && sent.length === 2 && sent.every((value) => value === 'one'),
      'clean reconnect resends an unconfirmed record',
    )
  )
    return
  assert.deepEqual(sent, ['one'])
  assert.equal(code, 1, cli.output())
  assert.match(cli.output(), /Published total: 0, failed: 0, unknown: 1/)
  assert.doesNotMatch(cli.output(), /0 of 1 messages failed to publish/)
})

test('bench pub --split rejects a zero-width match before starting clients', async (t) => {
  const file = tempFile(t)
  writeFileSync(file, 'alpha beta')
  const { args, packets, waitForDisconnects } = await broker(t, 5, (p, peer) => {
    if (p.cmd === 'connect') peer.accept()
  })
  const cli = run(t, [
    'bench',
    'pub',
    ...args,
    '-c',
    '1',
    '-im',
    '1',
    '-t',
    'demo',
    '--file-read',
    file,
    '--split',
    '\\b',
  ])
  const { code } = await cli.exit()
  const count = await waitForDisconnects()
  const sent = packets.filter((p) => p.cmd === 'publish').map((p) => p.payload.toString())
  if (
    knownNode(
      t,
      code === 0 && count === 1 && sent.length === 3 && sent[0] === 'alpha' && sent[1] === ' ' && sent[2] === 'beta',
      'JavaScript splits benchmark records at word boundaries',
    )
  )
    return
  assert.equal(code, 1, cli.output())
  assert.match(cli.output(), /non-empty delimiter/)
  assert.equal(count, 0)
  assert.deepEqual(packets, [])
})

test('bench pub --split preserves invalid UTF-8 bytes and the final empty item', async (t) => {
  const file = tempFile(t)
  writeFileSync(file, Buffer.from([0, 255, 10, 128, 10]))
  const { args, packets, waitForDisconnects } = await broker(t, 5, (p, peer) => {
    if (p.cmd === 'connect') peer.accept()
  })
  const cli = run(t, ['bench', 'pub', ...args, '-c', '1', '-im', '1', '-t', 'demo', '--file-read', file, '--split'])
  assert.equal((await cli.exit()).code, 0, cli.output())
  assert.equal(await waitForDisconnects(), 1)
  const sent = packets.filter((p) => p.cmd === 'publish')
  assert.deepEqual(
    sent.map((p) => p.topic),
    ['demo', 'demo', 'demo'],
  )
  assert.deepEqual(sent[2].payload, Buffer.alloc(0))
  const payloads = sent.slice(0, 2).map((p) => p.payload.toString('hex'))
  if (
    knownNode(
      t,
      payloads[0] === '00efbfbd' && payloads[1] === 'efbfbd',
      'bench pub --split replaces invalid UTF-8 with U+FFFD',
    )
  )
    return
  assert.deepEqual(payloads, ['00ff', '80'])
})

for (const expiry of [1, 2]) {
  test('pub -b -e ' + expiry + ' counts whole seconds while waiting for PUBACK', async (t) => {
    const { args, packets, waitForDisconnects } = await broker(t, 5, (p, peer) => {
      if (p.cmd === 'connect') peer.accept()
      if (p.cmd === 'publish') {
        const ack = () => peer.send({ cmd: 'puback', messageId: p.messageId })
        if (p.payload.toString() === '\x01A') setTimeout(ack, 1100)
        else ack()
      }
    })
    const flags = ['-t', 'demo', '-b', '-q', '1', '-e', String(expiry), '--batch-max-items', '1', '-m', 'A', '-m', 'B']
    const cli = run(t, ['pub', ...args, ...flags])
    const { code, stderr } = await cli.exit()
    assert.equal(await waitForDisconnects(), 1)
    const sent = packets.filter((p) => p.cmd === 'publish')
    for (const [i, p] of sent.entries()) {
      assert.equal(p.qos, 1)
      assert.equal(p.topic, 'demo')
      assert.deepEqual({ ...p.properties?.userProperties }, markers(1))
      assert.deepEqual(p.payload, Buffer.from(i === 0 ? '\x01A' : '\x01B'))
    }
    const remaining = sent.map((p) => p.properties?.messageExpiryInterval)
    const expired = /Batch expired before sending\./.test(stderr)
    const roundedUp = expiry === 1 ? sent.length === 0 : sent.length === 1 && remaining[0] === 1
    if (knownNode(t, code === 1 && expired && roundedUp, 'pub -b charges a full second for a partial second')) return
    assert.deepEqual(remaining, expiry === 1 ? [1] : [2, 1])
    assert.equal(code, expiry === 1 ? 1 : 0, cli.output())
    assert.equal(expired, expiry === 1)
  })
}

for (const oversized of [false, true]) {
  const action = oversized ? 'rechecks all unsent items' : 'splits only unsent items'
  test('pub -b ' + action + ' when a resumed session has a lower packet limit', async (t) => {
    const { args, packets, waitForDisconnects } = await broker(t, 5, (p, peer) => {
      if (p.cmd === 'connect') {
        const sessionPresent = peer.connection > 1
        const properties = { maximumPacketSize: sessionPresent ? 55 : 70 }
        peer.send({ cmd: 'connack', reasonCode: 0, sessionPresent, properties })
      }
      if (p.cmd === 'publish') {
        if (peer.connection === 1) peer.socket.destroy()
        else peer.send({ cmd: 'puback', messageId: p.messageId })
      }
    })
    const flags = ['-t', 'demo', '-b', '-q', '1', '--no-clean', '-se', '60', '-rp', '20', '--batch-max-items', '2']
    const items = ['A', 'B', 'CCCCCC', oversized ? 'DDDDDDDDD' : 'DDDDDD']
    const cli = run(t, ['pub', ...args, ...flags, ...items.flatMap((item) => ['-m', item])])
    const { code, stderr } = await cli.exit()
    assert.equal(await waitForDisconnects(), 2)
    const [first, replay, ...rest] = packets.filter((p) => p.cmd === 'publish')
    assert.equal(first.topic, 'demo')
    assert.equal(first.qos, 1)
    assert.equal(first.dup, false)
    assert.deepEqual(first.payload, Buffer.from('\x01A\x01B'))
    assert.deepEqual({ ...first.properties?.userProperties }, markers(2))
    assert.deepEqual({ ...replay }, { ...first, dup: true })
    if (oversized) {
      // The last item alone needs 56 bytes. Neither edition should send C.
      assert.equal(code, 1, cli.output())
      assert.equal(rest.length, 0)
      const size = target === 'rust' ? 56 : 63
      assert.ok(
        stderr.includes('Batch packet too large: ' + size + ' bytes, broker Maximum Packet Size is 55.'),
        stderr,
      )
      return
    }
    const rejected = stderr.includes('Batch packet too large: 60 bytes, broker Maximum Packet Size is 55.')
    if (knownNode(t, code === 1 && rest.length === 0 && rejected, 'pub -b only splits for the initial CONNACK')) return
    assert.equal(code, 0, cli.output())
    assert.match(cli.output(), /Published 4 items in 3 batches/)
    assert.deepEqual(
      rest.map((p) => p.payload),
      [Buffer.from('\x06CCCCCC'), Buffer.from('\x06DDDDDD')],
    )
    for (const p of rest) {
      assert.equal(p.topic, 'demo')
      assert.equal(p.qos, 1)
      assert.equal(p.dup, false)
      assert.deepEqual({ ...p.properties?.userProperties }, markers(1))
    }
  })
}

test('pub -b does not replay a QoS 1 batch beyond the resumed broker packet limit', async (t) => {
  const { args, packets } = await broker(t, 5, (p, peer) => {
    if (p.cmd === 'connect') {
      if (peer.connection === 1) peer.accept()
      else peer.send({ cmd: 'connack', reasonCode: 0, sessionPresent: true, properties: { maximumPacketSize: 32 } })
    }
    if (p.cmd === 'publish') {
      if (peer.connection === 1) peer.socket.destroy()
      else peer.send({ cmd: 'puback', messageId: p.messageId })
    }
  })
  const flags = [
    '-t',
    'demo',
    '-b',
    '-q',
    '1',
    '--no-clean',
    '-se',
    '60',
    '-rp',
    '20',
    '--maximum-reconnect-times',
    '1',
  ]
  const cli = run(t, ['pub', ...args, ...flags])
  assert.equal((await cli.exit()).code, 1, cli.output())
  assert.equal(packets.filter((p) => p.cmd === 'connect').length, 2)
  assert.equal(packets.filter((p) => p.cmd === 'publish').length, 1)
  assert.doesNotMatch(cli.output(), /Published 1 item/)
})

test('bench pub requires the negotiated property again on reconnect', async (t) => {
  const { args, packets } = await broker(t, 5, (p, peer) => {
    if (p.cmd === 'connect') {
      if (peer.connection === 1) {
        const properties = { userProperties: { 'batch-publish': 'v1' } }
        peer.send({ cmd: 'connack', reasonCode: 0, sessionPresent: false, properties })
      } else peer.accept()
    }
    if (p.cmd === 'publish' && peer.connection === 1) peer.socket.destroy()
  })
  const flags = ['-t', 'demo', '-b', '--batch-negotiate', '-c', '1', '-rp', '20', '-im', '150', '-L', '2']
  const cli = run(t, ['bench', 'pub', ...args, ...flags])
  assert.equal((await cli.exit()).code, 1, cli.output())
  assert.equal(packets.filter((p) => p.cmd === 'connect').length, 2)
  assert.equal(packets.filter((p) => p.cmd === 'publish').length, 1)
  assert.match(cli.output(), /Broker did not return batch-publish=v1 exactly once/)
})

test('bench pub -b waits for the broker Receive Maximum before sending another batch', async (t) => {
  let acknowledge: (() => void) | undefined
  const { args, packets } = await broker(t, 5, (p, peer) => {
    if (p.cmd === 'connect')
      peer.send({ cmd: 'connack', reasonCode: 0, sessionPresent: false, properties: { receiveMaximum: 1 } })
    if (p.cmd === 'publish') {
      const ack = () => peer.send({ cmd: 'puback', messageId: p.messageId })
      if (acknowledge) ack()
      else acknowledge = ack
    }
  })
  const flags = ['-t', 'demo', '-b', '-c', '1', '-im', '1', '-L', '2', '-q', '1', '-m', 'X']
  const cli = run(t, ['bench', 'pub', ...args, ...flags])
  await cli.waitFor((out) => acknowledge !== undefined && out.includes('broker Receive Maximum 1 reached'))
  assert.equal(packets.filter((p) => p.cmd === 'publish').length, 1)
  assert.ok(acknowledge)
  acknowledge()
  assert.equal((await cli.exit()).code, 0, cli.output())
  const sent = packets.filter((p) => p.cmd === 'publish')
  assert.equal(sent.length, 2)
  assert.deepEqual(sent[0].payload, Buffer.from('\x01X'.repeat(100)))
})

test('sub -b MQTT 3.1.1 keeps filters intact and prints one header per valid packet', async (t) => {
  const { args, packets } = await broker(t, 4, (p, peer) => {
    if (p.cmd === 'connect') peer.accept()
    if (p.cmd === 'subscribe') {
      peer.send({ cmd: 'suback', messageId: p.messageId, granted: [0] })
      if (p.subscriptions[0].topic === '$batch/+/demo') {
        const payload = Buffer.from('\x03a\nb\x00')
        peer.send({ cmd: 'publish', topic: '$batch/2/demo', payload, qos: 0, dup: false, retain: false })
      }
    }
  })
  const cli = run(t, ['sub', ...args, '-b', '-t', 'other', '$batch/+/demo'])
  await cli.waitFor((out) => out.includes('[2]'))
  assert.deepEqual(
    packets.filter((p) => p.cmd === 'subscribe').flatMap((p) => p.subscriptions.map((s) => s.topic)),
    ['other', '$batch/+/demo'],
  )
  assert.equal(cli.output().match(/Note: MQTT 3\.1\.1 batches arrive/g)?.length, 1)
  assert.equal(cli.stdout.match(/received_at:/g)?.length, 1)
  assert.match(cli.stdout, /size: 5B, batch: 2 items, logical_topic: demo/)
  assert.match(cli.stdout, /\[1\]  a\\nb\r?\n\[2\]/)
})

// Keep the echoed properties identical. Only the PUBACK reason changes.
// MQTT 5 Table 3-4 lists 0x00 and 0x10 as success, but not 0x01.
for (const reasonCode of [0x00, 0x10, 0x01, 0x83]) {
  test('pub -b handles MQTT 5 PUBACK reason 0x' + reasonCode.toString(16).padStart(2, '0'), async (t) => {
    const { args, packets } = await broker(t, 5, (p, peer) => {
      if (p.cmd === 'connect') peer.accept()
      if (p.cmd === 'publish') {
        peer.send({ cmd: 'puback', messageId: p.messageId, reasonCode, properties: { userProperties: markers(3) } })
      }
    })
    const cli = run(t, ['pub', ...args, '-rp', '0', '-t', 'ack', '-q', '1', '-b', '-m', 'A', '-m', '', '-m', 'B'])
    const { code } = await cli.exit()
    const sent = packets.filter((p) => p.cmd === 'publish')
    assert.equal(sent.length, 1)
    assert.equal(sent[0].qos, 1)
    assert.deepEqual(sent[0].payload, Buffer.from([1, 65, 0, 1, 66]))
    assert.deepEqual({ ...sent[0].properties?.userProperties }, markers(3))
    if (reasonCode === 0 || reasonCode === 0x10) {
      assert.equal(code, 0, cli.output())
      assert.match(cli.output(), /Published 3 items in 1 batch\b/)
    } else {
      assert.equal(code, 1, cli.output())
      assert.doesNotMatch(cli.output(), /Published 3 items/)
      if (target === 'rust' && reasonCode === 1) assert.match(cli.output(), /outcome unknown/i)
    }
  })
}
