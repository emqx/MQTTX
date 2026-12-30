import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { broker, run, target } from './harness'
import './behavior.test'

assert.equal(target, 'rust')
assert.ok(process.env.MQTTX_BIN, 'Point MQTTX_BIN at the staged executable')
assert.ok(process.env.MQTTX_VERSION, 'Set MQTTX_VERSION to the expected crate version')

test('the staged executable reports the expected version and exposes all eleven commands', async (t) => {
  for (const flag of ['-v', '--version']) {
    const { code, stdout, stderr } = await run(t, [flag]).exit()
    assert.equal(code, 0, stderr)
    assert.equal(stdout.split(/\r?\n/)[0], process.env.MQTTX_VERSION)
  }
  for (const prefix of [[], ['bench']]) {
    const commands = ['conn', 'pub', 'sub']
    if (!prefix.length) commands.push('check', 'update', 'init', 'simulate', 'ls')
    for (const command of commands) {
      const { code, stdout, stderr } = await run(t, [...prefix, command, '--help']).exit()
      assert.equal(code, 0, stderr)
      assert.ok(stdout.includes(['mqttx', ...prefix, command].join(' ')), stdout)
    }
  }
})

test('init and failed updates preserve a disposable installation and profile', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mqttx package-'))
  const copy = join(dir, process.platform === 'win32' ? 'mqttx.exe' : 'mqttx')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  copyFileSync(process.env.MQTTX_BIN!, copy)

  // Reject the HTTPS tunnel before TLS. No public service, private CA or
  // alternate download origin is needed in the distributed executable.
  const attempts: string[] = []
  const proxy = createServer()
  proxy.on('connect', (req, socket) => {
    attempts.push(req.url!)
    socket.end('HTTP/1.1 503 Unavailable\r\nConnection: close\r\n\r\n')
  })
  proxy.listen(0, '127.0.0.1')
  await once(proxy, 'listening')
  t.after(() => {
    proxy.close()
  })
  const address = proxy.address()
  assert.ok(address && typeof address === 'object')
  const env = {
    ...process.env,
    HOME: dir,
    USERPROFILE: dir,
    NO_PROXY: '',
    no_proxy: '',
    ALL_PROXY: 'http://127.0.0.1:' + address.port,
    // Runtime environment variables cannot turn a PR artifact into an official release.
    MQTTX_CLI_RS_RELEASE_TAG: 'cli-rs-v' + process.env.MQTTX_VERSION,
  }
  async function command(arg: string, input = '') {
    const child = spawn(copy, [arg], { cwd: dir, env, timeout: 10000 })
    let output = ''
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8').on('data', (chunk) => (output += chunk))
    }
    child.stdin.end(input)
    const [code] = await once(child, 'close')
    return { code, output }
  }
  const init = await command('init', 'log\nmqtt\n127.0.0.1\n1883\n0\ntest\nfixture-only\n')
  assert.equal(init.code, 0, init.output)
  assert.doesNotMatch(init.output, /fixture-only/)
  const profile = join(dir, '.mqttx-cli', 'config')
  const config = readFileSync(profile, 'utf8')
  assert.match(config, /max_reconnect_times = 0/)
  assert.equal(attempts.length, 0)
  const check = await command('check')
  assert.equal(check.code, 1, check.output)
  assert.match(check.output, /product=mqttx-cli-rs/)
  assert.deepEqual(attempts, ['www.emqx.com:443'])
  const update = await command('update')
  assert.equal(update.code, 1, update.output)
  const official = process.env.MQTTX_EXPECT_SELF_UPDATE === '1'
  if (official) {
    assert.match(update.output, /product=mqttx-cli-rs/)
    assert.deepEqual(attempts, ['www.emqx.com:443', 'www.emqx.com:443'])
  } else {
    assert.match(update.output, /Only official Rust preview releases/)
    assert.deepEqual(attempts, ['www.emqx.com:443'])
  }
  assert.equal((await command('--version')).output.trim(), process.env.MQTTX_VERSION)
  assert.equal(readFileSync(profile, 'utf8'), config)
  assert.ok(readFileSync(copy).equals(readFileSync(process.env.MQTTX_BIN!)))
})

for (const qos of [0, 1, 2]) {
  test('packaged bench pub sends exactly the global limit at QoS ' + qos, async (t) => {
    const { args, packets, waitForDisconnects } = await broker(t, 5, (p, peer) => {
      if (p.cmd === 'connect') peer.accept()
      if (p.cmd === 'publish' && p.qos > 0) {
        peer.send({ cmd: p.qos === 1 ? 'puback' : 'pubrec', messageId: p.messageId })
      }
      if (p.cmd === 'pubrel') peer.send({ cmd: 'pubcomp', messageId: p.messageId })
    })
    // Choose a limit that does not divide evenly across the publishers.
    const limit = 101
    const pub = run(t, [
      'bench',
      'pub',
      ...args,
      '-c',
      '4',
      '-i',
      '0',
      '-t',
      'package/%i',
      '-q',
      String(qos),
      '-im',
      '0.5',
      '-L',
      String(limit),
    ])
    assert.equal((await pub.exit()).code, 0, pub.output())
    // The child can exit before the peer reads the last QoS 0 packets.
    // Drain every stream so an extra PUBLISH also fails the count below.
    assert.equal(await waitForDisconnects(), 4)
    assert.equal(packets.filter((p) => p.cmd === 'connect').length, 4)
    const sent = packets.filter((p) => p.cmd === 'publish')
    assert.equal(sent.length, limit)
    assert.ok(sent.every((p) => p.qos === qos))
    assert.equal(packets.filter((p) => p.cmd === 'pubrel').length, qos === 2 ? limit : 0)
  })
}
