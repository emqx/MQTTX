// Run from cli/, so that imports resolve there: node --input-type=module - <binary> < ../scripts/smoke-test-cli.mjs
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import mqttPacket from 'mqtt-packet'

const binary = resolve(process.argv[2])
const cwd = mkdtempSync(join(tmpdir(), 'mqttx-smoke-'))
const options = { cwd, timeout: 30000, env: { ...process.env, FORCE_COLOR: '0', HOME: cwd, USERPROFILE: cwd } }
const run = promisify(execFile)
const version = JSON.parse(readFileSync('package.json')).version
assert.equal((await run(binary, ['-v'], options)).stdout.split(/\r?\n/)[0], version)
const help = await run(process.execPath, [resolve('bin/index.js'), '--help'], options)
assert.deepEqual(await run(binary, ['--help'], options), help)

const topic = 'mqttx/ci/smoke'
let port = 1883
let broker
if (process.platform !== 'linux') {
  const subscribers = new Set()
  broker = createServer((socket) => {
    const parser = mqttPacket.parser({ protocolVersion: 5 })
    const write = (packet) => socket.write(mqttPacket.generate(packet, { protocolVersion: 5 }))
    socket.on('data', (data) => parser.parse(data))
    socket.on('error', (error) => {
      if (error.code !== 'ECONNRESET') throw error
    })
    socket.on('close', () => subscribers.delete(socket))
    parser.on('packet', (packet) => {
      if (packet.cmd === 'connect') write({ cmd: 'connack', reasonCode: 0, sessionPresent: false })
      if (packet.cmd === 'subscribe') {
        assert.equal(packet.subscriptions[0].topic, topic)
        subscribers.add(socket)
        write({ cmd: 'suback', messageId: packet.messageId, granted: [packet.subscriptions[0].qos] })
      }
      if (packet.cmd === 'publish') {
        assert.equal(packet.topic, topic)
        assert.equal(packet.qos, 1)
        for (const sub of subscribers) sub.write(mqttPacket.generate(packet, { protocolVersion: 5 }))
        write({ cmd: 'puback', messageId: packet.messageId })
      }
      if (packet.cmd === 'disconnect') socket.end()
    })
  })
  broker.listen(0, '127.0.0.1')
  await once(broker, 'listening')
  port = broker.address().port
}

const args = ['-h', '127.0.0.1', '-p', String(port), '-q', '1', '-t', topic]
const sub = spawn(binary, ['sub', ...args], options)
let log = ''
for (const stream of [sub.stdout, sub.stderr])
  stream.on('data', (chunk) => {
    log += chunk
  })
async function waitFor(text) {
  for (let i = 0; i < 100 && sub.exitCode === null; i++) {
    if (log.includes(text)) return
    await delay(100)
  }
  throw Error(`Subscriber never printed ${text}:\n${log}`)
}
try {
  await waitFor(`Subscribed to ${topic}`)
  await run(binary, ['pub', ...args, '-m', 'mqttx-round-trip'], options)
  await waitFor('mqttx-round-trip')
  assert.match(log, /qos: 1\b/)
  await run(binary, ['simulate', ...args, '-sc', 'weather', '-c', '1', '-L', '1'], options)
  await run(binary, ['pub', ...args, '-m', 'after-weather'], options)
  await waitFor('after-weather')
  assert.equal((log.match(/"station_id":/g) || []).length, 1)
  console.log(`Verified ${version}, identical help, QoS 1 round trip and one weather message`)
} finally {
  sub.kill()
  broker?.close()
}
