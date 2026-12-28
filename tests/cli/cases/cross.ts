import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { broker, knownNode, run } from '../harness'

function directory(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'mqttx cross-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('bench pub loads a full benchPub replay and gives each connection its own cursor', async (t) => {
  const dir = directory(t)
  const source = join(dir, 'records.bin')
  const options = join(dir, 'options.json')
  writeFileSync(source, Buffer.from([0xff, 10, 10, 0, 10]))
  const clients = new Map<number, string>()
  const records = new Map<string, string[]>()
  const { args } = await broker(t, 5, (packet, peer) => {
    if (packet.cmd === 'connect') {
      clients.set(peer.connection, packet.clientId)
      peer.accept()
    }
    if (packet.cmd === 'publish') {
      const id = clients.get(peer.connection)!
      const rows = records.get(id) ?? []
      rows.push(packet.topic + '=' + Buffer.from(packet.payload).toString('hex'))
      records.set(id, rows)
      if (packet.qos === 1) peer.send({ cmd: 'puback', messageId: packet.messageId })
    }
  })
  writeFileSync(
    options,
    JSON.stringify({
      benchPub: {
        hostname: '127.0.0.1',
        port: Number(args[3]),
        mqttVersion: 5,
        protocol: 'mqtt',
        topic: 'replay/%c',
        clientId: 'source-%i',
        count: 2,
        interval: 0,
        messageInterval: 2,
        maxInflight: 1,
        qos: 1,
        // Node reads message for its startup log even when replaying a file.
        message: 'unused',
        fileRead: source,
        split: true,
        limit: 12,
      },
    }),
  )
  const replay = run(t, ['bench', 'pub', '-lo', options])
  assert.equal((await replay.exit()).code, 0, replay.output())
  const ids = [...clients.values()].sort()
  assert.deepEqual(ids, ['source-1', 'source-2'])
  for (const id of ids) {
    assert.deepEqual(
      records.get(id)?.slice(1),
      ['', '00', ''].map((hex) => 'replay/' + id + '=' + hex),
    )
  }
  const replaced = ids.every((id) => records.get(id)?.[0] === 'replay/' + id + '=efbfbd')
  if (knownNode(t, replaced, 'bench --split decodes 0xff as the UTF-8 replacement character for each client')) return
  for (const id of ids) assert.equal(records.get(id)?.[0], 'replay/' + id + '=ff')
})

test('pub -b saves and reloads repeated -m values including the empty item', async (t) => {
  const file = join(directory(t), 'batch.json')
  const { args, packets } = await broker(t, 5, (packet, peer) => {
    if (packet.cmd === 'connect') peer.accept()
    if (packet.cmd === 'publish' && packet.qos === 1) peer.send({ cmd: 'puback', messageId: packet.messageId })
  })
  const first = run(t, ['pub', ...args, '-t', 'cross', '-q', '1', '-b', '-m', 'A', '-m', '', '-m', 'B', '-so', file])
  assert.equal((await first.exit()).code, 0, first.output())
  const saved = JSON.parse(readFileSync(file, 'utf8')).pub
  assert.equal(saved.batch, true)
  assert.equal(packets.filter((p) => p.cmd === 'publish').length, 1)
  const second = run(t, ['pub', '--load-options', file])
  assert.equal((await second.exit()).code, 0, second.output())
  const sent = packets.filter((p) => p.cmd === 'publish')
  assert.equal(sent.length, 2)
  for (const packet of sent) {
    assert.equal(packet.topic, 'cross')
    assert.equal(packet.qos, 1)
    assert.equal(packet.properties?.userProperties?.['batch-format'], 'v1')
  }
  const full = Buffer.from([1, 65, 0, 1, 66])
  assert.equal(sent[0].properties?.userProperties?.['batch-size'], '3')
  assert.deepEqual(sent[0].payload, full)
  const replaySize = sent[1].properties?.userProperties?.['batch-size']
  if (
    knownNode(
      t,
      saved.message === 'B' && replaySize === '1' && Buffer.from(sent[1].payload).equals(Buffer.from([1, 66])),
      'pub -b saves and replays only the last -m item',
    )
  )
    return
  assert.deepEqual(saved.message, ['A', '', 'B'])
  assert.equal(replaySize, '3')
  assert.deepEqual(sent[1].payload, full)
})

// A complete frame and a batch with two valid items followed by a truncated
// 2048-byte item. The rejected payload is longer than the clean JSON preview.
const frame = Buffer.from([1, 65, 0, 2, 255, 128])
const broken = Buffer.concat([Buffer.from([1, 88, 0, 0x80, 0x10]), Buffer.alloc(1100, 165)])

async function receive(t: TestContext, flags: string[]) {
  const { args } = await broker(t, 5, (packet, peer) => {
    if (packet.cmd === 'connect') peer.accept()
    if (packet.cmd === 'subscribe') {
      peer.send({ cmd: 'suback', messageId: packet.messageId, granted: [0] })
      for (const payload of [frame, broken]) {
        peer.send({
          cmd: 'publish',
          topic: 'cross',
          qos: 0,
          dup: false,
          retain: false,
          payload,
          properties: { userProperties: { 'batch-size': '3', 'batch-format': 'v1' } },
        })
      }
    }
  })
  const sub = run(t, ['sub', ...args, '-t', 'cross', '--output-mode', 'clean', ...flags])
  await sub.waitFor(() => sub.stdout.match(/^}$/gm)?.length === 2)
  const [valid, invalid] = sub.stdout
    .trim()
    .split(/\n(?=\{)/)
    .map((line) => JSON.parse(line))
  assert.deepEqual(valid.batch.items, ['QQ==', '', '/4A='])
  assert.equal(invalid.batch.error, 'TRUNCATED_ITEM')
  assert.equal(invalid.batch.items, undefined)
  assert.equal(invalid.batch.rawPreviewTruncated, true)
}

test('sub -b --file-save keeps both full frames, including malformed bytes beyond the preview', async (t) => {
  const dir = directory(t)
  const file = join(dir, 'capture.bin')
  await receive(t, ['-b', '-f', 'base64', '--file-save', file])
  assert.deepEqual(readFileSync(file), frame)
  assert.deepEqual(readFileSync(join(dir, 'capture(1).bin')), broken)
})

test('loaded sub batch options append formatted items and no prefix of a bad frame', async (t) => {
  const dir = directory(t)
  const file = join(dir, 'capture.txt')
  const options = join(dir, 'sub.json')
  writeFileSync(file, 'existing|')
  writeFileSync(options, JSON.stringify({ sub: { batch: true, format: 'base64', fileWrite: file, delimiter: '|' } }))
  await receive(t, ['-lo', options])
  assert.equal(readFileSync(file, 'utf8'), 'existing|QQ==||/4A=|')
})

test('pub -b rejects line mode and schema encoding before CONNECT', async (t) => {
  const dir = directory(t)
  const proto = join(dir, 'sample.proto')
  const avro = join(dir, 'sample.avsc')
  writeFileSync(proto, 'syntax = "proto3"; message Sample { string v = 1; }')
  writeFileSync(avro, '{"type":"record","name":"Sample","fields":[{"name":"v","type":"string"}]}')
  const { args, packets } = await broker(t, 5, (_, peer) => peer.socket.destroy())
  const lineError = /-b\b.*--file-read/
  const schemaError = /batch.*(schema|protobuf|avro)/i
  for (const [flags, error] of [
    [['-lm'], lineError],
    [['--line-mode'], lineError],
    [['-Pp', proto, '-Pmn', 'Sample'], schemaError],
    [['-Ap', avro], schemaError],
  ] as const) {
    // Validation can exit before the parent writes to stdin. Supply the item via -m only.
    const cli = run(t, ['pub', ...args, '-rp', '0', '-t', 'cross', '-b', '-m', '{"v":"ok"}', ...flags])
    assert.equal((await cli.exit()).code, 1, cli.output())
    assert.match(cli.output(), error)
  }
  assert.deepEqual(packets, [])
})

for (const dropFirst of [false, true]) {
  const scenario = dropFirst ? 'stops when the first connection fails' : 'allows negotiated QoS 1 without replay'
  test('bench pub with max_reconnect_times=0 ' + scenario, async (t) => {
    const { args, packets } = await broker(t, 5, (p, peer) => {
      if (p.cmd === 'connect') {
        if (dropFirst && peer.connection === 1) return peer.socket.end()
        peer.send({
          cmd: 'connack',
          sessionPresent: false,
          reasonCode: 0,
          properties: { userProperties: { 'batch-publish': 'v1' } },
        })
      }
      if (p.cmd === 'publish') peer.send({ cmd: 'puback', messageId: p.messageId })
    })
    const flags = ['-c', '1', '-t', 'demo', '-b', '-q', '1', '--batch-negotiate', '--no-clean', '-se', '60']
    const pub = run(
      t,
      ['bench', 'pub', ...args, ...flags, '-rp', '30', '-im', '2', '-L', '1'],
      '[mqtt]\nmax_reconnect_times = 0\n',
    )
    const { code } = await pub.exit()
    const connects = packets.filter((p) => p.cmd === 'connect')
    const sent = packets.filter((p) => p.cmd === 'publish')
    for (const connect of connects) {
      assert.equal(connect.clean, false)
      assert.equal(connect.properties?.userProperties?.['batch-publish'], 'v1')
    }
    if (sent.length) {
      assert.equal(sent[0].qos, 1)
      assert.equal(sent[0].properties?.userProperties?.['batch-size'], '100')
    }
    if (
      dropFirst &&
      knownNode(
        t,
        code === 0 && connects.length === 2 && sent.length === 1 && /Reconnecting/.test(pub.output()),
        'bench pub retries a failed connection despite max_reconnect_times=0',
      )
    )
      return
    assert.equal(code, dropFirst ? 1 : 0, pub.output())
    assert.equal(connects.length, 1)
    assert.equal(sent.length, dropFirst ? 0 : 1)
  })
}

test('an invalid expanded batch topic fails before saving or connecting', async (t) => {
  const file = join(directory(t), 'options.json')
  const { args, packets, waitForDisconnects } = await broker(t, 5, (packet, peer) => {
    if (packet.cmd === 'connect') peer.accept()
  })
  writeFileSync(file, '{}')
  const cli = run(t, [
    'bench',
    'pub',
    ...args,
    '-c',
    '1',
    '-t',
    '%u/topic',
    '-u',
    '$batch/1',
    '-b',
    '-im',
    '10',
    '-L',
    '1',
    '-so',
    file,
  ])
  const { code } = await cli.exit()
  const connections = await waitForDisconnects()
  const saved = JSON.parse(readFileSync(file, 'utf8')).benchPub
  const sent = packets.filter((p) => p.cmd === 'publish')
  const accepted =
    code === 0 &&
    saved?.topic === '%u/topic' &&
    saved.username === '$batch/1' &&
    saved.batch === true &&
    connections === 1 &&
    packets.filter((p) => p.cmd === 'connect').length === 1 &&
    sent.length === 1 &&
    sent[0].topic === '$batch/1/topic' &&
    sent[0].properties?.userProperties?.['batch-format'] === 'v1'
  if (knownNode(t, accepted, 'bench pub saves and publishes the reserved $batch/ topic after expanding %u')) return
  assert.equal(code, 1, cli.output())
  assert.equal(connections, 0)
  assert.match(cli.output(), /INVALID_BATCH_TOPIC/)
  assert.equal(readFileSync(file, 'utf8'), '{}')
  assert.deepEqual(packets, [])
})
