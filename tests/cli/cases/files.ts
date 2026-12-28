import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { closeSync, constants, mkdtempSync, openSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { broker, run, target } from '../harness'

function tempFile(t: TestContext, name = 'payload.bin') {
  const dir = mkdtempSync(join(tmpdir(), 'mqttx files-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return join(dir, name)
}

const binary = Buffer.from([0, 255, 10, 128, 10])

for (const { name, input, flags, expected } of [
  {
    name: 'takes precedence over stdin, message and size',
    input: binary,
    flags: ['-s', '-M', '-m', 'other', '-S', '1KB'],
    expected: binary,
  },
  { name: 'publishes an empty file', input: Buffer.alloc(0), flags: [], expected: Buffer.alloc(0) },
  { name: 'applies the requested format', input: '00 ff 0a 80 0a', flags: ['-f', 'hex'], expected: binary },
]) {
  test('pub --file-read ' + name, async (t) => {
    const file = tempFile(t, 'input.txt')
    writeFileSync(file, input)
    const { args, packets } = await broker(t, 5, (p, peer) => {
      if (p.cmd === 'connect') peer.accept()
      if (p.cmd === 'publish') peer.send({ cmd: 'puback', messageId: p.messageId })
    })
    const cli = run(
      t,
      ['pub', ...args, '-t', 'files', '-q', '1', '--file-read', file, ...flags],
      undefined,
      'ignored\n',
    )
    assert.equal((await cli.exit()).code, 0, cli.output())
    assert.deepEqual(
      packets.filter((p) => p.cmd === 'publish').map((p) => p.payload),
      [expected],
    )
  })
}

test('bench pub --file-read reuses the original bytes across clients and honors -L', async (t) => {
  const file = tempFile(t)
  writeFileSync(file, binary)
  const { args, packets } = await broker(t, 5, (p, peer) => {
    if (p.cmd === 'connect') {
      if (peer.connection === 1) writeFileSync(file, 'changed')
      peer.accept()
    }
    if (p.cmd === 'publish') peer.send({ cmd: 'puback', messageId: p.messageId })
  })
  const flags = ['-c', '2', '-i', '0', '-t', 'files/%i', '-q', '1', '-im', '5', '-L', '4']
  const cli = run(t, ['bench', 'pub', ...args, ...flags, '-S', '1KB', '--file-read', file])
  assert.equal((await cli.exit()).code, 0, cli.output())
  assert.equal(packets.filter((p) => p.cmd === 'connect').length, 2)
  assert.deepEqual(
    packets.filter((p) => p.cmd === 'publish').map((p) => p.payload),
    Array(4).fill(binary),
  )
})

test('--file-read rejects missing and oversized files before connecting', async (t) => {
  const file = tempFile(t)
  const { args, packets } = await broker(t, 5, (_, peer) => peer.socket.end())
  const flags = [...args, '-t', 'files', '--file-read', file]
  const missing = run(t, ['pub', ...flags])
  assert.equal((await missing.exit()).code, 1, missing.output())
  assert.match(missing.output(), /payload\.bin/)
  writeFileSync(file, '')
  truncateSync(file, 256 * 1024 * 1024)
  const large = run(t, ['bench', 'pub', '-c', '1', ...flags])
  assert.equal((await large.exit()).code, 1, large.output())
  assert.match(large.output(), /256/)
  assert.equal(packets.length, 0)
})

test(
  'bench pub handles SIGINT while waiting for file input',
  { skip: process.platform === 'win32' && 'Named pipes and SIGINT require Unix' },
  async (t) => {
    const fifo = tempFile(t)
    execFileSync('mkfifo', [fifo])
    const { args, packets } = await broker(t, 5, (_, peer) => peer.socket.end())
    const cli = run(t, ['bench', 'pub', ...args, '-c', '1', '-t', 'files', '--file-read', fifo])
    // A nonblocking writer can open only once the CLI is waiting to read.
    await cli.waitFor(() => {
      try {
        const writer = openSync(fifo, constants.O_WRONLY | constants.O_NONBLOCK)
        t.after(() => closeSync(writer))
        return true
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENXIO') return false
        throw e
      }
    })
    cli.signal()
    // Node can receive SIGINT during its synchronous read before it installs
    // the benchmark signal handler. Both outcomes give a shell status of 130.
    const [code, signal] = await cli.closed
    if (target === 'node' && signal === 'SIGINT') assert.equal(code, null)
    else assert.deepEqual([code, signal], [130, null], cli.output())
    assert.equal(packets.length, 0)
  },
)

async function subscriber(t: TestContext, file: string, payloads: Buffer[], flags: string[]) {
  const { args } = await broker(t, 5, (p, peer) => {
    if (p.cmd === 'connect') peer.accept()
    if (p.cmd === 'subscribe') {
      peer.send({ cmd: 'suback', messageId: p.messageId, granted: [0] })
      for (const payload of payloads) {
        peer.send({ cmd: 'publish', topic: 'files', payload, qos: 0, dup: false, retain: false })
      }
    }
  })
  return run(t, ['sub', ...args, '-t', 'files', '--file-write', file, '--output-mode', 'clean', ...flags])
}

for (const { name, flags, delimiter } of [
  { name: 'newlines by default', flags: [], delimiter: '\n' },
  { name: 'true for a bare --delimiter', flags: ['--delimiter'], delimiter: 'true' },
  { name: 'no separator for an empty value', flags: ['--delimiter', ''], delimiter: '' },
  { name: 'no separator for --delimiter=', flags: ['--delimiter='], delimiter: '' },
  { name: 'a UTF-8 separator', flags: ['-f', 'binary', '--delimiter', '结束'], delimiter: '结束' },
]) {
  test('sub --file-write appends bytes and ' + name, async (t) => {
    const file = tempFile(t)
    const prefix = Buffer.from('existing')
    writeFileSync(file, prefix)
    const separator = Buffer.from(delimiter)
    const cli = await subscriber(t, file, [binary, Buffer.alloc(0), binary], flags)
    const expected = Buffer.concat([prefix, binary, separator, separator, binary, separator])
    await cli.waitFor(() => readFileSync(file).length >= expected.length)
    assert.deepEqual(readFileSync(file), expected)
  })
}

test('binary file round trips keep both clean JSON buffers without an explicit format', async (t) => {
  const input = tempFile(t)
  const output = tempFile(t, 'capture.bin')
  writeFileSync(input, binary)
  const { args, packets } = await broker(t, 5, (p, peer) => {
    if (p.cmd === 'connect') peer.accept()
    if (p.cmd === 'publish') peer.send({ cmd: 'puback', messageId: p.messageId })
  })
  const pub = run(t, ['pub', ...args, '-t', 'files', '-q', '1', '--file-read', input])
  assert.equal((await pub.exit()).code, 0, pub.output())
  const sent = packets.filter((p) => p.cmd === 'publish').map((p) => Buffer.from(p.payload))
  assert.deepEqual(sent, [binary])
  const sub = await subscriber(t, output, sent, ['--delimiter', ''])
  await sub.waitFor(() => sub.stdout.trimEnd().endsWith('}'))
  const { payload, packet } = JSON.parse(sub.stdout)
  assert.deepEqual(payload, binary.toJSON())
  assert.deepEqual(packet.payload, binary.toJSON())
  assert.deepEqual(readFileSync(output), binary)
})

test('sub --delimiter leaves the following -f binary option intact', async (t) => {
  const file = tempFile(t, 'capture.txt')
  const cli = await subscriber(t, file, [binary], ['--delimiter', '-f', 'binary'])
  await cli.waitFor(() => cli.stdout.trimEnd().endsWith('}'))
  const { payload, packet } = JSON.parse(cli.stdout)
  assert.deepEqual(payload, binary.toJSON())
  assert.deepEqual(packet.payload, binary.toJSON())
  assert.deepEqual(readFileSync(file), Buffer.concat([binary, Buffer.from('true')]))
})

test('sub --file-write keeps the clean display text for text files', async (t) => {
  const file = tempFile(t, 'capture.txt')
  const data = Buffer.from('hello')
  const cli = await subscriber(t, file, [data], [])
  await cli.waitFor(() => cli.stdout.trimEnd().endsWith('}'))
  const { payload, packet } = JSON.parse(cli.stdout)
  assert.equal(payload, 'hello')
  assert.deepEqual(packet.payload, data.toJSON())
  assert.equal(readFileSync(file, 'utf8'), 'hello\n')
})

test('sub --file-write creates a file with formatted payloads and keeps clean stdout', async (t) => {
  const file = tempFile(t, 'out.bin')
  const cli = await subscriber(t, file, [binary], ['-f', 'base64'])
  await cli.waitFor(() => cli.stdout.trimEnd().endsWith('}'))
  assert.equal(JSON.parse(cli.stdout).payload, binary.toString('base64'))
  assert.equal(readFileSync(file, 'utf8'), binary.toString('base64') + '\n')
})

test('sub --file-write exits with an error for an unavailable directory', async (t) => {
  const cli = await subscriber(t, tempFile(t, 'missing/out.txt'), [binary], [])
  assert.equal((await cli.exit()).code, 1, cli.output())
  assert.match(cli.output(), /out\.txt/)
})
