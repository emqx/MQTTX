import assert from 'node:assert/strict'
import test from 'node:test'
import { broker, run } from '../harness'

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
