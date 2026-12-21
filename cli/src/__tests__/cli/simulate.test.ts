import { execFileSync } from 'child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'

describe('simulate scenario loading', () => {
  it('loads only the English faker entry for a built-in scenario', () => {
    const output = execFileSync(
      process.execPath,
      [
        '-e',
        `require('./dist/src/utils/simulate').loadSimulator('weather')
         console.log(JSON.stringify({
           english: !!require.cache[require.resolve('@faker-js/faker/locale/en')],
           main: !!require.cache[require.resolve('@faker-js/faker')],
         }))`,
      ],
      { encoding: 'utf8' },
    )
    expect(JSON.parse(output)).toEqual({ english: true, main: false })
  })

  it('provides polyfills at file load and shares the faker seeded by a user scenario', () => {
    const directory = mkdtempSync(join(tmpdir(), 'mqttx-user-scenario-'))
    const file = join(directory, 'scenario.js')
    try {
      writeFileSync(
        file,
        `const sorted = [2, 1].toSorted()
         const { faker } = require('@faker-js/faker')
         faker.seed(42)
         const expected = faker.string.uuid()
         faker.seed(42)
         exports.generator = injected => ({
           message: JSON.stringify({ sorted, shared: injected === faker, seeded: injected.string.uuid() === expected }),
         })`,
      )
      const output = execFileSync(
        process.execPath,
        [
          '-e',
          `const scenario = require('./dist/src/utils/simulate').loadSimulator(undefined, process.argv[1])
           console.log(scenario.generator({}).message)`,
          file,
        ],
        { encoding: 'utf8', env: { ...process.env, NODE_PATH: resolve('node_modules') } },
      )
      expect(JSON.parse(output)).toEqual({ sorted: [1, 2], shared: true, seeded: true })
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })
})
