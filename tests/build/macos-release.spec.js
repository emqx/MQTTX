const assert = require('assert')
const fs = require('fs-extra')
const os = require('os')
const path = require('path')
const { createHash } = require('crypto')
const { execFileSync, spawnSync } = require('child_process')
const yaml = require('js-yaml')
const { version } = require('../../package.json')

const scripts = path.join(__dirname, '../../scripts/macos')

describe('macOS release scripts', function () {
  this.timeout(30000)
  let directory

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mqttx-macos-release-'))
  })
  afterEach(() => fs.removeSync(directory))

  it('describes the final packages in latest-mac.yml and the blockmaps', () => {
    const names = ['mac.zip', 'arm64-mac.zip'].map((suffix) => `MQTTX-${version}-${suffix}`)
    names.push(`MQTTX-${version}.dmg`, `MQTTX-${version}-arm64.dmg`)
    names.forEach((name) => fs.writeFileSync(path.join(directory, name), `final ${name}`))
    const files = [...names].reverse().map((url) => ({ url, sha512: 'stale', size: 1 }))
    const manifest = path.join(directory, version.endsWith('-test') ? 'test-mac.yml' : 'latest-mac.yml')
    const releaseDate = '2026-12-23T04:03:57.597Z'
    fs.writeFileSync(manifest, yaml.dump({ version, files, path: names[1], sha512: 'stale', releaseDate }))

    execFileSync('node', [path.join(scripts, 'refresh-update-metadata.js'), directory])

    const expected = names.map((url) => {
      const content = fs.readFileSync(path.join(directory, url))
      assert(fs.statSync(path.join(directory, `${url}.blockmap`)).size > 0)
      return { url, sha512: createHash('sha512').update(content).digest('base64'), size: content.length }
    })
    assert.deepStrictEqual(yaml.load(fs.readFileSync(manifest, 'utf8')), {
      version,
      files: expected,
      path: names[0],
      sha512: expected[0].sha512,
      releaseDate,
    })
  })

  const notarize = (name, status, exitCode = 0) => {
    const calls = path.join(directory, 'calls')
    const stub = `#!/bin/sh\necho "$(basename "$0") $1 $2" >> "${calls}"\n[ "$2" != submit ] || { echo '{"id":"1","status":"${status}"}'; exit ${exitCode}; }\n`
    for (const tool of ['xcrun', 'ditto']) fs.writeFileSync(path.join(directory, tool), stub, { mode: 0o755 })
    const env = { ...process.env, PATH: `${directory}${path.delimiter}${process.env.PATH}`, MACOS_KEYCHAIN: 'test' }
    const result = spawnSync('node', [path.join(scripts, 'notarize.js'), path.join(directory, name)], { env })
    const tools = fs.readFileSync(calls, 'utf8').trim().split('\n')
    return { status: result.status, tools }
  }

  if (process.platform !== 'win32') {
    for (const edition of ['node', 'rust']) {
      it('signs and verifies both ' + edition + ' CLI binaries with the expected entitlements', () => {
        const prefix = edition === 'rust' ? 'mqttx-cli-rs' : 'mqttx-cli'
        const env = {
          PATH: directory + ':' + process.env.PATH,
          SIGN_IDENTITY: 'Developer ID Application: Test',
          MACOS_KEYCHAIN: 'fixture',
          GITHUB_EVENT_NAME: 'push',
        }
        const run = (script, args, overrides = {}) =>
          spawnSync('bash', [path.join(scripts, script), ...args], {
            cwd: directory,
            env: { ...env, ...overrides },
            encoding: 'utf8',
          })
        fs.mkdirSync(path.join(directory, 'release'))
        for (const arch of ['arm64', 'x64'])
          fs.writeFileSync(path.join(directory, 'release', prefix + '-macos-' + arch), '')
        for (const [name, stub] of Object.entries({
          codesign: 'echo "$*" >> calls',
          lipo: 'case "$2" in *arm64) echo arm64;; *x64) echo x86_64;; esac',
          node: 'echo "$*" >> calls',
        }))
          fs.writeFileSync(path.join(directory, name), '#!/bin/sh\n' + stub + '\n', { mode: 0o755 })
        assert.notStrictEqual(run('sign-cli.sh', [edition], { SIGN_IDENTITY: '-' }).status, 0)
        assert.notStrictEqual(run('sign-cli.sh', [edition], { MACOS_KEYCHAIN: '' }).status, 0)
        const result = run('sign-cli.sh', [edition])
        assert.strictEqual(result.status, 0, result.stderr)
        for (const arch of ['arm64', 'x64']) {
          const file = 'release/' + prefix + '-macos-' + arch
          assert.strictEqual(run('verify-cli.sh', [file, arch]).status, 0)
          assert.notStrictEqual(run('verify-cli.sh', [file, 'wrong']).status, 0)
        }
        const calls = fs.readFileSync(path.join(directory, 'calls'), 'utf8').trim().split('\n')
        assert.strictEqual(calls.filter((c) => c.includes('--timestamp --options runtime')).length, 2)
        assert.strictEqual(
          calls.filter((c) => c.includes('--check-notarization') && c.includes(env.SIGN_IDENTITY)).length,
          2,
        )
        assert.strictEqual(
          calls[4],
          'scripts/macos/notarize.js release/' + prefix + '-macos-arm64 release/' + prefix + '-macos-x64',
        )
        if (edition === 'rust') assert(!calls.some((c) => c.includes('--entitlements')))
        else
          for (const arch of ['arm64', 'x64'])
            assert(calls.some((c) => c.includes('--entitlements scripts/macos/cli-' + arch + '.plist')))
      })
    }

    it('staples accepted disk images but not executables', () => {
      assert.deepStrictEqual(notarize('MQTTX.dmg', 'Accepted'), {
        status: 0,
        tools: ['xcrun notarytool submit', 'xcrun stapler staple'],
      })
      fs.removeSync(path.join(directory, 'calls'))
      assert.deepStrictEqual(notarize('mqttx', 'Accepted'), {
        status: 0,
        tools: ['ditto -c -k', 'xcrun notarytool submit'],
      })
    })

    for (const [name, ...result] of [
      ['Apple does not accept a file', 'Invalid'],
      ['notarytool fails', 'Accepted', 1],
    ]) {
      it(`stops and prints the log when ${name}`, () => {
        const { status, tools } = notarize('MQTTX.dmg', ...result)
        assert.notStrictEqual(status, 0)
        assert.deepStrictEqual(tools, ['xcrun notarytool submit', 'xcrun notarytool log'])
      })
    }
  }

  it('leaves builds without a signing keychain alone', async () => {
    assert.deepStrictEqual([process.env.MACOS_KEYCHAIN, process.env.SIGN_IDENTITY], [undefined, undefined])
    const packager = { appInfo: { productFilename: 'MQTTX' } }
    await require('../../scripts/macos/notarize')({ appOutDir: directory, electronPlatformName: 'darwin', packager })
  })
})
