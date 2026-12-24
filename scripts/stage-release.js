// Each caller supplies the complete set of files for its release channel.
const assert = require('assert')
const { execFileSync, spawnSync } = require('child_process')
const { createHash } = require('crypto')
const fs = require('fs')
const os = require('os')
const path = require('path')

const [mode, version, ...files] = process.argv.slice(2)
const preview = mode === 'preview'
const tag = preview ? `cli-rs-v${version}` : `v${version}`
const test = mode === 'test'
const prerelease = test || preview
const published = mode === 'published'
const sums = 'SHA256SUMS'
const { GITHUB_EVENT_NAME, GITHUB_REF, GITHUB_SHA, GH_REPO } = process.env
const repo = `repos/${GH_REPO}`
const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8' }).trim()
const readRelease = () =>
  JSON.parse(gh('release', 'view', tag, '--json', 'databaseId,tagName,isDraft,isPrerelease,assets'))

assert(['stable', 'test', 'published', 'preview'].includes(mode))
if (preview) assert.match(version, /^\d+\.\d+\.\d+-preview-rs\.\d+$/)
else assert.match(version, test ? /^\d+\.\d+\.\d+-test$/ : /^\d+\.\d+\.\d+$/)
assert.strictEqual(GITHUB_EVENT_NAME, published ? 'release' : 'push')
assert.strictEqual(GITHUB_REF, `refs/tags/${tag}`)
assert.strictEqual(GH_REPO, 'emqx/MQTTX')
assert.strictEqual(gh('api', `${repo}/commits/refs/tags/${tag}`, '--jq', '.sha'), GITHUB_SHA, 'The tag moved')
if (published) {
  assert.strictEqual(gh('release', 'view', '--json', 'tagName', '--jq', '.tagName'), tag, 'Not the latest release')
} else {
  const lookup = spawnSync('gh', ['release', 'view', tag], { encoding: 'utf8' })
  // Preview drafts require manual inspection on retry. Never resume them with a rebuilt binary.
  if (preview) assert.notStrictEqual(lookup.status, 0, `A release already exists for ${tag}`)
  if (lookup.status !== 0) {
    assert.strictEqual(lookup.stderr?.trim(), 'release not found', 'Could not look up the release')
    const options = prerelease ? ['--prerelease', '--latest=false'] : []
    const title = preview ? `MQTTX CLI Rust preview ${version}` : tag
    const notes = preview ? ['--notes-file', '../notes.md'] : ['--notes', '']
    gh('release', 'create', tag, '--draft', '--verify-tag', '--title', title, ...notes, ...options)
  }
}

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'mqttx-staging-'))
const download = path.join(scratch, 'download')
const verified = new Map()
let releaseId

function snapshot() {
  const release = readRelease()
  assert.strictEqual(release.tagName, tag)
  assert.strictEqual(release.isDraft, !published, `Unexpected draft state for ${tag}`)
  assert.strictEqual(release.isPrerelease, prerelease, `Unexpected prerelease state for ${tag}`)
  releaseId ??= release.databaseId
  assert(releaseId && release.databaseId === releaseId, 'Release was replaced')
  const assets = new Map(release.assets.map((asset) => [asset.name, asset]))
  assert.strictEqual(assets.size, release.assets.length, 'Duplicate release asset')
  for (const name of assets.keys()) assert(files.includes(name) || name === sums, `Unexpected asset ${name}`)
  for (const [name, id] of verified) assert.strictEqual(assets.get(name)?.id, id, `${name} was replaced or removed`)
  return assets
}

function verify(assets, digests) {
  for (const [name, asset] of assets) {
    assert.strictEqual(asset.digest, `sha256:${digests.get(name)}`, `Release digest mismatch for ${name}`)
    if (verified.has(name)) continue
    assert(asset.id && asset.state === 'uploaded', `Incomplete upload of ${name}`)
    const id = asset.apiUrl.split('/').pop()
    assert.match(id, /^\d+$/)
    if (!published) {
      const fd = fs.openSync(download, 'w')
      try {
        execFileSync('gh', ['api', `${repo}/releases/assets/${id}`, '-H', 'Accept: application/octet-stream'], {
          stdio: ['ignore', fd, 'inherit'],
        })
      } finally {
        fs.closeSync(fd)
      }
      execFileSync('cmp', [name, download])
    }
    verified.set(name, asset.id)
  }
}

function checkCDN(name) {
  execFileSync('curl', [
    '-fsSL',
    '--retry',
    '8',
    '--retry-all-errors',
    '-o',
    download,
    `https://packages.emqx.io/MQTTX/${tag}/${name}`,
  ])
  assert.strictEqual(spawnSync('cmp', ['-s', name, download]).status, 0, `The CDN has a different ${name}`)
}

function copyToCDN(names) {
  snapshot()
  execFileSync('bash', [path.join(__dirname, 'release-upload.sh'), `MQTTX/${tag}`, ...names], { stdio: 'inherit' })
  for (const name of names) checkCDN(name)
}

function stage() {
  const assets = snapshot()
  if (published) {
    gh('release', 'download', tag, '--pattern', sums, '--output', sums)
    checkCDN(sums)
  }
  const contents = fs.readFileSync(sums, 'utf8')
  const entries = contents.trimEnd().split('\n')
  assert.strictEqual(entries.length, files.length, 'Incorrect checksum count')
  const digests = new Map(
    entries.map((line) => {
      const match = line.match(/^([a-f0-9]{64})  (\S+)$/)
      assert(match, 'Malformed checksum entry')
      return [match[2], match[1]]
    }),
  )
  // Keep the preview's platform order, including x64 before arm64.
  assert.deepStrictEqual(
    [...digests.keys()],
    preview ? files : [...files].sort(),
    'Incomplete or unordered checksum manifest',
  )
  digests.set(sums, createHash('sha256').update(contents).digest('hex'))
  verify(assets, digests)
  const missing = files.filter((name) => !assets.has(name))
  if (published || assets.has(sums)) {
    assert.strictEqual(missing.length, 0, 'Incomplete release with published checksums')
    assert(assets.has(sums), 'Missing checksums')
    if (!prerelease && !published) {
      for (const name of digests.keys()) checkCDN(name)
    }
    snapshot()
    return
  }
  if (missing.length) {
    snapshot()
    gh('release', 'upload', tag, ...missing)
    verify(snapshot(), digests)
  }
  for (const name of files) assert(verified.has(name), `Missing release asset ${name}`)
  if (!prerelease) {
    copyToCDN(files.filter((name) => !name.endsWith('.yml')))
    copyToCDN(files.filter((name) => name.endsWith('.yml')))
    copyToCDN([sums])
  }
  snapshot()
  gh('release', 'upload', tag, sums)
  verify(snapshot(), digests)
  assert(verified.has(sums), 'Missing checksums')
  snapshot()
}

try {
  stage()
} finally {
  fs.rmSync(scratch, { recursive: true, force: true })
}
