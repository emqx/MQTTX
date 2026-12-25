import { execFileSync } from 'child_process'
import { expect } from 'chai'

/** Loads cacheSourceMaps.js with these arguments, like mocha-webpack does, and returns the option it sets */
const forgetsSourceMaps = (...args: string[]) => {
  const script = `
    const sourceMapSupport = require('source-map-support')
    sourceMapSupport.install = (options) => console.log(options.emptyCacheBetweenOperations)
    require('./tests/unit/cacheSourceMaps.js')
    sourceMapSupport.install({ emptyCacheBetweenOperations: true })
  `
  return execFileSync(process.execPath, ['-e', script, 'mocha-webpack', ...args], { encoding: 'utf8' }).trim()
}

describe('source map cache of the unit tests', () => {
  it('keeps the source map in a single run', () => {
    expect(forgetsSourceMaps('a.spec.ts')).to.equal('false')
  })

  for (const flag of ['--watch', '--watch=true', '-bw']) {
    it(`forgets the source map with ${flag}, because the bundle is built again`, () => {
      expect(forgetsSourceMaps('a.spec.ts', flag)).to.equal('true')
    })
  }
})
