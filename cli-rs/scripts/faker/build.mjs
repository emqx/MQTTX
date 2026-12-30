// Only needed to update the vendored English locale. Normal Cargo builds are offline.
import { build } from 'esbuild'
import { readFileSync, writeFileSync } from 'node:fs'
import { deflateRawSync } from 'node:zlib'

const license = readFileSync('node_modules/@faker-js/faker/LICENSE', 'utf8')
const result = await build({
  stdin: {
    contents: `import { Faker, en, base } from '@faker-js/faker'
    globalThis.createFaker = randomizer => new Faker({ locale: [en, base], randomizer })`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  target: 'es2022',
  platform: 'browser',
  minify: true,
  write: false,
  banner: { js: '/*\n' + license + '\n*/' },
})
writeFileSync('../../vendor/faker/LICENSE', license)
writeFileSync('../../vendor/faker/en.js.deflate', deflateRawSync(result.outputFiles[0].contents, { level: 9 }))
