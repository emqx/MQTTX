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

  if (process.platform === 'win32') return

  it('keeps failed checks and reason codes without leaking passwords or broker-specific advice', async () => {
    const tool = join(cli.directory, 'emqx-toolkit')
    writeFileSync(
      tool,
      `#!/bin/sh
case "$*" in *secret*) exit 2;; esac
[ "$MQTTX_DOCTOR_PASSWORD" = secret ] || exit 2
[ "$2" = mqtts://broker.example.com:8883 ] || exit 2
case "$*" in *"--investigate off"*) ;; *) exit 2;; esac
echo '{"schema_version":2,"started_at":"2026-12-22T08:42:16Z","probe_client_id":"probe","checks":[{"stage":"mqtt","status":"fail","elapsed_ms":10,"summary":"Not authorized","evidence":["MQTT 5 CONNACK code 0x87.","Check EMQX logs."],"next_steps":["Check EMQX logs."]}]}'
exit 1
`,
      { mode: 0o700 },
    )
    const { code, stdout } = await cli.launch([...args, '-u', 'alice', '--password-env', 'TEST_PASSWORD'], {
      env: { PATH: cli.directory, TEST_PASSWORD: 'secret' },
    }).closed
    expect(code).toBe(1)
    expect(stdout).not.toMatch(/secret|EMQX/)
    expect(JSON.parse(stdout).checks[0]).toMatchObject({ stage: 'CONNECT', status: 'fail', code: '0x87', ms: 10 })
  })
})
