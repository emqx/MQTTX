const assert = require('assert')
const fs = require('fs-extra')
const os = require('os')
const path = require('path')
const { createHash } = require('crypto')
const { spawnSync } = require('child_process')
const { version } = require('../../package.json')

const root = path.join(__dirname, '../..')
const feeds = ['latest.yml', 'latest-linux.yml', 'latest-linux-arm64.yml', 'latest-mac.yml']
const packages = `.dmg .dmg.blockmap -mac.zip -mac.zip.blockmap -arm64.dmg -arm64.dmg.blockmap -arm64-mac.zip
  -arm64-mac.zip.blockmap .AppImage -arm64.AppImage .x86_64.rpm .aarch64.rpm -x64-win.zip -ia32-win.zip`
  .split(/\s+/)
  .map((suffix) => `MQTTX-${version}${suffix}`)
for (const suffix of ['amd64.deb', 'arm64.deb', 'amd64.snap']) packages.push(`MQTTX_${version}_${suffix}`)
for (const suffix of ['', '-x64', '-ia32']) {
  packages.push(`MQTTX-Setup-${version}${suffix}.exe`, `MQTTX-Setup-${version}${suffix}.exe.blockmap`)
}
for (const arch of ['x64', 'arm64']) {
  packages.push(`mqttx-cli-win-${arch}.exe`, `mqttx-cli-macos-${arch}.tar.gz`)
  packages.push(...['linux', 'alpine', 'macos'].map((system) => `mqttx-cli-${system}-${arch}`))
}
packages.push('mqttx-cli.tar.gz')

const stubs = {
  gh: `case "$*" in
    *isDraft*) cat "$ROOT/draft" ;;
    *assets*) cd "$ROOT/github" && sha256sum * ;;
    "release view"*) [ -f "$ROOT/draft" ] ;;
    "release create"*) echo "$*" >> "$ROOT/log"; echo true > "$ROOT/draft" ;;
    "release upload"*) shift 4; echo "github $#" >> "$ROOT/log"; cp "$@" "$ROOT/github/"; [ -z "$LOST" ] || rm "$ROOT/github/$LOST" ;;
  esac`,
  aws: 'echo "s3 $4" >> "$ROOT/log"; cp "$4" "$ROOT/cdn/$4"',
  curl: `for url; do :; done; name=\${url##*/}; echo "cdn $name" >> "$ROOT/log"
    if [ "$name" = "$STALE" ]; then echo stale > ../from-cdn; else cp "$ROOT/cdn/$name" ../from-cdn; fi`,
}

if (process.platform === 'linux') {
  describe('release-packages.sh', function () {
    this.timeout(30000)
    let work
    const file = (name) => path.join(work, 'packages', name)
    const feed = (files, feedVersion = version) => {
      const sha512 = (name) =>
        createHash('sha512')
          .update(fs.readFileSync(file(name)))
          .digest('base64')
      const entries = files.map((name) => `  - url: ${name}\n    sha512: ${sha512(name)}\n    size: 1\n`).join('')
      return `version: ${feedVersion}\nfiles:\n${entries}path: ${files[0]}\nsha512: ${sha512(files[0])}\n`
    }

    beforeEach(() => {
      work = fs.mkdtempSync(path.join(os.tmpdir(), 'mqttx-release-'))
      for (const directory of ['bin', 'packages', 'github', 'cdn']) fs.mkdirSync(path.join(work, directory))
      for (const [name, body] of Object.entries(stubs)) {
        fs.writeFileSync(path.join(work, 'bin', name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
      }
      for (const name of packages) fs.writeFileSync(file(name), `content of ${name}`)
      fs.writeFileSync(file('latest.yml'), feed([`MQTTX-Setup-${version}.exe`, `MQTTX-Setup-${version}-x64.exe`]))
      fs.writeFileSync(file('latest-linux.yml'), feed([`MQTTX-${version}.AppImage`]))
      fs.writeFileSync(file('latest-linux-arm64.yml'), feed([`MQTTX-${version}-arm64.AppImage`]))
      fs.writeFileSync(file('latest-mac.yml'), feed([`MQTTX-${version}-mac.zip`, `MQTTX-${version}-arm64-mac.zip`]))
      fs.writeFileSync(path.join(work, 'log'), '')
    })
    afterEach(() => fs.removeSync(work))

    const release = (mode = 'upload', env = {}) => {
      const { status, stdout, stderr } = spawnSync('scripts/release-packages.sh', [path.join(work, 'packages'), mode], {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, PATH: `${work}/bin:${process.env.PATH}`, ROOT: work, AWS_S3_BUCKET: 'bucket', ...env },
      })
      const log = fs.readFileSync(path.join(work, 'log'), 'utf8').split('\n').filter(Boolean)
      return { status, log, output: stdout + stderr }
    }

    it('only checks the packages in a rehearsal', () => {
      const { status, log, output } = release('')
      assert.deepStrictEqual([status, log], [0, []], output)
      assert.strictEqual(output.trim().split('\n').length, 38)
    })

    it('fills the draft, then copies packages, update metadata and checksums to the CDN', () => {
      const { status, log, output } = release()
      assert.strictEqual(status, 0, output)
      assert.match(log[0], new RegExp(`^release create v${version} --draft`))
      assert.strictEqual(log[1], 'github 38')
      const order = [packages, feeds, ['SHA256SUMS']].flatMap((names) => [
        ...names.map(() => 's3'),
        ...names.map(() => 'cdn'),
      ])
      const copies = log.slice(2, -1)
      assert.deepStrictEqual(
        copies.map((line) => line.split(' ')[0]),
        order,
      )
      assert.deepStrictEqual(
        copies
          .slice(-10, -6)
          .map((line) => line.slice(3))
          .sort(),
        [...feeds].sort(),
      )
      assert.strictEqual(log[log.length - 1], 'github 1')
      assert(fs.existsSync(path.join(work, 'github/SHA256SUMS')))
    })

    it('keeps an existing draft, but never changes a published release', () => {
      fs.writeFileSync(path.join(work, 'draft'), 'true')
      assert.strictEqual(release().log[0], 'github 38')
      fs.writeFileSync(path.join(work, 'draft'), 'false')
      fs.writeFileSync(path.join(work, 'log'), '')
      fs.removeSync(file('SHA256SUMS'))
      const { status, log, output } = release()
      assert.match(output, /already published/)
      assert.deepStrictEqual([status, log], [1, []])
    })

    for (const [name, error, change] of [
      ['a package is missing', /< MQTTX-Setup.*-x64.exe/, () => fs.removeSync(file(`MQTTX-Setup-${version}-x64.exe`))],
      ['there is an unknown file', /> other.zip/, () => fs.writeFileSync(file('other.zip'), 'other')],
      [
        'a feed describes another file',
        /latest.yml does not match/,
        () => fs.writeFileSync(file(`MQTTX-Setup-${version}.exe`), 'other'),
      ],
      [
        'a feed is for another version',
        /latest-linux.yml is not for/,
        () => fs.writeFileSync(file('latest-linux.yml'), feed([`MQTTX-${version}.AppImage`], '0.0.1')),
      ],
    ]) {
      it(`uploads nothing when ${name}`, () => {
        change()
        const { status, log, output } = release()
        assert.match(output, error)
        assert.deepStrictEqual([status, log], [1, []])
      })
    }

    it('stops when the draft or the CDN has another file', () => {
      const lost = release('upload', { LOST: 'mqttx-cli.tar.gz' })
      assert.match(lost.output, /The draft does not have these files: \w+ {2}mqttx-cli.tar.gz/)
      assert.strictEqual(lost.status, 1)
      fs.removeSync(file('SHA256SUMS'))
      const stale = release('upload', { STALE: `MQTTX-${version}.dmg` })
      assert.match(stale.output, /The CDN has a different MQTTX-.*\.dmg/)
      assert.strictEqual(stale.status, 1)
      assert(!stale.log.some((line) => /latest|SHA256SUMS/.test(line)))
    })
  })
}
