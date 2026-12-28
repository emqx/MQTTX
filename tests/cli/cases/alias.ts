import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { broker, knownNode, nodeV1141, run, target } from '../harness'

test(
  'interactive pub drops only the alias after an idle disconnect',
  { skip: process.platform === 'win32' && 'Python pty requires Unix' },
  async (t) => {
    const { args, packets } = await broker(t, 5, (p, peer) => {
      if (p.cmd === 'connect') {
        const topicAliasMaximum = peer.connection === 1 ? 1 : 0
        peer.send({ cmd: 'connack', reasonCode: 0, sessionPresent: false, properties: { topicAliasMaximum } })
      }
      if (p.cmd === 'publish' && peer.connection === 1) peer.socket.end()
    })
    const flags = ['-s', '-M', '-rp', '30', '-ta', '1', '-up', 'source: cli']
    const cli = run(t, ['pub', ...args, '-t', 'demo', ...flags], undefined, undefined, 'dumb')
    await cli.waitFor((out) => out.includes('Connected'))
    cli.type('first\n')
    await cli.waitFor((out) => out.split('Connected').length === 3)
    const sent = () => packets.filter((p) => p.cmd === 'publish')
    assert.equal(sent()[0]?.properties?.topicAlias, 1)
    cli.type('second\nthird\n')
    const aliasError = 'Sending Topic Alias out of range'
    await cli.waitFor((out) => sent().length >= 3 || out.includes(aliasError))
    if (target === 'node' && cli.output().includes(aliasError)) {
      assert.equal((await cli.exit()).code, 1)
      if (knownNode(t, sent().length === 1, 'interactive pub keeps the old alias')) return
    }
    assert.deepEqual(
      sent().map((p) => [
        p.topic,
        p.payload.toString(),
        p.properties?.topicAlias,
        p.properties?.userProperties?.source,
      ]),
      [
        ['demo', 'first', 1, 'cli'],
        ['demo', 'second', undefined, 'cli'],
        ['demo', 'third', undefined, 'cli'],
      ],
    )
  },
)

for (const command of [['pub'], ['bench', 'pub', '-c', '1', '-L', '1', '-im', '5']]) {
  const name = command[0] === 'pub' ? 'pub' : 'benchPub'
  test(name + ' saves, loads and publishes a topic alias independently of the incoming maximum', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'mqttx-alias-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const file = join(dir, 'options.json')
    const { args, packets } = await broker(t, 5, (p, peer) => {
      if (p.cmd === 'connect') {
        peer.send({ cmd: 'connack', reasonCode: 0, sessionPresent: false, properties: { topicAliasMaximum: 7 } })
      }
      if (p.cmd === 'publish') peer.send({ cmd: 'puback', messageId: p.messageId })
    })
    const cli = run(t, [
      ...command,
      ...args,
      '-t',
      'demo',
      '-ta',
      '7',
      '--topic-alias-maximum',
      '2',
      '-q',
      '1',
      '-so',
      file,
    ])
    assert.equal((await cli.exit()).code, 0, cli.output())
    const options = JSON.parse(readFileSync(file, 'utf8'))[name]
    assert.equal(options.topicAlias, 7)
    assert.equal(options.topicAliasMaximum, 2)
    const again = run(t, [...command, '-lo', file])
    assert.equal((await again.exit()).code, 0, again.output())
    const connects = packets.filter((p) => p.cmd === 'connect')
    assert.deepEqual(
      connects.map((p) => p.properties?.topicAliasMaximum),
      [2, 2],
    )
    const sent = packets.filter((p) => p.cmd === 'publish')
    assert.deepEqual(
      sent.map((p) => [p.topic, p.properties?.topicAlias]),
      [
        ['demo', 7],
        ['demo', 7],
      ],
    )
  })

  for (const [limit, batch] of [
    [0, false],
    [1, true],
  ] as const) {
    test(name + ' blocks an alias above broker maximum ' + limit, async (t) => {
      const { args, packets, waitForDisconnects } = await broker(t, 5, (p, peer) => {
        if (p.cmd === 'connect') {
          if (limit === 0) peer.accept()
          else
            peer.send({
              cmd: 'connack',
              reasonCode: 0,
              sessionPresent: false,
              properties: { topicAliasMaximum: limit },
            })
        }
        if (p.cmd === 'publish') peer.send({ cmd: 'puback', messageId: p.messageId })
        // MQTT.js 4 can leave the QoS 1 callback pending. End the connection
        // on its next PINGREQ so the test never accepts a process timeout.
        if (!batch && p.cmd === 'pingreq') peer.socket.end()
      })
      const flags = [
        '-t',
        'demo',
        '--topic-alias',
        '2',
        '--topic-alias-maximum',
        '10',
        '-q',
        '1',
        ...(batch ? ['-b'] : ['-k', '2', '-rp', '0']),
      ]
      const cli = run(t, [...command, ...args, ...flags])
      const { code, stdout, stderr } = await cli.exit()
      assert.equal(code, 1, cli.output())
      assert.equal(await waitForDisconnects(), 1)
      assert.deepEqual(
        packets.filter((p) => p.cmd === 'connect').map((p) => p.properties?.topicAliasMaximum),
        [10],
      )
      assert.equal(packets.filter((p) => p.cmd === 'publish').length, 0)
      if (!batch && target === 'node') {
        if (nodeV1141) {
          const pending =
            name === 'pub'
              ? stdout === '' &&
                /^\S+ Connecting\.\.\.\r?\n\S+ Connected\r?\n\S+ Message publishing\.\.\.\s*$/.test(stderr)
              : /Published total: 0, message rate: 0\/s/.test(stdout) &&
                /^\S* \[0\/1\] - Client ID: \S+, Connection closed\s*$/.test(stderr)
          const stalled = packets.length === 2 && packets[1].cmd === 'pingreq' && pending
          if (knownNode(t, stalled, name + ' waits for broker disconnect after a QoS 1 alias error')) return
        }
        assert.match(stderr, /Sending Topic Alias out of range/)
        return
      }
      assert.ok(cli.output().includes('Broker Topic Alias Maximum is ' + limit), cli.output())
    })
  }
}

for (const version of [4, 5] as const) {
  test(
    version === 4 ? 'pub rejects topic aliases in MQTT 3.1.1' : 'pub rejects MQTT 5 aliases zero and 65536',
    async (t) => {
      const cases = [
        ['-ta', '0'],
        ['-ta', '65536'],
      ]
      if (version === 4) cases.push(['-ta', '1'], ['-b', '--topic-alias=1'])
      let published = 0
      for (const flags of cases) {
        const { args, packets, waitForDisconnects } = await broker(t, version, (p, peer) => {
          if (p.cmd !== 'connect') return
          if (version === 4) peer.accept()
          else peer.send({ cmd: 'connack', reasonCode: 0, sessionPresent: false, properties: { topicAliasMaximum: 1 } })
        })
        const cli = run(t, ['pub', ...args, '-t', 'demo', '-m', 'hello', ...flags, '-rp', '0'])
        const { code } = await cli.exit()
        const connections = await waitForDisconnects()
        if (target === 'node' && code === 0) {
          assert.ok(version === 4 || (nodeV1141 && flags[1] === '0'), cli.output())
          assert.equal(connections, 1)
          assert.equal(packets[0].cmd, 'connect')
          assert.equal(packets[0].protocolVersion, version)
          const batch = flags.includes('-b')
          assert.match(cli.output(), batch ? /Published 1 item in 1 batch/ : /Message published/)
          const sent = packets.filter((p) => p.cmd === 'publish')
          assert.equal(sent.length, 1)
          assert.equal(sent[0].qos, 0)
          assert.equal(sent[0].topic, batch ? '$batch/1/demo' : 'demo')
          assert.deepEqual(sent[0].payload, Buffer.from(batch ? '\x05hello' : 'hello'))
          assert.equal(sent[0].properties?.topicAlias, version === 4 ? undefined : 0)
          published++
          continue
        }
        assert.equal(code, 1, cli.output())
        if (target === 'node' && version === 5) {
          assert.equal(connections, 1)
          assert.deepEqual(
            packets.map((p) => p.cmd),
            ['connect'],
          )
          assert.match(cli.output(), /Sending Topic Alias out of range/)
        } else {
          assert.equal(connections, 0)
          assert.equal(packets.length, 0)
          assert.match(cli.output(), /--topic-alias/)
          assert.match(
            cli.output(),
            flags[1] === '0' || flags[1] === '65536' ? /not in 1\.\.=65535/ : /requires MQTT 5\.0/,
          )
        }
      }
      if (version === 4 && knownNode(t, published === cases.length, 'pub ignores explicit aliases in MQTT 3.1.1'))
        return
      if (version === 5 && nodeV1141 && knownNode(t, published === 1, 'pub sends an invalid MQTT 5 alias of zero'))
        return
      assert.equal(published, 0)
    },
  )
}

for (const bench of [false, true]) {
  test(
    (bench ? 'bench pub' : 'pub') + ' drops connection-scoped aliases from QoS 1 replay and subsequent batches',
    async (t) => {
      const { args, packets } = await broker(t, 5, (p, peer) => {
        if (p.cmd === 'connect') {
          const sessionPresent = peer.connection > 1
          const properties = sessionPresent ? { maximumPacketSize: 68 } : { topicAliasMaximum: 1 }
          peer.send({ cmd: 'connack', sessionPresent, reasonCode: 0, properties })
        }
        if (p.cmd === 'publish') {
          if (peer.connection === 1) peer.socket.destroy()
          else peer.send({ cmd: 'puback', messageId: p.messageId })
        }
      })
      const command = bench
        ? ['bench', 'pub', '-c', '1', '-L', '2', '-im', '50', '--max-inflight', '1', '-bi', '2', '-m', '1234567']
        : ['pub', '--batch-max-items', '2', '-m', 'Msg1', '-m', 'LongerMsg2', '-m', 'extra']
      const flags = ['-b', '-t', 'batch/demo', '--topic-alias', '1', '-q', '1', '--no-clean', '-se', '60', '-rp', '25']
      const cli = run(t, [...command, ...args, ...flags])
      assert.equal((await cli.exit()).code, 0, cli.output())
      const sent = packets.filter((p) => p.cmd === 'publish')
      assert.equal(sent.length, 3)
      const [first, replay, next] = sent
      assert.equal(first.properties?.topicAlias, 1)
      assert.equal(replay.properties?.topicAlias, undefined)
      assert.equal(next.properties?.topicAlias, undefined)
      assert.equal(replay.topic, 'batch/demo')
      assert.equal(next.topic, 'batch/demo')
      assert.equal(replay.dup, true)
      assert.equal(replay.messageId, first.messageId)
      assert.deepEqual(replay.payload, first.payload)
      assert.equal(replay.properties?.userProperties?.['batch-size'], '2')
      assert.equal(next.dup, false)
    },
  )
}
