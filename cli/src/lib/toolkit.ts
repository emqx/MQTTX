import { execFile } from 'child_process'
import { createHash } from 'crypto'
import { existsSync, statSync } from 'fs'
import { chmod, mkdir, mkdtemp, readFile, rename, rm } from 'fs/promises'
import { homedir } from 'os'
import { join } from 'path'
import { promisify } from 'util'

const exec = promisify(execFile)
const binary = process.platform === 'win32' ? 'emqx-toolkit.exe' : 'emqx-toolkit'
const directory = join(homedir(), '.mqttx-cli', 'toolkit')
const installed = join(directory, binary)
const version = '0.1.0'

// Pin the release digests so the archive can be verified independently of the download.
const releases: Record<string, [string, string, number]> = {
  darwin: ['macos-universal.zip', '2d8b2285ee64976bfe5421d143593c1e1bd218624a56135f9fb01cbdcf4f09a3', 16097235],
  'linux-x64': [
    'linux-x86_64-cli-static.tar.gz',
    'dbdc4460566afd54246e257f1b88f25a94e46869fc670deb9a475b69dc279166',
    1917263,
  ],
  'linux-arm64': [
    'linux-aarch64-cli-static.tar.gz',
    '9a38cb4613f64eee60aeefa5f60f5775a40494bfd56f94b5b2ddeeab90efd885',
    1774728,
  ],
  'win32-x64': ['windows-x86_64.zip', 'e621b6180dd7f962d1a59936a8011f0427e9bb5f08785993963c638e1d89156d', 8315114],
}

export async function installToolkit(onProgress?: (percent: number) => void): Promise<void> {
  const release = releases[process.platform === 'darwin' ? 'darwin' : process.platform + '-' + process.arch]
  if (!release) throw new Error('No Toolkit binary for this platform. Install emqx-toolkit on PATH manually.')
  const [suffix, digest, bytes] = release
  const archive = 'emqx-toolkit-' + version + '-' + suffix
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const cwd = await mkdtemp(join(directory, 'download-'))
  try {
    const path = join(cwd, archive)
    const timer =
      onProgress &&
      setInterval(() => {
        const size = statSync(path, { throwIfNoEntry: false })?.size ?? 0
        onProgress(Math.min(99, Math.floor((size * 100) / bytes)))
      }, 250)
    // The repository is private. Let gh handle authentication without reading its credentials.
    try {
      await exec('gh', ['release', 'download', 'v' + version, '-R', 'emqx/emqx-toolkit', '-p', archive], {
        cwd,
        timeout: 120000,
        env: { ...process.env, GH_PROMPT_DISABLED: '1' },
      })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new Error('Install GitHub CLI (gh) or add emqx-toolkit to PATH.')
      }
      throw error
    } finally {
      clearInterval(timer)
    }
    onProgress?.(100)
    const hash = createHash('sha256')
      .update(await readFile(path))
      .digest('hex')
    if (hash !== digest) throw new Error('Toolkit archive failed SHA-256 verification.')
    const member = archive.replace(/\.(zip|tar\.gz)$/, '') + '/' + binary
    await exec('tar', ['-xf', archive, member], { cwd })
    const file = join(cwd, member)
    await chmod(file, 0o700)
    await rename(file, installed)
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}

export interface DoctorOptions {
  hostname: string
  port: number
  protocol: string
  mqttVersion: string
  username?: string
  password?: string
  ca?: string
  cert?: string
  key?: string
  alpn?: string[]
}

const advice = {
  dns: 'Check the hostname and DNS settings.',
  tcp: 'Check the listener, port mapping and network route.',
  tls: 'Check the TLS listener, hostname, trust chain and client certificate requirements.',
  mqtt: 'Check the MQTT version, credentials and connection policy in the broker logs.',
  ping: 'Check the network and broker disconnect logs.',
}

interface ToolkitCheck {
  stage: keyof typeof advice
  status: 'pass' | 'fail' | 'warning' | 'skipped'
  elapsed_ms: number
  summary: string
  evidence: string[]
}

function parseReport(stdout: string) {
  const report = JSON.parse(stdout)
  const invalid = new Error('Invalid or unsupported Toolkit report. Expected schema version 2.')
  if (
    report?.schema_version !== 2 ||
    !Array.isArray(report.checks) ||
    !report.checks.length ||
    typeof report.started_at !== 'string' ||
    typeof report.probe_client_id !== 'string'
  )
    throw invalid
  const checks = (report.checks as ToolkitCheck[]).map((check) => {
    if (
      !check ||
      !Object.prototype.hasOwnProperty.call(advice, check.stage) ||
      !['pass', 'fail', 'warning', 'skipped'].includes(check.status) ||
      !Number.isFinite(check.elapsed_ms) ||
      typeof check.summary !== 'string' ||
      !Array.isArray(check.evidence) ||
      !check.evidence.every((line) => typeof line === 'string')
    )
      throw invalid
    const { stage, status, elapsed_ms: ms, summary } = check
    // Toolkit v0.1 reports CONNACK codes as evidence text, not a separate property.
    const evidence = check.evidence.filter((line) => !/\bEMQX\b/i.test(line))
    const code = stage === 'mqtt' ? evidence.join('\n').match(/CONNACK code (0x[\da-f]{2})/i)?.[1] : undefined
    return {
      stage: stage === 'mqtt' ? 'CONNECT' : stage.toUpperCase(),
      status: status === 'skipped' ? 'skip' : status,
      ms,
      code,
      evidence,
      summary: /\bEMQX\b/i.test(summary) ? undefined : summary,
      suggestion: status === 'fail' || status === 'warning' ? advice[stage] : undefined,
    }
  })
  // Keep endpoint names and probe IDs intact for log correlation.
  const raw = JSON.stringify(
    report,
    (key, value) => {
      if (typeof value !== 'string' || key === 'endpoint' || key === 'probe_client_id') return value
      return value.replace(/(?<![\w.-])EMQX(?![\w-]|\.\w)/gi, 'Broker')
    },
    2,
  )
  return { raw, startedAt: String(report.started_at), clientId: String(report.probe_client_id), checks }
}

export async function diagnose(options: DoctorOptions) {
  const { hostname, port, protocol, mqttVersion, username, password, ca, cert, key, alpn } = options
  if (!['mqtt', 'mqtts'].includes(protocol) || !['5.0', '3.1.1'].includes(mqttVersion))
    throw new Error('Diagnostics require MQTT 5.0 or 3.1.1 over mqtt or mqtts.')
  if (!hostname || /[\s/?#@\\%]/.test(hostname) || !Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('Specify a hostname and a port from 1 to 65535.')
  const host = hostname.includes(':') && !hostname.startsWith('[') ? '[' + hostname + ']' : hostname
  const target = protocol + '://' + host + ':' + port
  if (!URL.canParse(target)) throw new Error('Invalid broker address.')
  const args = [
    'doctor',
    target,
    '--protocol',
    mqttVersion === '5.0' ? '5' : mqttVersion,
    '--format',
    'json',
    '--investigate',
    'off',
  ]
  if (username) args.push('--username=' + username)
  const env = { ...process.env }
  if (password) {
    env.MQTTX_DOCTOR_PASSWORD = password
    args.push('--password-env', 'MQTTX_DOCTOR_PASSWORD')
  }
  if (ca) args.push('--ca=' + ca)
  if (cert) args.push('--client-cert=' + cert)
  if (key) args.push('--client-key=' + key)
  for (const name of alpn || []) args.push('--alpn=' + name)

  const output = await new Promise<string>((resolve, reject) => {
    execFile(
      existsSync(installed) ? installed : binary,
      args,
      { env, timeout: 35000, windowsHide: true },
      (error, stdout) => {
        // Exit 1 is a completed diagnostic with a failed check.
        if (!error || error.code === 1) return resolve(stdout)
        if (error.code === 'ENOENT') return reject(new Error('TOOLKIT_NOT_FOUND'))
        reject(
          new Error(
            error.killed
              ? 'Toolkit timed out.'
              : 'Toolkit could not run (exit ' + error.code + '). Check the configuration and certificate files.',
          ),
        )
      },
    )
  })
  const { raw, ...checks } = parseReport(output)
  return { raw, report: { target, mqttVersion, ...checks } }
}
