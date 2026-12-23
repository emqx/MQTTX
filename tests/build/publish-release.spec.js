const assert = require('assert')
const fs = require('fs-extra')
const os = require('os')
const path = require('path')
const { createHash } = require('crypto')
const { spawnSync } = require('child_process')

const script = path.join(__dirname, '../../scripts/publish-release.sh')
const macos = [
  'latest-mac.yml',
  'mqttx-cli.tar.gz',
  ...['arm64', 'x64'].flatMap((arch) => [`mqttx-cli-macos-${arch}`, `mqttx-cli-macos-${arch}.tar.gz`]),
  ...['', '-arm64'].flatMap((arch) =>
    ['.dmg', '-mac.zip'].flatMap((type) => [`MQTTX-9.9.9${arch}${type}`, `MQTTX-9.9.9${arch}${type}.blockmap`]),
  ),
]
const others = `latest.yml latest-linux.yml latest-linux-arm64.yml MQTTX-9.9.9.AppImage MQTTX-9.9.9-arm64.AppImage
  MQTTX_9.9.9_amd64.deb MQTTX_9.9.9_arm64.deb MQTTX-9.9.9.x86_64.rpm MQTTX-9.9.9.aarch64.rpm MQTTX_9.9.9_amd64.snap
  MQTTX-Setup-9.9.9.exe MQTTX-Setup-9.9.9.exe.blockmap MQTTX-Setup-9.9.9-x64.exe MQTTX-Setup-9.9.9-x64.exe.blockmap
  MQTTX-Setup-9.9.9-ia32.exe MQTTX-Setup-9.9.9-ia32.exe.blockmap MQTTX-9.9.9-x64-win.zip MQTTX-9.9.9-ia32-win.zip
  mqttx-cli-linux-x64 mqttx-cli-linux-arm64 mqttx-cli-alpine-x64 mqttx-cli-alpine-arm64 mqttx-cli-win-x64.exe
  mqttx-cli-win-arm64.exe`.split(/\s+/)

const stubs = {
  gh: `case "$1 $2" in
    "api "*) cat "$ROOT/release.json" ;;
    "release download") cp "$ROOT/github/"* "$7" ;;
    "attestation verify") [ "$3" != "$UNSIGNED" ] ;;
    "release upload") echo "github $4" >> "$ROOT/log"; cp "$4" "$ROOT/github/" ;;
  esac`,
  aws: 'echo "s3 $4" >> "$ROOT/log"; cp "$4" "$ROOT/cdn/$4"',
  curl: `for url; do :; done; name=\${url##*/}; echo "cdn $name" >> "$ROOT/log"
    if [ "$name" = "$STALE" ]; then echo stale > ../from-cdn; else cp "$ROOT/cdn/$name" ../from-cdn; fi`,
}

if (process.platform === 'linux') {
  describe('publish-release.sh', function () {
    this.timeout(30000)
    let root
    const asset = (name) => path.join(root, 'github', name)
    const feed = (files, version = '9.9.9') => {
      const sha512 = (name) =>
        createHash('sha512')
          .update(fs.readFileSync(asset(name)))
          .digest('base64')
      const entries = files.map((name) => `  - url: ${name}\n    sha512: ${sha512(name)}\n    size: 1\n`).join('')
      return `version: ${version}\nfiles:\n${entries}path: ${files[0]}\nsha512: ${sha512(files[0])}\n`
    }

    beforeEach(() => {
      root = fs.mkdtempSync(path.join(os.tmpdir(), 'mqttx-publish-'))
      for (const directory of ['bin', 'github', 'cdn']) fs.mkdirSync(path.join(root, directory))
      for (const [name, body] of Object.entries(stubs)) {
        fs.writeFileSync(path.join(root, 'bin', name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
      }
      for (const name of [...macos, ...others, 'notes.png']) fs.writeFileSync(asset(name), `content of ${name}`)
      fs.writeFileSync(asset('latest-mac.yml'), feed(['MQTTX-9.9.9-mac.zip', 'MQTTX-9.9.9-arm64.dmg']))
      fs.writeFileSync(asset('latest.yml'), feed(['MQTTX-Setup-9.9.9.exe', 'MQTTX-Setup-9.9.9-x64.exe']))
      fs.writeFileSync(asset('latest-linux.yml'), feed(['MQTTX-9.9.9.AppImage']))
      fs.writeFileSync(asset('latest-linux-arm64.yml'), feed(['MQTTX-9.9.9-arm64.AppImage']))
    })
    afterEach(() => fs.removeSync(root))

    const publish = ({ change = () => {}, prerelease = false, ...env } = {}) => {
      const release = {
        prerelease,
        published_at: '2026-12-24T10:00:00Z',
        assets: fs.readdirSync(path.join(root, 'github')).map((name) => ({
          name,
          state: 'uploaded',
          digest: `sha256:${createHash('sha256')
            .update(fs.readFileSync(asset(name)))
            .digest('hex')}`,
          created_at: others.includes(name) ? '2026-12-24T10:09:00Z' : '2026-12-24T09:00:00Z',
        })),
      }
      change(release.assets)
      fs.writeFileSync(path.join(root, 'release.json'), JSON.stringify(release))
      fs.writeFileSync(path.join(root, 'log'), '')
      const { status, stdout, stderr } = spawnSync('bash', [script, 'v9.9.9'], {
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${root}/bin:${process.env.PATH}`,
          ROOT: root,
          GH_REPO: 'emqx/MQTTX',
          AWS_S3_BUCKET: 'bucket',
          WAIT_SECONDS: '0',
          ...env,
        },
      })
      const log = fs.readFileSync(path.join(root, 'log'), 'utf8').trim().split('\n').filter(Boolean)
      return { status, log, output: stdout + stderr }
    }

    it('copies the packages first, then the update metadata, then the checksums', () => {
      const { status, log, output } = publish()
      assert.strictEqual(status, 0, output)
      const feeds = ['latest-linux-arm64.yml', 'latest-linux.yml', 'latest-mac.yml', 'latest.yml']
      const last = [feeds, ['SHA256SUMS']].flatMap((names) =>
        ['s3', 'cdn'].flatMap((to) => names.map((n) => `${to} ${n}`)),
      )
      last.push('github SHA256SUMS')
      assert.deepStrictEqual(log.slice(-last.length), last)
      assert.strictEqual(log.length, 2 * (macos.length + others.length + 2) + 1)
      assert.strictEqual(fs.readFileSync(asset('SHA256SUMS'), 'utf8').trim().split('\n').length, 39)
    })

    it('can run again, but not with other files', () => {
      assert.strictEqual(publish().status, 0)
      const { status, log } = publish()
      assert.strictEqual(status, 0)
      assert(!log.includes('github SHA256SUMS'))
      fs.writeFileSync(asset('mqttx-cli-linux-x64'), 'rebuilt')
      const changed = publish()
      assert.match(changed.output, /Published files changed/)
      assert.deepStrictEqual([changed.status, changed.log], [1, []])
    })

    it('does not copy pre-releases to the CDN', () => {
      const { status, log } = publish({ prerelease: true })
      assert.deepStrictEqual([status, log], [0, ['github SHA256SUMS']])
    })

    const edit = (name, change) => (assets) => change(assets.find((item) => item.name === name))
    for (const [name, error, options, prepare = () => {}] of [
      [
        'a missing package',
        /has no MQTTX-9.9.9-arm64-mac.zip/,
        {},
        () => fs.removeSync(asset('MQTTX-9.9.9-arm64-mac.zip')),
      ],
      ['an unfinished upload', /has no latest.yml/, { change: edit('latest.yml', (a) => (a.state = 'starter')) }],
      [
        'a damaged download',
        /digest on GitHub/,
        { change: edit('latest.yml', (a) => (a.digest = `sha256:${'0'.repeat(64)}`)) },
      ],
      [
        'a Linux file from the draft',
        /Not built by this release: mqttx-cli-linux-x64/,
        { change: edit('mqttx-cli-linux-x64', (a) => (a.created_at = '2026-12-24T09:00:00Z')) },
      ],
      ['a macOS file from elsewhere', /MQTTX-9.9.9.dmg was not signed/, { UNSIGNED: 'MQTTX-9.9.9.dmg' }],
      [
        'metadata for another file',
        /latest.yml does not match MQTTX-Setup-9.9.9.exe/,
        {},
        () => fs.writeFileSync(asset('MQTTX-Setup-9.9.9.exe'), 'other'),
      ],
      [
        'metadata for another version',
        /latest-linux.yml is not for 9.9.9/,
        {},
        () => fs.writeFileSync(asset('latest-linux.yml'), feed(['MQTTX-9.9.9.AppImage'], '9.9.8')),
      ],
    ]) {
      it(`stops before copying anything for ${name}`, () => {
        prepare()
        const { status, log, output } = publish(options)
        assert.match(output, error)
        assert.deepStrictEqual([status, log], [1, []])
      })
    }

    it('does not switch the metadata when the CDN has another package', () => {
      const { status, log, output } = publish({ STALE: 'MQTTX-9.9.9.dmg' })
      assert.match(output, /The CDN has a different MQTTX-9.9.9.dmg/)
      assert.strictEqual(status, 1)
      assert(!log.some((line) => /latest|SHA256SUMS/.test(line)))
    })
  })
}
