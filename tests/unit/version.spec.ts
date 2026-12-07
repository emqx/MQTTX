import { expect } from 'chai'
import version from '@/version'
import packageJson from '../../package.json'

describe('version', () => {
  it('matches package.json', () => {
    expect(version).to.equal(packageJson.version)
  })
})
