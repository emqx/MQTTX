const assert = require('assert')
const fs = require('fs-extra')
const os = require('os')
const path = require('path')
const { createHash } = require('crypto')
const { spawnSync } = require('child_process')
const version = '1.14.0'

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
    "api "*/commits/*) echo "$GITHUB_SHA" ;;
    "api "*/releases/assets/*)
      name=$(cat "$ROOT/ids/\${2##*/}")
      echo "$name" >> "$ROOT/reads"
      if [ "$name" = "$CORRUPT" ]; then echo broken; else cat "$ROOT/github/$name"; fi ;;
    "release view --json"*) echo "\${GITHUB_REF##*/}" ;;
    "release view "*" --json"*)
      node - "$3" <<'JS'
const fs = require('fs')
const { createHash } = require('crypto')
const { ROOT } = process.env
const assets = fs.readdirSync(ROOT + '/github').map((name) => {
  const file = ROOT + '/github/' + name
  const id = fs.statSync(file).ino + (process.env.REPLACED === name && fs.existsSync(ROOT + '/reads') ? 1 : 0)
  fs.writeFileSync(ROOT + '/ids/' + id, name)
  return { name, id, state: 'uploaded', apiUrl: 'assets/' + id, digest: 'sha256:' + createHash('sha256').update(fs.readFileSync(file)).digest('hex') }
})
console.log(JSON.stringify({ assets, databaseId: 1, tagName: process.argv[2],
  isDraft: fs.readFileSync(ROOT + '/draft', 'utf8').trim() === 'true', isPrerelease: fs.existsSync(ROOT + '/prerelease') }))
JS
      ;;
    "release view"*) [ -f "$ROOT/draft" ] || { echo "release not found" >&2; exit 1; } ;;
    "release create"*)
      echo "$*" >> "$ROOT/log"
      echo true > "$ROOT/draft"
      case "$*" in *--prerelease*) touch "$ROOT/prerelease" ;; esac ;;
    "release upload"*)
      shift 3
      echo "github $#" >> "$ROOT/log"
      for name; do
        [ ! -f "$ROOT/github/$name" ] || exit 2
        [ "$name" = "$LOST" ] || cp "$name" "$ROOT/github/"
      done ;;
    "release download"*) cp "$ROOT/github/SHA256SUMS" SHA256SUMS ;;
    *) exit 3 ;;
  esac`,
  aws: `name=\${6##*/}
    case "$2" in
      head-object) [ -f "$ROOT/cdn/$name" ] || { echo "(404)" >&2; exit 1; } ;;
      get-object) cp "$ROOT/cdn/$name" "$7" ;;
      put-object)
        [ "$9" = --if-none-match ] && [ "\${10}" = '*' ] && [ ! -f "$ROOT/cdn/$name" ] || exit 2
        echo "s3 $name" >> "$ROOT/log"
        cp "$8" "$ROOT/cdn/$name"
        if [ "$PUBLISH" = "$name" ]; then echo false > "$ROOT/draft"; fi ;;
      *) exit 3 ;;
    esac`,
  curl: `name=\${7##*/}; echo "cdn $name" >> "$ROOT/log"
    if [ "$name" = "$STALE" ]; then echo stale > "$6"; else cp "$ROOT/cdn/$name" "$6"; fi`,
}

if (process.platform !== 'win32') {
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
      for (const directory of ['bin', 'packages', 'github', 'cdn', 'ids']) fs.mkdirSync(path.join(work, directory))
      for (const [name, body] of Object.entries(stubs)) {
        fs.writeFileSync(path.join(work, 'bin', name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
      }
      for (const name of packages) fs.writeFileSync(file(name), `content of ${name}`)
      fs.writeFileSync(file('latest.yml'), feed([`MQTTX-Setup-${version}.exe`, `MQTTX-Setup-${version}-x64.exe`]))
      fs.writeFileSync(file('latest-linux.yml'), feed([`MQTTX-${version}.AppImage`]))
      fs.writeFileSync(file('latest-linux-arm64.yml'), feed([`MQTTX-${version}-arm64.AppImage`]))
      fs.writeFileSync(file('latest-mac.yml'), feed([`MQTTX-${version}-mac.zip`, `MQTTX-${version}-arm64-mac.zip`]))
      fs.writeJsonSync(path.join(work, 'package.json'), { version })
    })
    afterEach(() => fs.removeSync(work))

    const release = (mode = 'stable', env = {}) => {
      fs.removeSync(file('SHA256SUMS'))
      fs.writeFileSync(path.join(work, 'log'), '')
      const { status, stdout, stderr } = spawnSync(
        path.join(root, 'scripts/release-packages.sh'),
        [path.join(work, 'packages'), mode],
        {
          cwd: work,
          encoding: 'utf8',
          env: {
            PATH: `${work}/bin:${process.env.PATH}`,
            ROOT: work,
            AWS_S3_BUCKET: 'bucket',
            GH_REPO: 'emqx/MQTTX',
            GITHUB_EVENT_NAME: mode === 'published' ? 'release' : 'push',
            GITHUB_REF: `refs/tags/v${version}`,
            GITHUB_SHA: 'abc123',
            ...env,
          },
        },
      )
      const log = fs.readFileSync(path.join(work, 'log'), 'utf8').split('\n').filter(Boolean)
      return { status, log, output: stdout + stderr }
    }

    it('only checks the packages in a rehearsal', () => {
      const { status, log, output } = release('check')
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
      const { status, log, output } = release()
      assert.match(output, /Unexpected draft state/)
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
      const lost = release('stable', { LOST: 'mqttx-cli.tar.gz' })
      assert.match(lost.output, /Missing release asset mqttx-cli.tar.gz/)
      assert.strictEqual(lost.status, 1)
      const stale = release('stable', { STALE: `MQTTX-${version}.dmg` })
      assert.match(stale.output, /The CDN has a different MQTTX-.*\.dmg/)
      assert.strictEqual(stale.status, 1)
      assert(!stale.log.some((line) => /latest|SHA256SUMS/.test(line)))
    })

    it('uploads a test draft with its own metadata and no CDN writes', () => {
      const test = '1.14.1-test'
      for (const name of fs.readdirSync(file(''))) {
        fs.renameSync(file(name), file(name.replace(version, test).replace('latest', 'test')))
      }
      for (const [feedName, suffix] of [
        ['test-mac', '-mac.zip'],
        ['test-linux', '.AppImage'],
        ['test-linux-arm64', '-arm64.AppImage'],
        ['test', '-x64-win.zip'],
      ]) {
        fs.writeFileSync(file(feedName + '.yml'), feed([`MQTTX-${test}${suffix}`], test))
      }
      fs.writeJsonSync(path.join(work, 'package.json'), { version: test })
      const { status, log, output } = release('test', { GITHUB_REF: `refs/tags/v${test}` })
      assert.strictEqual(status, 0, output)
      assert.match(log[0], /--prerelease --latest=false/)
      assert.deepStrictEqual(log.slice(1), ['github 38', 'github 1'])
      assert(fs.existsSync(path.join(work, 'github/test-mac.yml')))
      assert.strictEqual(release('stable', { GITHUB_REF: `refs/tags/v${test}` }).status, 1)
      assert.strictEqual(release('published', { GITHUB_REF: `refs/tags/v${test}` }).status, 1)
    })

    it('stages a preview draft once and leaves S3 untouched', () => {
      const preview = '0.1.0-preview-rs.1'
      const tag = 'cli-rs-v' + preview
      const names = ['linux', 'macos', 'win'].flatMap((os) =>
        ['x64', 'arm64'].map((arch) => `mqttx-cli-rs-${os}-${arch}${os === 'win' ? '.exe' : ''}`),
      )
      const dist = path.join(work, 'dist')
      fs.mkdirSync(dist)
      for (const name of names) fs.writeFileSync(path.join(dist, name), name)
      fs.writeFileSync(
        path.join(dist, 'SHA256SUMS'),
        names.map((name) => createHash('sha256').update(name).digest('hex') + '  ' + name + '\n').join(''),
      )
      fs.writeFileSync(path.join(work, 'notes.md'), 'Preview')
      const stage = (ref) =>
        spawnSync('bash', [path.join(root, 'cli-rs/scripts/distribute-preview.sh'), 'draft'], {
          cwd: work,
          encoding: 'utf8',
          env: {
            PATH: work + '/bin:' + process.env.PATH,
            ROOT: work,
            GH_REPO: 'emqx/MQTTX',
            GITHUB_EVENT_NAME: 'push',
            VERSION: preview,
            GITHUB_REF_NAME: ref,
            GITHUB_REF: 'refs/tags/' + ref,
            GITHUB_SHA: 'abc123',
          },
        })
      assert.notStrictEqual(stage('v' + preview).status, 0)
      assert(!fs.existsSync(path.join(work, 'draft')))
      const result = stage(tag)
      assert.strictEqual(result.status, 0, result.stderr)
      const log = fs.readFileSync(path.join(work, 'log'), 'utf8')
      assert.match(log, /--draft .*--notes-file .*--prerelease --latest=false/)
      assert.match(log, /github 6\ngithub 1\n$/)
      assert.deepStrictEqual(fs.readdirSync(path.join(work, 'cdn')), [])
      const retry = stage(tag)
      assert.notStrictEqual(retry.status, 0)
      assert.match(retry.stderr, /release already exists/)
      assert.strictEqual(fs.readFileSync(path.join(work, 'log'), 'utf8'), log)
    })

    it('registers the regular release with the original repository and tag only', () => {
      const script = path.join(root, 'scripts/release-register.sh')
      fs.writeFileSync(
        path.join(work, 'bin/curl'),
        `#!/bin/sh
set -eu
while [ "$1" != --json ]; do
  if [ "$1" = --output ]; then output=$2; fi
  shift
done
[ "$3" = https://www.emqx.com/api/v1/github_releases ]
echo "$2" > "$ROOT/payload"
echo "$RESPONSE" > "$output"
printf 200
`,
      )
      const env = {
        PATH: work + '/bin:' + process.env.PATH,
        ROOT: work,
        GH_REPO: 'emqx/MQTTX',
        TOKEN: 'test',
        RESPONSE: '{"code":200,"data":true,"success":true}',
        GITHUB_EVENT_NAME: 'release',
        GITHUB_REF_NAME: 'v1.14.1',
      }
      const result = spawnSync('bash', [script], { env, encoding: 'utf8' })
      assert.strictEqual(result.status, 0, result.stderr)
      assert.match(result.stdout, /Website registration confirmed for v1\.14\.1 \(HTTP 200\)/)
      assert.deepStrictEqual(fs.readJsonSync(path.join(work, 'payload')), { repo: 'emqx/MQTTX', tag: 'v1.14.1' })
      const skipped = spawnSync('bash', [script], {
        env: { ...env, RESPONSE: '{"code":200,"success":true,"data":{"msg":"private diagnostic"}}' },
        encoding: 'utf8',
      })
      assert.strictEqual(skipped.status, 0, skipped.stderr)
      assert.match(skipped.stderr, /::warning::Website registration unconfirmed for v1\.14\.1 \(HTTP 200\)/)
      assert.doesNotMatch(skipped.stdout + skipped.stderr, /private diagnostic|token: test/)
      assert.notStrictEqual(spawnSync('bash', [script], { env: { ...env, GITHUB_REF_NAME: 'v1.14.1-test' } }).status, 0)
    })

    it('never stages a manual run or a mismatched tag', () => {
      for (const env of [{ GITHUB_EVENT_NAME: 'workflow_dispatch' }, { GITHUB_REF: 'refs/tags/v1.14.1-test' }]) {
        const { status, log } = release('stable', env)
        assert.deepStrictEqual([status, log], [1, []])
      }
    })

    it('reads back every asset, skips an identical retry and rejects changed files', () => {
      const first = release()
      assert.strictEqual(first.status, 0, first.output)
      assert.strictEqual(fs.readFileSync(path.join(work, 'reads'), 'utf8').trim().split('\n').length, 39)
      const retry = release()
      assert.strictEqual(retry.status, 0, retry.output)
      assert(!retry.log.some((line) => line.startsWith('github') || line.startsWith('s3')))
      const name = 'mqttx-cli-macos-arm64'
      fs.writeFileSync(file(name), 'changed')
      const changed = release()
      assert.match(changed.output, /Release digest mismatch/)
      assert.deepStrictEqual([changed.status, changed.log], [1, []])
      assert.strictEqual(fs.readFileSync(path.join(work, 'github', name), 'utf8'), `content of ${name}`)
    })

    it('rejects a corrupt readback and an extra draft asset before writing to S3', () => {
      const corrupt = release('stable', { CORRUPT: 'mqttx-cli.tar.gz' })
      assert.strictEqual(corrupt.status, 1)
      assert(!corrupt.log.some((line) => line.startsWith('s3')))
      fs.writeFileSync(path.join(work, 'github', 'extra.zip'), 'extra')
      assert.match(release().output, /Unexpected asset extra.zip/)
    })

    it('resumes a partial upload without replacing an existing S3 object', () => {
      const name = packages[0]
      fs.writeFileSync(path.join(work, 'cdn', name), 'different')
      const result = release()
      assert.strictEqual(result.status, 1)
      assert.strictEqual(fs.readFileSync(path.join(work, 'cdn', name), 'utf8'), 'different')
      assert(!fs.existsSync(path.join(work, 'github', 'SHA256SUMS')))
      fs.copyFileSync(file(name), path.join(work, 'cdn', name))
      const retry = release()
      assert.strictEqual(retry.status, 0, retry.output)
      assert(!retry.log.includes(`s3 ${name}`))
      assert(!retry.log.includes('github 38'))
    })

    it('rejects a replaced asset even when the digest is unchanged', () => {
      const { status, log, output } = release('stable', { REPLACED: 'mqttx-cli.tar.gz' })
      assert.strictEqual(status, 1)
      assert.match(output, /was replaced or removed/)
      assert(!log.some((line) => line.startsWith('s3')))
    })

    it('rejects a draft published while staging before switching feeds', () => {
      const { status, log } = release('stable', { PUBLISH: packages[0] })
      assert.strictEqual(status, 1)
      assert(!log.some((line) => /latest|SHA256SUMS/.test(line)))
    })

    it('gates publication on matching GitHub assets and CDN checksums', () => {
      const first = release()
      assert.strictEqual(first.status, 0, first.output)
      fs.writeFileSync(path.join(work, 'draft'), 'false')
      const published = release('published')
      assert.strictEqual(published.status, 0, published.output)
      assert.deepStrictEqual(published.log, ['cdn SHA256SUMS'])
      assert.strictEqual(release('published', { STALE: 'SHA256SUMS' }).status, 1)
      fs.removeSync(path.join(work, 'github', 'mqttx-cli.tar.gz'))
      assert.strictEqual(release('published').status, 1)
    })
  })
}
