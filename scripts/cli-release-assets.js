const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { execFileSync } = require('node:child_process')
const { readFileSync, writeFileSync, mkdirSync } = require('node:fs')
const { join } = require('node:path')

// Update these five digests from the notarized distribution files before each release.
// The draft supplies the original asset IDs, never the trusted digests.
const approved = require('../.github/macos-cli.json')
const tag = 'v' + require('../cli/package.json').version
const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH)).release
const release = JSON.parse(readFileSync(process.argv[2]))
assert.equal(approved.tag, tag)
assert.equal(process.env.GITHUB_REF_NAME, tag)
assert.equal(event.tag_name, tag)
assert.equal(release.tag_name, tag)
assert.equal(release.id, event.id)
assert.ok(release.published_at && !release.draft)

const mac = ['mqttx-cli.tar.gz']
for (const arch of ['arm64', 'x64']) mac.push('mqttx-cli-macos-' + arch, 'mqttx-cli-macos-' + arch + '.tar.gz')
assert.deepEqual(Object.keys(approved.sha256).sort(), mac.sort())
assert.equal(approved.sha256['mqttx-cli.tar.gz'], approved.sha256['mqttx-cli-macos-x64.tar.gz'])

const original = new Map(event.assets.map((a) => [a.id, a.name]))
const assets = new Map(release.assets.map((a) => [a.name, a]))
for (const name of mac) {
  const asset = assets.get(name)
  assert.ok(asset && asset.state === 'uploaded' && Number.isSafeInteger(asset.id), 'Missing ' + name)
  assert.equal(original.get(asset.id), name, 'Replaced draft asset ' + name)
  assert.match(approved.sha256[name], /^[a-f0-9]{64}$/)
  assert.equal(asset.digest, 'sha256:' + approved.sha256[name], 'Wrong digest for ' + name)
}

// Smoke-test the exact executable users will download, never a rebuilt or re-signed copy.
const target = process.argv[3]
if (target) {
  assert.ok(['macos-arm64', 'macos-x64'].includes(target))
  const name = 'mqttx-cli-' + target
  const data = execFileSync(
    'gh',
    [
      'api',
      '-H',
      'Accept: application/octet-stream',
      'repos/' + process.env.GITHUB_REPOSITORY + '/releases/assets/' + assets.get(name).id,
    ],
    { maxBuffer: 256 * 1024 * 1024 },
  )
  assert.equal(createHash('sha256').update(data).digest('hex'), approved.sha256[name])
  mkdirSync('release', { recursive: true })
  writeFileSync(join('release', name), data, { mode: 0o755, flag: 'wx' })
} else {
  // Other targets must still be fresh uploads, even when publication and upload share a timestamp.
  for (const a of release.assets) {
    if (!a.name.startsWith('mqttx-cli')) continue
    if (!mac.includes(a.name)) {
      assert.match(a.name, /^mqttx-cli-(?:(?:linux|alpine)-(?:arm64|x64)|win-(?:arm64|x64)\.exe)$/)
      assert.ok(!original.has(a.id) && a.created_at >= release.published_at, 'Unexpected draft asset ' + a.name)
      if (a.state !== 'uploaded' || !a.digest) continue
    }
    assert.match(a.digest, /^sha256:[a-f0-9]{64}$/)
    console.log(a.digest.slice(7) + '  ' + a.name)
  }
}
