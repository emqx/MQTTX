// Signing and stapling change the DMGs after electron-builder has described them.
const assert = require('assert')
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')
const { appBuilderPath } = require('app-builder-bin')
const yaml = require('js-yaml')

const directory = path.resolve(process.argv[2])
const { version } = require('../../package.json')
const manifest = path.join(directory, version.endsWith('-test') ? 'test-mac.yml' : 'latest-mac.yml')
const feed = yaml.load(fs.readFileSync(manifest, 'utf8'))

const packages = ['mac.zip', 'arm64-mac.zip'].map((suffix) => `MQTTX-${version}-${suffix}`)
packages.push(`MQTTX-${version}.dmg`, `MQTTX-${version}-arm64.dmg`)
assert.strictEqual(feed.version, version)
assert.deepStrictEqual(feed.files.map(({ url }) => url).sort(), [...packages].sort())

feed.files = packages.map((url) => {
  const file = path.join(directory, url)
  const args = ['blockmap', '--input', file, '--output', `${file}.blockmap`]
  const { sha512, size } = JSON.parse(execFileSync(appBuilderPath, args, { encoding: 'utf8' }))
  return { url, sha512, size }
})
// Older clients only read these two fields.
feed.path = feed.files[0].url
feed.sha512 = feed.files[0].sha512
fs.writeFileSync(manifest, yaml.dump(feed, { lineWidth: -1 }))
console.log(fs.readFileSync(manifest, 'utf8'))
