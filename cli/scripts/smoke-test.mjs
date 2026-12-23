// Checks a packaged CLI binary, mainly the parts that packaging can break: built-in scenarios,
// scripts and schemas loaded from disk, and native or compressed dependencies.
// Run from cli/, after building it: node scripts/smoke-test.mjs <binary>
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import mqttPacket from 'mqtt-packet'

const binary = resolve(process.argv[2])
const cwd = mkdtempSync(join(tmpdir(), 'mqttx-smoke-'))
const options = { cwd, timeout: 60000, env: { ...process.env, FORCE_COLOR: '0', HOME: cwd, USERPROFILE: cwd } }
const run = promisify(execFile)
const version = JSON.parse(readFileSync('package.json')).version
assert.equal((await run(binary, ['-v'], options)).stdout.split(/\r?\n/)[0], version)
const help = await run(process.execPath, [resolve('bin/index.js'), '--help'], options)
assert.deepEqual(await run(binary, ['--help'], options), help)

let port = 1883
let broker
// Topics whose subscriber has confirmed a message.
const acknowledged = new Set()
// Linux jobs run EMQX. Containers are not available on the other runners.
if (process.platform !== 'linux') {
  const subscribers = new Map()
  broker = createServer((socket) => {
    const parser = mqttPacket.parser({ protocolVersion: 5 })
    const write = (packet, target = socket) => target.write(mqttPacket.generate(packet, { protocolVersion: 5 }))
    socket.on('data', (data) => parser.parse(data))
    socket.on('error', (error) => {
      if (error.code !== 'ECONNRESET') throw error
    })
    socket.on('close', () => subscribers.delete(socket))
    parser.on('packet', (packet) => {
      if (packet.cmd === 'connect') write({ cmd: 'connack', reasonCode: 0, sessionPresent: false })
      if (packet.cmd === 'subscribe') {
        const [{ topic, qos }] = packet.subscriptions
        assert.equal(qos, 1)
        subscribers.set(socket, topic)
        write({ cmd: 'suback', messageId: packet.messageId, granted: [qos] })
      }
      if (packet.cmd === 'publish') {
        assert.equal(packet.qos, 1)
        for (const [target, topic] of subscribers) if (topic === packet.topic) write(packet, target)
        write({ cmd: 'puback', messageId: packet.messageId })
      }
      if (packet.cmd === 'puback') acknowledged.add(subscribers.get(socket))
      if (packet.cmd === 'disconnect') socket.end()
    })
  })
  broker.listen(0, '127.0.0.1')
  await once(broker, 'listening')
  port = broker.address().port
}

const write = (name, content) => writeFileSync(join(cwd, name), content)
write('reading.proto', 'syntax = "proto3";\nmessage Reading { int32 id = 1; string name = 2; }\n')
write(
  'reading.avsc',
  '{"type":"record","name":"Reading","fields":[{"name":"id","type":"int"},{"name":"name","type":"string"}]}',
)
write('message.txt', 'from-a-file')
write(
  'custom.js',
  `module.exports = {
    name: 'custom', author: 'MQTTX', dataFormat: 'JSON', version: '0.0.1', description: 'Smoke test',
    generator: (faker) => ({ message: JSON.stringify({ custom_id: faker.string.uuid() }) }),
  }`,
)

const reading = ['-m', '{"id":7,"name":"boiler"}']
const protobuf = ['-Pp', 'reading.proto', '-Pmn', 'Reading']
const simulate = (...source) => ['simulate', ...source, '-c', '1', '-L', '1']
// name: [subscribe options, publish command, text that the subscriber must print once]
const cases = {
  text: [[], ['pub', '-m', 'mqttx-round-trip'], 'mqttx-round-trip'],
  file: [[], ['pub', '--file-read', 'message.txt'], 'from-a-file'],
  json: [['-f', 'json'], ['pub', '-f', 'json', ...reading], '"boiler"'],
  cbor: [['-f', 'cbor'], ['pub', '-f', 'cbor', ...reading], '"boiler"'],
  msgpack: [['-f', 'msgpack'], ['pub', '-f', 'msgpack', ...reading], '"boiler"'],
  protobuf: [protobuf, ['pub', ...protobuf, ...reading], '"boiler"'],
  avro: [['-Ap', 'reading.avsc'], ['pub', '-Ap', 'reading.avsc', ...reading], '"boiler"'],
  IEM: [[], simulate('-sc', 'IEM'), '"factory_id":'],
  smart_home: [[], simulate('-sc', 'smart_home'), '"home_id":'],
  tesla: [[], simulate('-sc', 'tesla'), '"car_id":'],
  weather: [[], simulate('-sc', 'weather'), '"station_id":'],
  'custom script': [[], simulate('-f', 'custom.js'), '"custom_id":'],
}

async function check([name, [subscribe, [command, ...publish], expected]]) {
  const topic = `${basename(cwd)}/${name}`
  const connection = ['-h', '127.0.0.1', '-p', String(port), '-q', '1', '-t', topic]
  const sub = spawn(binary, ['sub', ...connection, ...subscribe], options)
  let log = ''
  for (const stream of [sub.stdout, sub.stderr]) stream.on('data', (chunk) => (log += chunk))
  const waitFor = async (text) => {
    for (let i = 0; i < 300 && sub.exitCode === null; i++) {
      if (log.includes(text)) return
      await delay(100)
    }
    throw Error(`${name}: the subscriber never printed ${text}:\n${log}`)
  }
  try {
    await waitFor('Subscribed to')
    await run(binary, [command, ...connection, ...publish], options)
    await waitFor(expected)
    // Catch a second message, for example when a scenario ignores its limit.
    await delay(500)
    assert.equal(log.split(expected).length - 1, 1, `${name}: expected one message:\n${log}`)
    assert.match(log, /qos: 1\b/)
    if (broker) assert(acknowledged.has(topic), `${name}: the subscriber did not confirm the message`)
  } finally {
    sub.kill()
  }
}

try {
  // A few at a time, so that slow runners do not hit the timeouts.
  const pending = Object.entries(cases)
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (pending.length) await check(pending.shift())
    }),
  )
  console.log(`Verified ${version}: identical help and QoS 1 round trips for ${Object.keys(cases).join(', ')}`)
} finally {
  broker?.close()
}
