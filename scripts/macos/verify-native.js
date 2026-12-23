// Run under the packaged Electron so fs can read the signed app.asar.
// Digests are for the .node files in the @napi-rs/keyring-darwin-* 2.1.2
// tarballs in yarn.lock and sqlite3 v5.1.6's napi-v6-darwin-unknown-* releases.
const assert = require('assert')
const { createHash } = require('crypto')
const fs = require('fs')

const [root, arch] = process.argv.slice(2)
const binaries = {
  arm64: {
    keyring: '1bc4c418c70021050fc052a1f5f60e0da1526ff0b952840f25e691624a4c483e',
    sqlite3: '438e399fa51ddeea12ac706551be30b6478d5fa5e9ca8a060be0dbda39a3e9fd',
  },
  x64: {
    keyring: '637cf3b8f2f502176029464781ffee9ab1c80406a0392a3f29fdd1429f58d500',
    sqlite3: 'e065094141620ad88c823a4638e68d998062c11365e8b175d7861c2e99fc4229',
  },
}
assert.strictEqual(process.arch, arch)
const modules = `${root}/node_modules`
const keyring = `${modules}/@napi-rs/keyring-darwin-${arch}/keyring.darwin-${arch}.node`
const sqlite3 = `${modules}/sqlite3/lib/binding/napi-v6-darwin-unknown-${arch}/node_sqlite3.node`
for (const [name, file] of Object.entries({ keyring, sqlite3 })) {
  const hash = createHash('sha256').update(fs.readFileSync(file)).digest('hex')
  assert.strictEqual(hash, binaries[arch][name], `Unexpected ${name} binary for ${arch}: ${hash}`)
}

assert.strictEqual(typeof require(`${modules}/@napi-rs/keyring`).Entry, 'function')
const { Database } = require(`${modules}/sqlite3`)
assert(
  require.cache[require.resolve(keyring)] && require.cache[require.resolve(sqlite3)],
  'The app did not load the verified native modules',
)
new Database(':memory:').get('SELECT 1 AS ok', (error, row) => {
  assert.ifError(error)
  assert.strictEqual(row.ok, 1)
  console.log('Loaded verified sqlite3 and keyring on ' + arch)
})
