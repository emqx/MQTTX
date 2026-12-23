// An electron-builder `afterSign` hook, and a command for other files:
//   node scripts/macos/notarize.js <app, dmg or executable>...
// Both use the keychain created by setup-keychain.sh.
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFile } = require('child_process')
const { promisify } = require('util')

const run = promisify(execFile)

async function notarize(file) {
  const name = path.basename(file)
  const credentials = ['--keychain-profile', 'mqttx', '--keychain', process.env.MACOS_KEYCHAIN]
  // A failed call still carries the output, which explains the failure.
  const notarytool = (...args) => run('xcrun', ['notarytool', ...args, ...credentials]).catch((error) => error)
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mqttx-notarize-'))
  try {
    let upload = file
    // Apple only accepts archives and disk images. The ZIP is never distributed.
    if (!file.endsWith('.dmg')) {
      upload = path.join(directory, `${name}.zip`)
      await run('ditto', ['-c', '-k', '--keepParent', file, upload])
    }
    console.log(`Notarizing ${name}`)
    const args = ['submit', upload, '--wait', '--timeout', '45m', '--output-format', 'json']
    const result = await notarytool(...args)
    console.log(name, result.stdout, result.stderr)
    const { id, status } = JSON.parse(result.stdout || '{}')
    if (result instanceof Error || status !== 'Accepted') {
      if (id) console.log((await notarytool('log', id)).stdout)
      throw new Error(`Could not notarize ${name}: ${result.message || status}`)
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
  // Only apps and disk images can carry a stapled ticket. Executables are checked online.
  if (/\.(app|dmg)$/.test(file)) await run('xcrun', ['stapler', 'staple', file])
}

module.exports = async ({ appOutDir, electronPlatformName, packager }) => {
  if (electronPlatformName !== 'darwin') return
  const app = path.join(appOutDir, `${packager.appInfo.productFilename}.app`)
  // Pull requests have no certificate, and unsigned arm64 apps cannot start.
  if (process.env.SIGN_IDENTITY === '-') await run('codesign', ['--force', '--deep', '--sign', '-', app])
  if (process.env.MACOS_KEYCHAIN) await notarize(app)
}

if (require.main === module) Promise.all(process.argv.slice(2).map((file) => notarize(file)))
