import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createServer as createTlsServer, TlsOptions } from 'node:tls'
import { generate, Packet, parser } from 'mqtt-packet'

export const target = process.env.MQTTX_TARGET ?? 'rust'
if (target !== 'rust' && target !== 'node') throw Error('MQTTX_TARGET must be rust or node')
const root = resolve(__dirname, '../../..')
// The tag and the development branch can print the same version. Only an
// explicit tagged build may exercise exceptions already fixed on the branch.
const baseline = process.env.MQTTX_NODE_BASELINE_BIN
if (baseline && (target !== 'node' || process.env.MQTTX_BIN)) {
  throw Error('Use MQTTX_NODE_BASELINE_BIN with MQTTX_TARGET=node and no MQTTX_BIN')
}
export const nodeV1141 = !!baseline
const executable = baseline || process.env.MQTTX_BIN
const binary = executable
  ? [resolve(executable)]
  : target === 'node'
  ? [process.execPath, join(root, 'cli/bin/index.js')]
  : [join(root, 'cli-rs/target/debug/mqttx')]

// Runs the CLI in a pseudo-terminal, since interactive input requires a TTY.
const terminal = ['python3', join(root, 'tests/cli/terminal.py')]

export function run(t: TestContext, args: string[], config?: string, stdin?: string, term?: string) {
  return launch(binary, t, args, config, stdin, term)
}

// Live interoperability checks can subscribe with the other edition.
export function runPeer(t: TestContext, args: string[]) {
  const peer = process.env.MQTTX_PEER_BIN
  return launch(peer ? [resolve(peer)] : binary, t, args)
}

function launch(command: string[], t: TestContext, args: string[], config?: string, stdin?: string, term?: string) {
  const home = mkdtempSync(join(tmpdir(), 'mqttx-test-'))
  if (config !== undefined) {
    mkdirSync(join(home, '.mqttx-cli'))
    writeFileSync(join(home, '.mqttx-cli/config'), config)
  }
  const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: '1' }
  if (process.platform === 'win32') {
    // Exercise profile lookup without HOME. Windows environment names ignore case.
    for (const key of Object.keys(env)) {
      if (/^(HOME|USERPROFILE)$/i.test(key)) delete env[key]
    }
  } else {
    env.HOME = home
  }
  env.USERPROFILE = home
  if (term) {
    // ora disables its spinner whenever CI is present, even in a pseudo-terminal.
    delete env.CI
    env.TERM = term
  }
  const argv = [...(term ? terminal : []), ...command, ...args]
  const child = spawn(argv[0], argv.slice(1), { env })
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8').on('data', (data) => (stdout += data))
  child.stderr.setEncoding('utf8').on('data', (data) => (stderr += data))
  if (!term) child.stdin.end(stdin)
  const closed = once(child, 'close')
  const timeout = setTimeout(() => child.kill('SIGKILL'), 12000)
  t.after(async () => {
    clearTimeout(timeout)
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await closed.finally(() => rmSync(home, { recursive: true, force: true }))
  })
  const output = () => stdout + stderr
  return {
    output,
    closed,
    running: () => child.exitCode === null && child.signalCode === null,
    signal: () => child.kill('SIGINT'),
    type: (text: string) => child.stdin.write(text),
    async closeStdout() {
      const done = once(child.stdout, 'close')
      child.stdout.destroy()
      await done
    },
    async waitFor(predicate: (out: string) => boolean) {
      const end = Date.now() + 10000
      while (!predicate(output())) {
        if (child.exitCode !== null || child.signalCode || Date.now() > end) {
          throw Error('Missing expected output: ' + output())
        }
        await delay(10)
      }
    },
    async exit() {
      const [code, signal] = await closed
      if (signal) throw Error('CLI terminated by ' + signal + ': ' + output())
      return { code, stdout, stderr }
    },
    get stdout() {
      return stdout
    },
  }
}

type Peer = {
  connection: number
  socket: Socket
  send: (response: Packet) => void
  accept: (sessionPresent?: boolean) => void
}

// Derived from cli/src/__tests__/cli/benchReconnect.test.ts. The peer decides
// exactly which operation is interrupted; no timer guesses when a packet arrived.
export async function broker(
  t: TestContext,
  version: 4 | 5,
  handle: (p: Packet, peer: Peer) => void,
  tls?: TlsOptions,
) {
  const sockets = new Set<Socket>()
  const packets: Packet[] = []
  const errors: Error[] = []
  let connections = 0
  let bytes = 0
  const acceptSocket = (socket: Socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', (e: NodeJS.ErrnoException) => {
      if (e.code !== 'ECONNRESET' && e.code !== 'EPIPE') errors.push(e)
    })
    const opts = { protocolVersion: version }
    const send = (p: Packet) => socket.write(generate(p, opts))
    const peer = {
      socket,
      connection: ++connections,
      send,
      accept: (sessionPresent = false) =>
        send({ cmd: 'connack', sessionPresent, ...(version === 5 ? { reasonCode: 0 } : { returnCode: 0 }) }),
    }
    const reader = parser(opts)
    reader.on('error', (err) => {
      errors.push(err)
      socket.destroy()
    })
    reader.on('packet', (packet) => {
      packets.push(packet)
      handle(packet, peer)
    })
    socket.on('data', (chunk) => {
      bytes += chunk.length
      reader.parse(chunk)
    })
  }
  const server = tls ? createTlsServer(tls, acceptSocket) : createServer(acceptSocket)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    const closed = once(server, 'close')
    server.close()
    sockets.forEach((s) => s.destroy())
    await closed
    if (errors.length) throw errors[0]
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('Expected TCP port')
  const args = ['-h', '127.0.0.1', '-p', String(address.port), '-V', version === 5 ? '5.0' : '3.1.1']
  // A process exit can reset a socket on Windows without emitting 'end'.
  // The socket set tracks 'close' for both resets and orderly shutdowns.
  async function waitForDisconnects() {
    const deadline = Date.now() + 3000
    while (sockets.size) {
      if (Date.now() >= deadline) throw Error(`Timed out waiting for ${sockets.size} peer sockets to close`)
      await delay(10)
    }
    return connections
  }
  const connectedWithoutData = () => connections === 1 && sockets.size === 1 && bytes === 0
  return { args, packets, waitForDisconnects, connectedWithoutData }
}

// Mark only a verified outcome after running the case. A different error,
// process crash or timeout must still fail the job.
export function knownNode(t: TestContext, observed: boolean, reason: string) {
  if (target !== 'node') return false
  if (observed) t.todo('Known Node difference: ' + reason)
  else t.diagnostic('Recheck the Node exception and remove it if fixed: ' + reason)
  return observed
}
