import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { run, runPeer } from './harness'

// These checks publish only on loopback and use a unique namespace per run.
const prefix = 'mqttx-test/' + randomUUID()
const tcp = process.env.MQTTX_PORT ?? '1883'
const tls = process.env.MQTTX_TLS_PORT ?? '8883'

function directory(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'mqttx-live-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

async function capture(t: TestContext, filter: string, args: string[]) {
  const sub = runPeer(t, ['sub', ...args, '-t', filter, '-q', '1', '--debug'])
  await sub.waitFor((out) => out.includes('Subscribed to ' + filter))
  // MQTT.js writes files from the message handler, before it sends PUBACK.
  // Wait for the write trace as well so teardown cannot interrupt that handler.
  return (count = 1) =>
    sub.waitFor((out) => {
      if (sub.stdout.match(/received_at:/g)?.length !== count) return false
      if (out.includes('[debug] SUBACK')) return true
      const acks = out.split(/(?:sendPacket|_writePacket) :: packet: \{\s*cmd: 'puback'/).slice(1)
      return acks.length === count && acks.every((ack) => ack.includes('writeToStream result true'))
    })
}

for (const version of ['3.1.1', '5.0']) {
  for (const transport of ['mqtt', 'mqtts']) {
    const host = ['-h', '127.0.0.1', '-V', version, '-l', transport, '-rp', '0']
    const args = [...host, '-p', ...(transport === 'mqtts' ? [tls, '--insecure'] : [tcp])]
    const topic = [prefix, version, transport].join('/')

    test(version + ' ' + transport + ' connects, subscribes and publishes QoS 2', async (t) => {
      const conn = run(t, ['conn', ...args])
      await conn.waitFor((out) => out.includes('Connected'))
      const sub = run(t, ['sub', ...args, '-q', '2', '-t', topic])
      await sub.waitFor((out) => out.includes('Subscribed to ' + topic))
      const pub = run(t, ['pub', ...args, '-t', topic, '-m', 'live-message', '-q', '2'])
      assert.equal((await pub.exit()).code, 0, pub.output())
      await sub.waitFor(() => sub.stdout.includes('live-message'))
    })

    test(version + ' ' + transport + ' QoS 1 batch is acknowledged and delivered with its empty item', async (t) => {
      const file = join(directory(t), 'items.bin')
      const dest = topic + '/batch'
      const filter = version === '5.0' ? dest : '$batch/+/' + dest
      const delivered = await capture(t, filter, [...args, '-b', '--file-write', file, '--delimiter', '|'])
      const pub = run(t, ['pub', ...args, '-b', '-q', '1', '-t', dest, '-m', 'A', '-m', '', '-m', 'B'])
      const { code } = await pub.exit()
      // A broker can deliver a packet even if the publisher rejects its PUBACK.
      await delivered()
      assert.deepEqual(readFileSync(file), Buffer.from('A||B|'))
      assert.equal(code, 0, pub.output())
      assert.match(pub.output(), /Published 3 items in 1 batch\b/)
    })

    test(
      version + ' ' + transport + ' simulate delivers only the selected bytes on a literal script topic',
      async (t) => {
        const dir = directory(t)
        const file = join(dir, 'scenario.js')
        const output = join(dir, 'telemetry.bin')
        const dest = topic + '/device/%c2%b0C'
        const id = 'device-' + randomUUID().slice(0, 8)
        writeFileSync(
          file,
          `
        let i = 0
        exports.generator = (faker, options) => ({
          topic: ${JSON.stringify(dest + '/')} + options.clientId,
          message: Buffer.from(Uint8Array.of(0xa1, 0, ++i, 255, 0xb2).buffer, 1, 3)
        })
      `,
        )
        const delivered = await capture(t, dest + '/' + id, [...args, '--file-write', output, '--delimiter', '|'])
        const pub = run(t, ['simulate', ...args, '-f', file, '-I', id, '-c', '1', '-q', '1', '-im', '10', '-L', '2'])
        assert.equal((await pub.exit()).code, 0, pub.output())
        await delivered(2)
        assert.deepEqual(readFileSync(output), Buffer.from([0, 1, 255, 124, 0, 2, 255, 124]))
      },
    )

    test(version + ' ' + transport + ' line mode delivers separate files', async (t) => {
      const dir = directory(t)
      const first = join(dir, 'line.bin')
      const second = join(dir, 'line(1).bin')
      const dest = topic + '/lines'
      const delivered = await capture(t, dest, [...args, '--file-save', first])
      const pub = run(t, ['pub', ...args, '-t', dest, '-q', '1', '-lm'], undefined, 'hello\nworld\n')
      assert.equal((await pub.exit()).code, 0, pub.output())
      await delivered(2)
      assert.equal(readFileSync(first, 'utf8'), 'hello')
      assert.equal(readFileSync(second, 'utf8'), 'world')
    })

    for (const codec of ['Protobuf', 'Avro']) {
      test(version + ' ' + transport + ' ' + codec + ' round trip', async (t) => {
        const dir = directory(t)
        const proto = codec === 'Protobuf'
        const schema = join(dir, proto ? 'sensor.proto' : 'sensor.avsc')
        const file = join(dir, 'decoded.json')
        writeFileSync(
          schema,
          proto
            ? 'syntax="proto3"; message Sensor { int32 id=1; string name=2; }'
            : '{"type":"record","name":"Sensor","fields":[{"name":"id","type":"int"},{"name":"name","type":"string"}]}',
        )
        const dest = topic + '/' + codec
        const format = proto ? ['-Pp', schema, '-Pmn', 'Sensor'] : ['-Ap', schema]
        const delivered = await capture(t, dest, [...args, ...format, '--file-write', file])
        const message = { id: 7, name: '锅炉-A' }
        const pub = run(t, ['pub', ...args, ...format, '-t', dest, '-q', '1', '-m', JSON.stringify(message)])
        assert.equal((await pub.exit()).code, 0, pub.output())
        await delivered()
        assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), message)
      })
    }

    test(version + ' ' + transport + ' bench batch counts both packets and items', async (t) => {
      const dest = topic + '/bench-batch/%i'
      const filter = version === '5.0' ? dest : '$batch/+/' + dest
      const flags = [...args, '-c', '2', '-i', '0', '-q', '1', '-b']
      const sub = runPeer(t, ['bench', 'sub', ...flags, '-t', filter, '-v'])
      await sub.waitFor((out) => out.includes('All connections subscribed'))
      const pub = run(t, ['bench', 'pub', ...flags, '-t', dest, '-bi', '3', '-im', '2', '-L', '6'])
      assert.equal((await pub.exit()).code, 0, pub.output())
      assert.match(pub.output(), /Published total: 18 items \(6 packets\), failed: 0 packets/)
      await sub.waitFor((out) => out.includes('Received total: 18 items (6 batch packets)'))
      sub.signal()
      assert.equal((await sub.exit()).code, 130, sub.output())
      assert.doesNotMatch(sub.output(), /(?:failed|ordinary): [1-9]/)
    })

    test(version + ' ' + transport + ' bench connects, publishes and counts deliveries', async (t) => {
      const bench = [...args, '-c', '2', '-i', '0']
      const conn = run(t, ['bench', 'conn', ...bench])
      await conn.waitFor((out) => out.includes('Created 2 connections'))
      conn.signal()
      assert.equal((await conn.exit()).code, 130, conn.output())
      assert.match(conn.output(), /Connected total: 2\/2/)
      const dest = topic + '/bench/%i'
      const sub = run(t, ['bench', 'sub', ...bench, '-t', dest, '-q', '1', '-v'])
      await sub.waitFor((out) => out.includes('All connections subscribed'))
      const pub = run(t, ['bench', 'pub', ...bench, '-t', dest, '-q', '1', '-im', '0.5', '-L', '12'])
      assert.equal((await pub.exit()).code, 0, pub.output())
      await sub.waitFor((out) => /Received total: 12\b/.test(out))
      sub.signal()
      assert.equal((await sub.exit()).code, 130, sub.output())
    })
  }
}
