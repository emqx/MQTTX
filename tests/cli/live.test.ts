import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { run } from './harness'

// These checks publish only on loopback and use a unique namespace per run.
const prefix = 'mqttx-test/' + randomUUID()
const tcp = process.env.MQTTX_PORT ?? '1883'
const tls = process.env.MQTTX_TLS_PORT ?? '8883'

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
