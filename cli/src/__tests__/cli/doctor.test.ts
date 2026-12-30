import { join } from 'path'
import { writeFileSync } from 'fs'
import { createCli } from '../helpers/cli'

describe('mqttx doctor', () => {
  const cli = createCli()
  const args = ['doctor', '-h', 'broker.example.com', '-l', 'mqtts', '--json']

  it('returns setup guidance without prompting when Toolkit is missing', async () => {
    const { code, stdout } = await cli.launch(args, { env: { PATH: cli.directory } }).closed
    expect(code).toBe(2)
    expect(JSON.parse(stdout).error).toBe('TOOLKIT_NOT_FOUND')
  })

  it('rejects a host that embeds credentials or changes the endpoint', async () => {
    const { code, stdout } = await cli.launch(['doctor', '-h', 'user:secret@host', '--json']).closed
    expect(code).toBe(2)
    expect(stdout).not.toContain('secret')
    expect(JSON.parse(stdout).error).toBe('DOCTOR_ERROR')
  })

  it('returns exit 2 and JSON for invalid CLI arguments when --json is set', async () => {
    for (const argv of [
      ['doctor', '--json'],
      ['doctor', '-h', '--json'],
      ['doctor', '-h', '127.0.0.1', '-p', '--json'],
      ['doctor', '-h', '127.0.0.1', '--password-env', '--json'],
      ['doctor', '-h', '127.0.0.1', '-l', 'ws', '--json'],
      ['doctor', '-h', '127.0.0.1', '-V', '3.1', '--json'],
    ]) {
      const { code, stdout } = await cli.launch(argv).closed
      expect(code).toBe(2)
      expect(JSON.parse(stdout).error).toBe('DOCTOR_ERROR')
    }
  })

  it('does not echo an inline password in argument errors', async () => {
    for (const flags of [[], ['--json']]) {
      const { code, output } = await cli.launch(['doctor', '-h', 'localhost', '--password=secret', ...flags]).closed
      expect(code).toBe(2)
      expect(output).not.toContain('secret')
      expect(output).toContain('--password-env')
    }
  })

  it('rejects password-only authentication with a clear message', async () => {
    const { code, stdout } = await cli.launch([...args, '--password-env', 'TEST_PASSWORD'], {
      env: { PATH: cli.directory, TEST_PASSWORD: 'secret' },
    }).closed
    expect(code).toBe(2)
    expect(stdout).not.toContain('secret')
    const parsed = JSON.parse(stdout)
    expect(parsed.error).toBe('DOCTOR_ERROR')
    expect(parsed.message).toMatch(/username/i)
  })

  if (process.platform === 'win32') return

  it('reports malformed Toolkit JSON without echoing the output', async () => {
    writeFileSync(join(cli.directory, 'emqx-toolkit'), '#!/bin/sh\necho invalid-secret\n', { mode: 0o700 })
    const { code, stdout } = await cli.launch(args, { env: { PATH: cli.directory } }).closed
    expect(code).toBe(2)
    expect(JSON.parse(stdout).message).toMatch(/invalid or unsupported toolkit report/i)
    expect(stdout).not.toContain('secret')
  })

  it('keeps failed checks, reason codes, and factual evidence without leaking passwords or product advice', async () => {
    const tool = join(cli.directory, 'emqx-toolkit')
    writeFileSync(
      tool,
      `#!/bin/sh
case "$*" in *secret*) exit 2;; esac
[ "$MQTTX_DOCTOR_PASSWORD" = secret ] || exit 2
[ "$2" = mqtts://broker.example.com:8883 ] || exit 2
case "$*" in *"--investigate off"*) ;; *) exit 2;; esac
echo '{"schema_version":2,"started_at":"2026-12-22T08:42:16Z","probe_client_id":"probe","checks":[{"stage":"mqtt","status":"fail","elapsed_ms":10,"summary":"Not authorized","evidence":["MQTT 5 CONNACK code 0x87.","Names: broker.emqx.io","Subject: CN=*.emqx.io","Issuer: O=EMQX","Check EMQX logs."],"next_steps":["Check EMQX logs."]}]}'
exit 1
`,
      { mode: 0o700 },
    )
    const { code, stdout } = await cli.launch([...args, '-u', 'alice', '--password-env', 'TEST_PASSWORD'], {
      env: { PATH: cli.directory, TEST_PASSWORD: 'secret' },
    }).closed
    expect(code).toBe(1)
    expect(stdout).not.toMatch(/secret|Check EMQX logs/)
    expect(JSON.parse(stdout).checks[0]).toMatchObject({
      stage: 'CONNECT',
      status: 'fail',
      code: '0x87',
      ms: 10,
      evidence: [
        'MQTT 5 CONNACK code 0x87.',
        'Names: broker.emqx.io',
        'Subject: CN=*.emqx.io',
        'Issuer: O=EMQX',
        'Check Broker logs.',
      ],
    })
  })
})
