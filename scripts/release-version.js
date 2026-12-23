// A test tag builds its own version in each runner's checkout. Never commit a
// version bump for a test, or use an arbitrary ref as a signing rehearsal.
const assert = require('assert')
const fs = require('fs')
const path = require('path')

function releaseVersion(event, ref, desktop, cli) {
  assert.strictEqual(cli, desktop, 'CLI and Desktop versions differ')
  assert.match(desktop, /^\d+\.\d+\.\d+$/, 'Expected a stable version on main')
  // Exercise the whole test packaging path in PRs, without credentials or a real tag.
  if (event === 'pull_request') return desktop.replace(/\d+$/, (patch) => `${Number(patch) + 1}-test`)
  if (event === 'workflow_dispatch') {
    assert.strictEqual(ref, 'refs/heads/main', 'Rehearse only on main')
    return desktop
  }
  assert.strictEqual(event, 'push')
  if (ref === `refs/tags/v${desktop}`) return desktop
  assert.match(ref, /^refs\/tags\/v\d+\.\d+\.\d+-test$/, 'Expected the package tag or a vX.Y.Z-test tag')
  return ref.slice('refs/tags/v'.length)
}

if (require.main === module) {
  const { GITHUB_EVENT_NAME: event, GITHUB_REF: ref, GITHUB_OUTPUT } = process.env
  const files = ['package.json', 'cli/package.json'].map((file) => path.resolve(__dirname, '..', file))
  const version = releaseVersion(event, ref, ...files.map((file) => require(file).version))
  if (process.argv[2] === 'check') {
    let mode = 'check'
    if (event === 'push') {
      mode = version.endsWith('-test') ? 'test' : 'stable'
    }
    fs.appendFileSync(GITHUB_OUTPUT, `mode=${mode}\n`)
  } else if (version.endsWith('-test')) {
    for (const file of files) {
      fs.writeFileSync(file, JSON.stringify({ ...require(file), version }, null, 2) + '\n')
    }
  }
}

module.exports = releaseVersion
