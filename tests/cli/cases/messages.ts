import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { isDeepStrictEqual } from 'node:util'
import { broker, knownNode, run, target } from '../harness'

function directory(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'mqttx messages-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

async function publisher(t: TestContext) {
  const { args, packets } = await broker(t, 5, (p, peer) => {
    if (p.cmd === 'connect') peer.accept()
    if (p.cmd === 'publish' && p.qos === 1) peer.send({ cmd: 'puback', messageId: p.messageId })
  })
  return {
    args: ['pub', ...args, '-q', '1', '-t', 'messages'],
    packets,
    sent: () => packets.filter((p) => p.cmd === 'publish').map((p) => Buffer.from(p.payload)),
  }
}

async function subscriber(t: TestContext, messages: Buffer[], flags: string[], close = false) {
  const { args } = await broker(t, 5, (p, peer) => {
    if (p.cmd === 'connect') peer.accept()
    if (p.cmd === 'subscribe') {
      peer.send({ cmd: 'suback', messageId: p.messageId, granted: [0] })
      for (const payload of messages) {
        peer.send({ cmd: 'publish', topic: 'messages', payload, qos: 0, dup: false, retain: false })
      }
      if (close) peer.socket.end()
    }
  })
  return run(t, ['sub', ...args, '-t', 'messages', '--output-mode', 'clean', '-rp', '0', ...flags])
}

// Node starts publishing its queue on CONNACK. Terminate its last line in the
// same write so split2 needn't wait for EOF. Rust also exercises EOF flushing.
function pipedLines(lines: string) {
  return target === 'node' ? lines + '\n' : lines
}

test('pub line mode applies -f per nonempty piped line for all spellings', async (t) => {
  const { args, sent } = await publisher(t)
  for (const flags of [['-lm'], ['--line-mode'], ['-s', '-M']]) {
    const cli = run(t, [...args, ...flags, '-f', 'hex'], undefined, pipedLines('00 ff\r\n\r\n80 0a'))
    assert.equal((await cli.exit()).code, 0, cli.output())
  }
  const messages = sent()
  const literal = [Buffer.from('00 ff'), Buffer.from('80 0a')]
  if (knownNode(t, isDeepStrictEqual(messages, [literal, literal, literal].flat()), 'piped lines ignore -f hex')) return
  const decoded = [Buffer.from([0, 255]), Buffer.from([128, 10])]
  assert.deepEqual(messages, [decoded, decoded, decoded].flat())
})

test('pub line mode finishes an empty pipe and validates the last line before CONNECT', async (t) => {
  // A Node empty pipe can stay connected indefinitely. Close immediately
  // after CONNACK so that a hang or a crash cannot pass this test.
  const emptyPeer = await broker(t, 5, (packet, peer) => {
    if (packet.cmd === 'connect') {
      peer.accept()
      peer.socket.end()
    }
  })
  const exits = []
  for (const input of ['', '\r\n\n']) {
    const empty = run(t, ['pub', ...emptyPeer.args, '-t', 'messages', '--line-mode', '-rp', '0'], undefined, input)
    const { code, stderr } = await empty.exit()
    if (code !== 0) assert.match(stderr, /Connection closed before publishing completed/)
    exits.push(code)
  }
  const { args, packets, sent } = await publisher(t)
  const invalid = run(t, [...args, '-lm', '-f', 'json'], undefined, '{}\n\ninvalid\n')
  const result = await invalid.exit()
  if (
    knownNode(
      t,
      isDeepStrictEqual(exits, [1, 1]) &&
        isDeepStrictEqual(
          emptyPeer.packets.map((p) => p.cmd),
          ['connect', 'connect'],
        ) &&
        result.code === 0 &&
        isDeepStrictEqual(sent(), [Buffer.from('{}'), Buffer.from('invalid')]),
      'empty pipes connect and piped -f json publishes the invalid line unchanged',
    )
  )
    return
  assert.deepEqual(exits, [0, 0])
  assert.deepEqual(emptyPeer.packets, [])
  assert.equal(result.code, 1, invalid.output())
  assert.match(invalid.output(), /Line 3/)
  assert.deepEqual(packets, [])
})

test('pub line mode keeps --file-read as a single message', async (t) => {
  const path = join(directory(t), 'data')
  writeFileSync(path, 'one\ntwo\n')
  const { args, sent } = await publisher(t)
  const cli = run(t, [...args, '-lm', '--file-read', path], undefined, 'ignored\n')
  assert.equal((await cli.exit()).code, 0, cli.output())
  assert.deepEqual(sent(), [Buffer.from('one\ntwo\n')])
})

test('sub --file-save numbers each payload without replacing existing files', async (t) => {
  const dir = directory(t)
  const path = join(dir, 'my.trace.bin')
  writeFileSync(path, 'base')
  writeFileSync(join(dir, 'my.trace(5).bin'), 'prior')
  writeFileSync(join(dir, 'other-my.trace(10).bin'), 'unrelated')
  writeFileSync(join(dir, 'my.trace(+20).bin'), 'unrelated')
  const existing = new Set(readdirSync(dir))
  const bytes = Buffer.from([0, 255, 128, 10])
  const sub = await subscriber(t, [bytes, Buffer.alloc(0)], ['--file-save', path])
  await sub.waitFor(() => sub.stdout.match(/^}$/gm)?.length === 2)
  const created = readdirSync(dir)
    .filter((name) => !existing.has(name))
    .sort()
  assert.equal(created.length, 2)
  assert.deepEqual(readFileSync(join(dir, created[0])), bytes)
  assert.deepEqual(readFileSync(join(dir, created[1])), Buffer.alloc(0))
  assert.equal(readFileSync(join(dir, 'my.trace(+20).bin'), 'utf8'), 'unrelated')
  assert.equal(readFileSync(join(dir, 'other-my.trace(10).bin'), 'utf8'), 'unrelated')
  assert.equal(readFileSync(path, 'utf8'), 'base')
  assert.equal(readFileSync(join(dir, 'my.trace(5).bin'), 'utf8'), 'prior')
  const payloads = sub.stdout
    .trim()
    .split(/\n(?=\{)/)
    .map((line) => JSON.parse(line).payload)
  assert.deepEqual(payloads, [bytes.toJSON(), Buffer.alloc(0).toJSON()])
  if (
    knownNode(
      t,
      isDeepStrictEqual(created, ['my.trace(11).bin', 'my.trace(12).bin']),
      'file numbering matches an unrelated filename suffix',
    )
  )
    return
  assert.deepEqual(created, ['my.trace(6).bin', 'my.trace(7).bin'])
})

test('sub --file-save writes unformatted bytes to a new text file and respects explicit formats', async (t) => {
  const dir = directory(t)
  const bytes = Buffer.from([0, 255, 128])
  for (const [name, format] of [
    ['formatted.bin', 'base64'],
    ['binary.txt', 'binary'],
    ['raw.txt', ''],
  ]) {
    const file = join(dir, name)
    const sub = await subscriber(t, [bytes], ['--file-save', file, ...(format ? ['-f', format] : [])])
    await sub.waitFor(() => sub.stdout.trimEnd().endsWith('}'))
    const output = JSON.parse(sub.stdout)
    assert.deepEqual(
      output.payload,
      format === 'binary' ? bytes.toJSON() : bytes.toString(format === 'base64' ? 'base64' : 'utf8'),
    )
    assert.deepEqual(output.packet.payload, bytes.toJSON())
    const saved = readFileSync(file)
    if (
      !format &&
      knownNode(
        t,
        saved.equals(Buffer.from('00efbfbdefbfbd', 'hex')),
        'file-save without a format replaces invalid UTF-8 in .txt files',
      )
    )
      return
    assert.deepEqual(saved, format === 'base64' ? Buffer.from(bytes.toString('base64')) : bytes)
  }
})

// Fixed MQTT payloads from Node v1.14.1's payloadCodecLoading.test.ts.
const proto = 'syntax = "proto3"; message SensorData { string deviceId = 1; double value = 3; int64 timestamp = 4; }'
const avro = JSON.stringify({
  type: 'record',
  name: 'SensorData',
  fields: [
    { name: 'deviceId', type: 'string' },
    { name: 'sensorType', type: 'string' },
    { name: 'value', type: 'double' },
    { name: 'timestamp', type: 'long' },
  ],
})

for (const fixture of [
  { name: 'Protobuf', file: 'sensor.proto', schema: proto, json: '{"deviceId":"hi"}', hex: '0a026869' },
  {
    name: 'Avro',
    file: 'sensor.avsc',
    schema: avro,
    json: '{"deviceId":"hi","sensorType":"","value":0,"timestamp":0}',
    hex: '04686900000000000000000000',
  },
]) {
  test(fixture.name + ' publishes the v1.14.1 wire bytes', async (t) => {
    const path = join(directory(t), fixture.file)
    writeFileSync(path, fixture.schema)
    const flags = fixture.schema === proto ? ['-Pp', path, '-Pmn', 'SensorData'] : ['-Ap', path]
    const { args, sent } = await publisher(t)
    const cli = run(t, [...args, ...flags, '-m', fixture.json])
    assert.equal((await cli.exit()).code, 0, cli.output())
    assert.deepEqual(sent(), [Buffer.from(fixture.hex, 'hex')])
  })

  test(fixture.name + ' line mode, decoded --file-save and clean raw packet', async (t) => {
    const dir = directory(t)
    const path = join(dir, fixture.file)
    const save = join(dir, 'capture.json')
    writeFileSync(path, fixture.schema)
    const flags =
      fixture.schema === proto
        ? ['--protobuf-path', path, '--protobuf-message-name', 'SensorData']
        : ['--avsc-path', path]
    const { args, sent } = await publisher(t)
    const input = Buffer.from(fixture.json).toString('base64')
    const cli = run(
      t,
      [...args, ...flags, '--line-mode', '-f', 'base64'],
      undefined,
      pipedLines([input, input].join('\n')),
    )
    assert.equal((await cli.exit()).code, 0, cli.output())
    const wire = Buffer.from(fixture.hex, 'hex')
    const sub = await subscriber(t, [wire], [...flags, '-f', 'json', '--file-save', save])
    await sub.waitFor(() => sub.stdout.trimEnd().endsWith('}'))
    const { payload, packet } = JSON.parse(sub.stdout)
    const saved = readFileSync(save, 'utf8')
    assert.deepEqual(JSON.parse(saved), JSON.parse(fixture.json))
    assert.deepEqual(packet.payload, wire.toJSON())
    const literal = Buffer.from(input)
    if (
      knownNode(
        t,
        isDeepStrictEqual(sent(), [literal, literal]) && payload === wire.toString('utf8'),
        'piped pub ignores both -f and schema while clean sub uses the undecoded wire data',
      )
    )
      return
    assert.deepEqual(sent(), [wire, wire])
    assert.deepEqual(JSON.parse(payload), JSON.parse(fixture.json))
    assert.equal(saved, payload)
  })
}

test('invalid schema and file flags fail before connecting', async (t) => {
  const dir = directory(t)
  const path = join(dir, 'sensor.proto')
  const out = join(dir, 'decoded.json')
  const missing = join(dir, 'missing', 'out.bin')
  const wire = Buffer.from('0a026869', 'hex')
  writeFileSync(path, proto)
  const rows = []
  for (const flags of [
    ['pub', '-Pp', path],
    ['sub', '--protobuf-message-name', 'SensorData'],
    ['pub', '-Pp', path, '-Pmn', 'Missing'],
    ['sub', '-Pp', path, '-Pmn', 'SensorData', '-Ap', path, '--file-save', out],
    ['sub', '-Ap', path],
    ['sub', '--file-save', path, '--file-write', path],
    ['sub', '--file-save', missing],
  ]) {
    const { args, packets } = await broker(t, 5, (packet, peer) => {
      if (packet.cmd === 'connect') peer.accept()
      if (packet.cmd === 'subscribe') {
        peer.send({ cmd: 'suback', messageId: packet.messageId, granted: [0] })
        peer.send({ cmd: 'publish', topic: 'messages', payload: wire, qos: 0, dup: false, retain: false })
        peer.socket.end()
      }
    })
    const extra = flags[0] === 'pub' ? ['-m', '{}'] : ['--output-mode', 'clean']
    const cli = run(t, [...flags, ...args, '-t', 'messages', '-rp', '0', ...extra])
    const { code, stdout, stderr } = await cli.exit()
    if (stdout) {
      const display = JSON.parse(stdout)
      assert.equal(display.payload, wire.toString())
      assert.deepEqual(display.packet.payload, wire.toJSON())
    }
    const events = packets.map((p) => (p.cmd === 'publish' ? 'pub=' + p.payload.toString() : p.cmd))
    rows.push({ code, events, stdout, stderr })
  }
  assert.equal(readFileSync(path, 'utf8'), proto)
  assert.ok(!existsSync(missing))
  assert.match(rows[5].stderr, /--file-write/)
  assert.match(rows[5].stderr, /--file-save/)
  const observed = rows.map(({ code, events }) => [code, ...events])
  const late = isDeepStrictEqual(observed, [
    [0, 'connect', 'pub={}', 'disconnect'],
    [0, 'connect', 'subscribe'],
    [1, 'connect'],
    [0, 'connect', 'subscribe'],
    [1, 'connect', 'subscribe'],
    [1],
    [1, 'connect', 'subscribe'],
  ])
  if (target === 'node' && late) {
    assert.ok(rows[1].stdout && rows[3].stdout)
    assert.match(rows[2].stderr, /no such type: Missing/)
    assert.deepEqual(JSON.parse(readFileSync(out, 'utf8')), { deviceId: 'hi' })
    assert.match(rows[4].stderr, /Schema not following JSON format/)
    assert.match(rows[6].stderr, /ENOENT.*out\.bin/)
  }
  if (knownNode(t, late, 'incomplete schema options are ignored and validation can occur after CONNECT or SUBSCRIBE'))
    return
  assert.ok(!existsSync(out))
  for (const row of rows) {
    assert.equal(row.code, 1, row.stderr)
    assert.deepEqual(row.events, [])
    assert.equal(row.stdout, '')
  }
})

test('Protobuf resolves local imports and preserves large integer IDs in both directions', async (t) => {
  const dir = directory(t)
  const path = join(dir, 'event.proto')
  writeFileSync(join(dir, 'id.proto'), 'syntax = "proto3"; package sensor; message Id { uint64 id = 1; }')
  writeFileSync(
    path,
    'syntax = "proto3"; package sensor; import "id.proto"; message Event { Id device = 1; double n = 2; }',
  )
  const { args, sent, packets } = await publisher(t)
  const cli = run(t, [...args, '-Pp', path, '-Pmn', 'Event', '-m', '{"device":{"id":18446744073709551615},"n":1.20}'])
  assert.equal((await cli.exit()).code, 0, cli.output())
  const wire = Buffer.from('0a0b08ffffffffffffffffff0111333333333333f33f', 'hex')
  const output = join(dir, 'decoded.json')
  const sub = await subscriber(t, [wire], ['-Pp', path, '-Pmn', 'sensor.Event', '--file-save', output])
  await sub.waitFor(() => sub.stdout.trimEnd().endsWith('}'))
  const { payload, packet } = JSON.parse(sub.stdout)
  const decoded = { device: { id: '18446744073709551615' }, n: 1.2 }
  assert.deepEqual(JSON.parse(readFileSync(output, 'utf8')), decoded)
  assert.deepEqual(packet.payload, wire.toJSON())
  const publishId = (id: string) =>
    run(t, [...args, '-Pp', path, '-Pmn', 'Event', '-m', '{"device":{"id":' + id + '}}'])
  for (const id of ['9007199254740993.0', '9.007199254740993e15']) {
    const decimal = publishId(id)
    assert.equal((await decimal.exit()).code, 0, decimal.output())
  }
  const invalid = []
  for (const id of ['18446744073709551616', '18446744073709551616.0', '1.0000000000000000001']) {
    invalid.push((await publishId(id).exit()).code)
  }
  const connections = packets.filter((p) => p.cmd === 'connect').length
  const rounded = '0a09088080808080808010'
  if (
    knownNode(
      t,
      isDeepStrictEqual(invalid, [0, 0, 0]) &&
        connections === 6 &&
        payload === wire.toString('utf8') &&
        isDeepStrictEqual(
          sent().map((bytes) => bytes.toString('hex')),
          ['0a02080011333333333333f33f', rounded, rounded, '0a020800', '0a020800', '0a020801'],
        ),
      'Protobuf uint64 inputs round or wrap to zero and clean sub skips schema decoding',
    )
  )
    return
  const exact = Buffer.from('0a09088180808080808010', 'hex')
  assert.deepEqual(sent(), [wire, exact, exact])
  assert.deepEqual(JSON.parse(payload), decoded)
  assert.deepEqual(invalid, [1, 1, 1])
  assert.equal(connections, 3)
})

test('Protobuf accepts quoted integral decimals and exponents only in range', async (t) => {
  const path = join(directory(t), 'reading.proto')
  writeFileSync(path, 'syntax = "proto3"; message Reading { uint64 id = 1; string label = 2; }')
  const { args, packets, sent } = await publisher(t)
  const valid = ['9007199254740993.0', '9.007199254740993e15']
  const invalid = ['1.2.3e2', '1.0000000000000000001', '18446744073709551616.0']
  const results = []
  for (const id of [...valid, ...invalid]) {
    const body = JSON.stringify({ id, label: '1.23e2' })
    const cli = run(t, [...args, '-Pp', path, '-Pmn', 'Reading', '-m', body])
    results.push(await cli.exit())
  }
  const events = packets.map((p) => p.cmd)
  if (
    knownNode(
      t,
      results.every(
        ({ code, stdout, stderr }) =>
          code === 1 && !stdout && /Message serialization error: id: integer\|Long expected/.test(stderr),
      ) && isDeepStrictEqual(events, Array(results.length).fill('connect')),
      'Protobuf rejects quoted uint64 decimals and exponents after CONNECT',
    )
  )
    return
  for (const [index, result] of results.entries()) {
    assert.equal(result.code, index < valid.length ? 0 : 1, result.stderr)
  }
  assert.equal(events.filter((cmd) => cmd === 'connect').length, valid.length)
  const wire = Buffer.from('0881808080808080101206312e32336532', 'hex')
  assert.deepEqual(sent(), [wire, wire])
})

test('Avro never wraps integers on overflow or rounds 64-bit IDs', async (t) => {
  const path = join(directory(t), 'long.avsc')
  writeFileSync(path, '"long"')
  const { args, sent, packets } = await publisher(t)
  const limit = '9223372036854775807'
  const cli = run(t, [...args, '-Ap', path, '-m', limit])
  const result = await cli.exit()
  const wire = Buffer.from('feffffffffffffffff01', 'hex')
  const sub = await subscriber(t, [wire], ['-Ap', path])
  const rejected = target === 'node' && result.code === 1 && /invalid "long": 9223372036854776000/.test(result.stderr)
  if (rejected) {
    const { code, stdout, stderr } = await sub.exit()
    assert.equal(code, 1, sub.output())
    assert.equal(stdout, '')
    assert.match(stderr, /Unable to deserialize avro encoded buffer: potential precision loss/)
  } else {
    assert.equal(result.code, 0, cli.output())
    await sub.waitFor(() => sub.stdout.trimEnd().endsWith('}'))
    const { payload, packet } = JSON.parse(sub.stdout)
    assert.equal(payload, limit)
    assert.deepEqual(packet.payload, wire.toJSON())
  }
  for (const [type, value] of [
    ['long', '9223372036854775808'],
    ['int', '2147483648'],
  ]) {
    writeFileSync(path, JSON.stringify(type))
    const overflow = run(t, [...args, '-Ap', path, '-m', value])
    assert.equal((await overflow.exit()).code, 1, overflow.output())
    assert.match(overflow.output(), rejected ? new RegExp('invalid "' + type + '"') : /Cannot encode Avro/)
  }
  const connections = packets.filter((p) => p.cmd === 'connect').length
  if (
    knownNode(
      t,
      rejected && connections === 3 && sent().length === 0,
      'Avro rejects the largest valid signed long on both encode and decode after connecting',
    )
  )
    return
  assert.deepEqual(sent(), [wire])
  assert.equal(connections, 1)
})

test('Avro rejects float overflow before publishing and round-trips an in-range float', async (t) => {
  const path = join(directory(t), 'float.avsc')
  writeFileSync(path, '"float"')
  const flags = ['-Ap', path]
  const { args, sent, packets } = await publisher(t)
  const valid = run(t, [...args, ...flags, '-m', '1.25'])
  assert.equal((await valid.exit()).code, 0, valid.output())
  const wire = Buffer.from('0000a03f', 'hex')
  assert.deepEqual(sent(), [wire])
  const sub = await subscriber(t, [wire], flags)
  await sub.waitFor(() => sub.stdout.trimEnd().endsWith('}'))
  assert.equal(JSON.parse(sub.stdout).payload, target === 'node' ? wire.toString() : '1.25')
  const overflow = run(t, [...args, ...flags, '-m', '1e40'])
  const result = await overflow.exit()
  const connects = packets.filter((p) => p.cmd === 'connect').length
  if (
    knownNode(
      t,
      result.code === 0 && connects === 2 && isDeepStrictEqual(sent(), [wire, Buffer.from('0000807f', 'hex')]),
      'Avro float overflow publishes positive infinity',
    )
  )
    return
  assert.equal(result.code, 1, overflow.output())
  assert.match(result.stderr, /Avro.*out of range/)
  assert.equal(connects, 1)
  assert.deepEqual(sent(), [wire])
})

test('sub rejects a truncated Protobuf message and trailing Avro data before writing', async (t) => {
  const dir = directory(t)
  const path = join(dir, 'schema')
  const out = join(dir, 'output.json')
  // Exercise both errors before reporting the Node exception.
  writeFileSync(path, '"long"')
  const trailing = await subscriber(t, [Buffer.from('0204', 'hex')], ['-Ap', path, '--file-save', out])
  const avroError = await trailing.exit()
  assert.equal(avroError.code, 1, trailing.output())
  assert.equal(avroError.stdout, '')
  assert.match(
    avroError.stderr,
    target === 'node'
      ? /Unable to deserialize avro encoded buffer: trailing data/
      : /Cannot decode Avro message: trailing data/,
  )
  assert.ok(!existsSync(out))

  writeFileSync(path, proto)
  const wire = Buffer.from('0a066869', 'hex')
  const sub = await subscriber(t, [wire], ['-Pp', path, '-Pmn', 'SensorData', '--file-save', out], true)
  const { code, stdout, stderr } = await sub.exit()
  if (target === 'node' && code === 0) {
    const display = JSON.parse(stdout)
    assert.deepEqual(display.packet.payload, wire.toJSON())
    assert.equal(display.payload, wire.toString())
  }
  if (
    knownNode(
      t,
      code === 0 && existsSync(out) && readFileSync(out, 'utf8') === '{"deviceId":"hi"}',
      'Protobuf string length six with only two available bytes is accepted as hi',
    )
  )
    return
  assert.equal(code, 1, sub.output())
  assert.equal(stdout, '')
  assert.match(stderr, /Cannot decode Protobuf message.*buffer underflow/)
  assert.ok(!existsSync(out))
})

test('Protobuf checks required fields in repeated proto2 submessages', async (t) => {
  const path = join(directory(t), 'event.proto')
  writeFileSync(
    path,
    'syntax = "proto2"; message Id { required string id = 1; } message Event { repeated Id ids = 1; }',
  )
  const flags = ['-Pp', path, '-Pmn', 'Event']
  const { args, packets } = await publisher(t)
  const cli = run(t, [...args, ...flags, '-m', '{"ids":[{}]}'])
  assert.equal((await cli.exit()).code, 1, cli.output())
  assert.match(
    cli.output(),
    target === 'node' ? /Message serialization error: ids\.id: string expected/ : /required.*Id\.id/,
  )
  const sub = await subscriber(t, [Buffer.from('0a00', 'hex')], flags)
  assert.equal((await sub.exit()).code, 1, sub.output())
  assert.equal(sub.stdout, '')
  assert.match(
    sub.output(),
    target === 'node' ? /Message deserialization error: missing required 'id'/ : /required.*Id\.id/,
  )
  if (
    knownNode(
      t,
      isDeepStrictEqual(
        packets.map((p) => p.cmd),
        ['connect'],
      ),
      'proto2 required fields are checked after opening a publisher connection',
    )
  )
    return
  assert.deepEqual(packets, [])
})

test(
  'interactive -lm applies the same Protobuf schema as a pipe',
  { skip: process.platform === 'win32' && 'Python pty requires Unix' },
  async (t) => {
    const path = join(directory(t), 'sensor.proto')
    writeFileSync(path, proto)
    const { args, sent } = await publisher(t)
    const cli = run(t, [...args, '-lm', '-Pp', path, '-Pmn', 'SensorData'], undefined, undefined, 'dumb')
    await cli.waitFor((out) => out.includes('Connected'))
    cli.type('{"deviceId":"hi"}\n')
    await cli.waitFor(() => sent().length > 0)
    assert.deepEqual(sent(), [Buffer.from('0a026869', 'hex')])
  },
)
