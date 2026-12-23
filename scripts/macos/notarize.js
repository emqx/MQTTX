// An electron-builder `afterSign` hook, and a command for other files:
//   node scripts/macos/notarize.js <app, dmg or executable>...
// Both use the keychain created by setup-keychain.sh.
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync, spawnSync } = require('child_process')

function notarytool(...args) {
  const credentials = ['--keychain-profile', 'mqttx', '--keychain', process.env.MACOS_KEYCHAIN]
  return spawnSync('xcrun', ['notarytool', ...args, ...credentials], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  })
}

function notarize(file) {
  const name = path.basename(file)
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mqttx-notarize-'))
  try {
    let upload = file
    // Apple only accepts archives and disk images. The ZIP is never distributed.
    if (!file.endsWith('.dmg')) {
      upload = path.join(directory, `${name}.zip`)
      execFileSync('ditto', ['-c', '-k', '--keepParent', file, upload], { stdio: 'inherit' })
    }
    console.log(`Notarizing ${name}`)
    const { status, stdout } = notarytool('submit', upload, '--wait', '--timeout', '45m', '--output-format', 'json')
    console.log(stdout)
    let result = {}
    try {
      result = JSON.parse(stdout)
    } catch (error) {
      // Without JSON there is no verdict, so the check below fails.
    }
    if (status !== 0 || result.status !== 'Accepted') {
      if (result.id) console.log(notarytool('log', result.id).stdout)
      throw new Error(`Apple did not accept ${name}: ${result.status || `notarytool exited with ${status}`}`)
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
  // Only apps and disk images can carry a stapled ticket. Executables are checked online.
  if (/\.(app|dmg)$/.test(file)) {
    execFileSync('xcrun', ['stapler', 'staple', file], { stdio: 'inherit' })
    execFileSync('xcrun', ['stapler', 'validate', file], { stdio: 'inherit' })
  }
}

module.exports = async ({ appOutDir, electronPlatformName, packager }) => {
  if (electronPlatformName !== 'darwin' || !process.env.MACOS_KEYCHAIN) return
  notarize(path.join(appOutDir, `${packager.appInfo.productFilename}.app`))
}

if (require.main === module) {
  process.argv.slice(2).forEach((file) => notarize(file))
}
