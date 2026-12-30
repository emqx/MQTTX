import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { broker, run, target } from '../harness'

function script(t: TestContext, code: string) {
  const dir = mkdtempSync(join(tmpdir(), 'mqttx-scenario-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'sensor.js')
  writeFileSync(file, code)
  return file
}
const flags = ['-c', '1', '-I', 'device', '-im', '5', '-rp', '0']

test('ls --scenarios lists the four built-in names', async (t) => {
  const result = await run(t, ['ls', '--scenarios']).exit()
  assert.equal(result.code, 0, result.stderr)
  for (const name of ['weather', 'smart_home', 'tesla', 'IEM']) assert.ok(result.stdout.includes(name), result.stdout)
})

for (const [name, key] of [
  ['weather', 'station_id'],
  ['smart_home', 'home_id'],
  ['tesla', 'car_id'],
  ['IEM', 'factory_id'],
]) {
  test('simulate retains a stable ' + name + ' identity and uses its default topic', async (t) => {
    const { args, packets } = await broker(t, 5, (p, peer) => {
      if (p.cmd === 'connect') peer.accept()
      if (p.cmd === 'publish') peer.send({ cmd: 'puback', messageId: p.messageId })
    })
    const cli = run(t, ['simulate', ...args, ...flags, '-sc', name, '-q', '1', '-L', '2'])
    assert.equal((await cli.exit()).code, 0, cli.output())
    const sent = packets.filter((p) => p.cmd === 'publish')
    assert.equal(sent.length, 2)
    const data = sent.map((p) => JSON.parse(p.payload.toString()))
    assert.ok(data[0][key])
    assert.equal(data[1][key], data[0][key])
    for (const p of sent) {
      assert.equal(p.topic, 'mqttx/simulate/' + name + '/device')
      assert.equal(p.qos, 1)
    }
    if (name === 'weather') assert.equal(typeof data[0].current.temp_c, 'number')
    if (name === 'smart_home') assert.equal(data[0].rooms.length, 4)
    if (name === 'tesla') assert.equal(typeof data[0].battery_level, 'number')
    if (name === 'IEM') assert.equal(typeof data[0].values.welding_equipment, 'number')
  })
}

test('simulate -f injects English Faker and the client ID in a CommonJS generator', async (t) => {
  const file = script(
    t,
    "module.exports = {name:'example', generator(faker, {clientId}) { return {topic:'test/'+clientId, message:Buffer.from([0, faker.number.int({min:255,max:255})])} }}",
  )
  const { args, packets } = await broker(t, 4, (p, peer) => {
    if (p.cmd === 'connect') peer.accept()
    if (p.cmd === 'publish') peer.send({ cmd: 'puback', messageId: p.messageId })
  })
  const cli = run(t, ['simulate', ...args, ...flags, '-f', file, '-L', '2', '-q', '1'])
  assert.equal((await cli.exit()).code, 0, cli.output())
  const sent = packets.filter((p) => p.cmd === 'publish')
  assert.equal(sent.length, 2)
  for (const p of sent) {
    assert.equal(p.topic, 'test/device')
    assert.deepEqual(p.payload, Buffer.from([0, 255]))
  }
})

test('simulate preserves Buffer ranges and literal topics returned by scripts', async (t) => {
  const file = script(
    t,
    `
    let i = 0
    const bytes = Uint8Array.of(0xa1, 0x32, 0xb2).buffer
    exports.generator = () => ({
      topic: 'devices/%c2%b0C/%sc/%i/%u',
      message: ++i === 1 ? Buffer.from(bytes, 1, 1) : Buffer.from(bytes).toString('hex', 1, 2)
    })
  `,
  )
  const { args, packets } = await broker(t, 5, (p, peer) => {
    if (p.cmd === 'connect') peer.accept()
    if (p.cmd === 'publish') peer.send({ cmd: 'puback', messageId: p.messageId })
  })
  const cli = run(t, ['simulate', ...args, ...flags, '-u', 'room', '-f', file, '-L', '2', '-q', '1'])
  assert.equal((await cli.exit()).code, 0, cli.output())
  const sent = packets.filter((p) => p.cmd === 'publish')
  assert.deepEqual(
    sent.map((p) => p.payload),
    [Buffer.from([0x32]), Buffer.from('32')],
  )
  for (const p of sent) assert.equal(p.topic, 'devices/%c2%b0C/%sc/%i/%u')
})

if (target === 'rust') {
  test(
    'simulate separates the final total from the interactive message rate',
    { skip: process.platform === 'win32' && 'Python pty requires Unix' },
    async (t) => {
      let ack: (() => void) | undefined
      const { args } = await broker(t, 5, (p, peer) => {
        if (p.cmd === 'connect') peer.accept()
        if (p.cmd === 'publish') ack = () => peer.send({ cmd: 'puback', messageId: p.messageId })
      })
      const cli = run(
        t,
        ['simulate', ...args, ...flags, '-sc', 'weather', '-q', '1', '-L', '1'],
        undefined,
        undefined,
        'xterm',
      )
      await cli.waitFor((out) => !!ack && out.includes('message rate:'))
      ack!()
      assert.equal((await cli.exit()).code, 0, cli.output())
      assert.match(cli.output(), /\nPublished total: 1, failed: 0, unknown: 0/)
    },
  )

  for (const field of ['qos: NaN', 'properties: {messageExpiryInterval: Infinity}', 'topic: null']) {
    test('simulate rejects the entire sample before publishing invalid ' + field, async (t) => {
      const file = script(t, `exports.generator = () => [{message: 'first'}, {message: 'second', ${field}}]`)
      const { args, packets } = await broker(t, 5, (p, peer) => {
        if (p.cmd === 'connect') peer.accept()
        if (p.cmd === 'publish') peer.send({ cmd: 'puback', messageId: p.messageId })
      })
      const cli = run(t, ['simulate', ...args, ...flags, '-f', file, '-q', '1', '-L', '2'])
      const result = await cli.exit()
      assert.equal(result.code, 1, cli.output())
      assert.match(result.stderr, /qos|messageExpiryInterval|topic/)
      assert.equal(packets.filter((p) => p.cmd === 'publish').length, 0)
    })
  }

  test('simulate keeps the v1.14.1 example scripts and native payload shapes compatible', async (t) => {
    const examples = join(__dirname, '../../../../scripts-example/IoT-data-scenarios')
    function shape(value: unknown): unknown {
      if (Array.isArray(value)) return value.map(shape)
      if (value !== null && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shape(v)]))
      }
      return typeof value
    }
    for (const name of ['weather', 'smart_home', 'tesla', 'IEM']) {
      const input = ['simulate', '-I', 'd1', '--preview', '--json']
      const original = await run(t, [...input, '-f', join(examples, name + '.js')]).exit()
      const native = await run(t, [...input, '-sc', name]).exit()
      assert.equal(original.code, 0, original.stderr)
      assert.equal(native.code, 0, native.stderr)
      const [legacy] = JSON.parse(original.stdout)
      const [current] = JSON.parse(native.stdout)
      assert.equal(current.topic, legacy.topic)
      assert.deepEqual(shape(current.message), shape(JSON.parse(legacy.message)), name)
    }
  })

  test('simulate rejects a missing generator before connecting', async (t) => {
    const file = script(t, 'export const defaults = {}')
    const { args, packets } = await broker(t, 5, () => assert.fail('unexpected connection'))
    const result = await run(t, ['simulate', ...args, ...flags, '-f', file, '-L', '1']).exit()
    assert.equal(result.code, 1)
    assert.match(result.stderr, /generator/)
    assert.equal(packets.length, 0)
  })

  test('simulate reproduces each device preview during concurrent publishing', async (t) => {
    const file = script(
      t,
      `export function generator(faker, {clientId, state, now, seq}) {
        state.total = (state.total || 0) + faker.number.int({min: 1, max: 50})
        return {topic: 'sensors/' + clientId, message: {now, seq, total: state.total}}
      }`,
    )
    const input = [
      'simulate',
      '-f',
      file,
      '-c',
      '2',
      '-i',
      '0',
      '-I',
      'meter-%i',
      '-im',
      '2',
      '--seed',
      '42',
      '--start-time',
      '0',
      '-q',
      '1',
      '--max-inflight',
      '1',
    ]
    const preview = await run(t, [...input, '--preview', '6', '--json']).exit()
    assert.equal(preview.code, 0, preview.stderr)
    const samples = JSON.parse(preview.stdout)
    let first: (() => void) | undefined
    const { args, packets } = await broker(t, 5, (p, peer) => {
      if (p.cmd === 'connect') peer.accept()
      if (p.cmd === 'publish') {
        // Once a device has sent six, hold its last ack until both catch up.
        const seq = JSON.parse(p.payload.toString()).seq
        if (seq < 6) peer.send({ cmd: 'puback', messageId: p.messageId })
        else {
          const ack = () => peer.send({ cmd: 'puback', messageId: p.messageId })
          if (first) {
            first()
            ack()
          } else first = ack
        }
      }
    })
    const cli = run(t, [...input, ...args, '-L', '12'])
    assert.equal((await cli.exit()).code, 0, cli.output())
    const sent = packets.filter((p) => p.cmd === 'publish')
    assert.equal(sent.length, 12)
    for (const [i, id] of ['meter-1', 'meter-2'].entries()) {
      const rows = sent.filter((p) => p.topic === 'sensors/' + id)
      assert.equal(rows.length, 6)
      rows.forEach((p, j) => assert.deepEqual(JSON.parse(p.payload.toString()), samples[i * 6 + j].message))
    }
  })

  test('simulate preserves a multi-message sample under backpressure and caps the next at -L', async (t) => {
    const file = script(
      t,
      "export function generator(f,{seq,state,now,index}) { if (seq===1) return null; state.n=(state.n||0)+1; return [{message:{n:state.n,now},qos:1,retain:true,properties:{contentType:'application/json',userProperties:{key:'new'},responseTopic:'reply',correlationData:'tag',messageExpiryInterval:45,payloadFormatIndicator:true}}, {topic:'bytes/'+index,message:new Uint8Array([0,255]),qos:0,retain:false}] }",
    )
    let release: (() => void) | undefined
    const { args, packets } = await broker(t, 5, (p, peer) => {
      if (p.cmd === 'connect')
        peer.send({ cmd: 'connack', reasonCode: 0, sessionPresent: false, properties: { receiveMaximum: 1 } })
      if (p.cmd === 'publish' && p.qos === 1) {
        const ack = () => peer.send({ cmd: 'puback', messageId: p.messageId })
        if (!release) release = ack
        else ack()
      }
    })
    const cli = run(t, [
      'simulate',
      ...args,
      ...flags,
      '-f',
      file,
      '--start-time',
      '100',
      '-L',
      '3',
      '-q',
      '2',
      '-t',
      '%sc/%c/%u',
      '-u',
      'test',
      '-up',
      'key: old',
      'other: keep',
      '-ct',
      'raw',
    ])
    const sent = () => packets.filter((p) => p.cmd === 'publish')
    await cli.waitFor(() => !!release)
    await delay(65)
    assert.equal(sent().length, 1)
    release!()
    assert.equal((await cli.exit()).code, 0, cli.output())
    const [a, b, c] = sent()
    assert.deepEqual(
      sent().map((p) => [p.topic, p.qos, p.retain]),
      [
        ['sensor/device/test', 1, true],
        ['bytes/1', 0, false],
        ['sensor/device/test', 1, true],
      ],
    )
    assert.deepEqual(JSON.parse(a.payload.toString()), { n: 1, now: 105 })
    assert.deepEqual(b.payload, Buffer.from([0, 255]))
    assert.deepEqual(JSON.parse(c.payload.toString()), { n: 2, now: 110 })
    assert.equal(a.properties?.contentType, 'application/json')
    assert.equal(a.properties?.responseTopic, 'reply')
    assert.equal(a.properties?.correlationData?.toString(), 'tag')
    assert.equal(a.properties?.messageExpiryInterval, 45)
    assert.equal(a.properties?.payloadFormatIndicator, true)
    assert.equal(a.properties?.userProperties?.key, 'new')
    assert.equal(a.properties?.userProperties?.other, 'keep')
    assert.equal(b.properties?.contentType, 'raw')
    assert.equal(b.properties?.userProperties?.key, 'old')
  })

  test('simulate resumes the unsent suffix without running the generator twice', async (t) => {
    const file = script(t, "export function generator(f, {seq}) {return [{message:'a'+seq},{message:'b'+seq}]}")
    const { args, packets } = await broker(t, 5, (p, peer) => {
      if (p.cmd === 'connect')
        peer.send({
          cmd: 'connack',
          reasonCode: 0,
          sessionPresent: peer.connection > 1,
          properties: { topicAliasMaximum: peer.connection === 1 ? 1 : 0 },
        })
      if (p.cmd === 'publish') {
        if (peer.connection === 1) peer.socket.end()
        else peer.send({ cmd: 'puback', messageId: p.messageId })
      }
    })
    const cli = run(t, [
      'simulate',
      ...args,
      '-c',
      '1',
      '-I',
      'resume',
      '-im',
      '2',
      '-rp',
      '15',
      '-f',
      file,
      '--max-inflight',
      '1',
      '-ta',
      '1',
      '-q',
      '1',
      '--no-clean',
      '-se',
      '60',
      '-L',
      '3',
    ])
    assert.equal((await cli.exit()).code, 0, cli.output())
    const sent = packets.filter((p) => p.cmd === 'publish')
    assert.deepEqual(
      sent.map((p) => [p.payload.toString(), p.properties?.topicAlias]),
      [
        ['a1', 1],
        ['a1', undefined],
        ['b1', undefined],
        ['a2', undefined],
      ],
    )
    assert.equal(sent[0].messageId, sent[1].messageId)
    assert.equal(sent[1].dup, true)
  })

  test('simulate clears the old topic alias when a sample finishes after reconnect', async (t) => {
    const file = script(
      t,
      `
        const fs = require('fs')
        exports.generator = (faker, { seq }) => {
          console.log('in progress', seq)
          while (!fs.existsSync(__filename + '.ready')) {}
          return [{ message: 'a' + seq }, { message: 'b' + seq }]
        }
      `,
    )
    let disconnect: () => void
    const { args, packets } = await broker(t, 5, (p, peer) => {
      if (p.cmd === 'connect') {
        disconnect = () => peer.socket.end()
        peer.send({
          cmd: 'connack',
          reasonCode: 0,
          sessionPresent: false,
          properties: { topicAliasMaximum: peer.connection === 1 ? 1 : 0 },
        })
      }
      if (p.cmd === 'publish') peer.send({ cmd: 'puback', messageId: p.messageId })
    })
    const cli = run(t, [
      'simulate',
      ...args,
      '-c',
      '1',
      '-im',
      '5',
      '-rp',
      '15',
      '-f',
      file,
      '-ta',
      '1',
      '-q',
      '1',
      '-L',
      '2',
    ])
    await cli.waitFor((out) => out.includes('in progress 1'))
    disconnect!()
    await cli.waitFor((out) => out.includes('Reconnected'))
    writeFileSync(file + '.ready', '')
    assert.equal((await cli.exit()).code, 0, cli.output())
    const sent = packets.filter((p) => p.cmd === 'publish')
    assert.deepEqual(
      sent.map((p) => p.payload.toString()),
      ['a1', 'b1'],
    )
    for (const p of sent) assert.equal(p.properties?.topicAlias, undefined)
  })

  for (const { label, disconnect, failure, expected } of [
    { label: 'exception after PUBACK', failure: "throw Error('late failure')", expected: /late failure/ },
    {
      label: 'exception after disconnect',
      disconnect: true,
      failure: "throw Error('late failure')",
      expected: /late failure/,
    },
    {
      label: 'invalid final frame after PUBACK',
      failure: `
        const message = Array.from({ length: 512 }, (_, i) => i)
        return [...Array.from({ length: 300 }, () => ({ message })), { message: 'bad', qos: 3 }]
      `,
      expected: /Expected qos/,
    },
  ]) {
    test('simulate checks a pending sample at -L for an ' + label, async (t) => {
      const file = script(
        t,
        `
        const fs = require('fs')
        let calls = 0
        exports.generator = (faker, {clientId}) => {
          if (++calls === 1) {
            console.log('first sample')
            while (!fs.existsSync(__filename + '.send')) {}
            return { message: 'only packet' }
          }
          console.log('pending sample', clientId)
          while (!fs.existsSync(__filename + '.fail')) {}
          ${failure}
        }
      `,
      )
      const drop = new Map<string, () => void>()
      let ack: (() => void) | undefined
      const { args, packets } = await broker(t, 5, (p, peer) => {
        if (p.cmd === 'connect') {
          drop.set(p.clientId, () => peer.socket.end())
          peer.accept()
        }
        if (p.cmd === 'publish') ack = () => peer.send({ cmd: 'puback', messageId: p.messageId })
      })
      const cli = run(t, [
        'simulate',
        ...args,
        '-f',
        file,
        '-c',
        '2',
        '-i',
        '0',
        '-im',
        '5',
        '-I',
        'd-%i',
        '-q',
        '1',
        '-rp',
        '0',
        '-L',
        '1',
      ])
      await cli.waitFor((out) => out.includes('first sample'))
      // Let both devices become due before the first reply fills the last slot.
      await delay(60)
      writeFileSync(file + '.send', '')
      await cli.waitFor((out) => !!ack && /pending sample d-\d/.test(out))
      const id = /pending sample (d-\d)/.exec(cli.output())![1]
      if (disconnect) {
        drop.get(id)!()
        await cli.waitFor((out) => out.includes(id + ', Connection closed'))
        // A worker failure must stop other clients even while their ACK is outstanding.
      } else {
        ack!()
        await delay(30)
      }
      writeFileSync(file + '.fail', '')
      const result = await cli.exit()
      assert.equal(result.code, 1, cli.output())
      assert.match(result.stderr, expected)
      assert.ok(result.stderr.includes(id))
      assert.doesNotMatch(cli.output(), /reaching the limit/)
      assert.equal(packets.filter((p) => p.cmd === 'publish').length, 1)
    })
  }

  test('simulate stops every device on an uncaught generator exception', async (t) => {
    const file = script(
      t,
      "exports.generator=(faker,{index})=>{if(index===2) throw Error('broken device'); return null}",
    )
    const { args, packets } = await broker(t, 5, (p, peer) => {
      if (p.cmd === 'connect') peer.accept()
    })
    const cli = run(t, [
      'simulate',
      ...args,
      '-f',
      file,
      '-c',
      '3',
      '-i',
      '0',
      '-im',
      '5',
      '-I',
      'device-%i',
      '-L',
      '2',
    ])
    assert.equal((await cli.exit()).code, 1, cli.output())
    assert.match(cli.output(), /broken device/)
    assert.equal(packets.filter((p) => p.cmd === 'publish').length, 0)
  })
}
