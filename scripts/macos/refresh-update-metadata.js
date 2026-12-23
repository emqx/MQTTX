// Signing and stapling change the DMGs after electron-builder has described them.
// Rebuild every blockmap and the checksums in latest-mac.yml from the final files.
const assert = require('assert')
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')
const { appBuilderPath } = require('app-builder-bin')
const yaml = require('js-yaml')

const directory = path.resolve(process.argv[2])
const { version } = require('../../package.json')
const manifest = path.join(directory, 'latest-mac.yml')
const feed = yaml.load(fs.readFileSync(manifest, 'utf8'))

const packages = ['mac.zip', 'arm64-mac.zip'].map((suffix) => `MQTTX-${version}-${suffix}`)
packages.push(`MQTTX-${version}.dmg`, `MQTTX-${version}-arm64.dmg`)
assert.strictEqual(feed.version, version)
assert.deepStrictEqual(feed.files.map(({ url }) => url).sort(), [...packages].sort())
// Older clients read the top-level fields, which must stay on the Intel ZIP.
assert.strictEqual(feed.path, packages[0])

for (const entry of feed.files) {
  const file = path.join(directory, entry.url)
  const args = ['blockmap', '--input', file, '--output', `${file}.blockmap`]
  const { sha512, size } = JSON.parse(execFileSync(appBuilderPath, args, { encoding: 'utf8' }))
  Object.assign(entry, { sha512, size })
  if (entry.url === feed.path) feed.sha512 = sha512
}
fs.writeFileSync(manifest, yaml.dump(feed, { lineWidth: -1 }))
console.log(fs.readFileSync(manifest, 'utf8'))
