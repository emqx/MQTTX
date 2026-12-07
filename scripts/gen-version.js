const fs = require('fs')
const version = require('../package.json').version
const versionPath = require('path').resolve(__dirname, '../', 'src', 'version.ts')
const content = `export default '${version}'\n`

if (fs.readFileSync(versionPath, 'utf8') !== content) {
  fs.writeFileSync(versionPath, content)
}
