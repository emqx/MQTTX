const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawnSync } = require('child_process')
const releaseVersion = require('../../scripts/release-version')

describe('release versions', () => {
  const version = (event, ref) => releaseVersion(event, ref, '1.14.0', '1.14.0')
  it('accepts only a matching stable tag or an explicit test build', () => {
    assert.strictEqual(version('pull_request', 'refs/pull/12/merge'), '1.14.1-test')
    assert.strictEqual(version('push', 'refs/tags/v1.14.0'), '1.14.0')
    assert.strictEqual(version('push', 'refs/tags/v1.14.1-test'), '1.14.1-test')
    for (const ref of ['refs/tags/v1.14.1', 'refs/tags/v1.14.1-rc', 'refs/heads/v1.14.1-test']) {
      assert.throws(() => version('push', ref))
    }
    assert.throws(() => releaseVersion('push', 'refs/tags/v1.14.0', '1.14.0', '1.13.3'))
  })
  it('only allows a signed manual rehearsal from main', () => {
    assert.strictEqual(version('workflow_dispatch', 'refs/heads/main'), '1.14.0')
    assert.throws(() => version('workflow_dispatch', 'refs/tags/v1.14.0'))
    assert.throws(() => version('workflow_dispatch', 'refs/heads/feature'))
  })
})

if (process.platform !== 'win32') {
  describe('macOS disk image cleanup', () => {
    it('only retries busy detach, preserving arguments and the final status', () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mqttx-dmg-'))
      try {
        const wrapper = fs.readFileSync(path.join(__dirname, '../../scripts/macos/bin/hdiutil'), 'utf8')
        fs.writeFileSync(
          path.join(dir, 'hdiutil'),
          '#!/bin/bash\necho "$1 $2 $3" >> calls\n[[ $(wc -l < calls) -ge $SUCCESS ]] || exit "$STATUS"\n',
          { mode: 0o755 },
        )
        fs.writeFileSync(path.join(dir, 'sleep'), '#!/bin/bash\nexit 0\n', { mode: 0o755 })
        const run = (action, status, success, count, expected) => {
          fs.writeFileSync(path.join(dir, 'calls'), '')
          const result = spawnSync(
            'bash',
            ['-c', wrapper.replaceAll('/usr/bin/hdiutil', 'hdiutil'), 'wrapper', action, '-force', '/dev/disk1'],
            {
              cwd: dir,
              env: { PATH: `${dir}:${process.env.PATH}`, STATUS: status, SUCCESS: success },
            },
          )
          assert.strictEqual(result.status, expected, result.stderr.toString())
          assert.strictEqual(
            fs.readFileSync(path.join(dir, 'calls'), 'utf8'),
            `${action} -force /dev/disk1\n`.repeat(count),
          )
        }
        run('detach', 16, 3, 3, 0)
        run('detach', 16, 9, 4, 16)
        run('detach', 2, 9, 1, 2)
        run('attach', 16, 9, 1, 16)
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })
  })
}
