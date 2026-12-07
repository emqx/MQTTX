import { expect } from 'chai'
import fs from 'fs-extra'
import os from 'os'
import path from 'path'
import { checkMigrationNeeded } from '@/main/appDataPath'

const electron = require('electron')
const appDataPath = require('appdata-path')

describe('checkMigrationNeeded', () => {
  let directory: string
  let legacyPath: string
  let newPath: string
  const originalGetPath = electron.app.getPath
  const originalHasSwitch = electron.app.commandLine.hasSwitch
  const originalGetAppDataPath = appDataPath.getAppDataPath

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mqttx-app-data-'))
    legacyPath = path.join(directory, 'legacy', 'MQTTX')
    newPath = path.join(directory, 'new', 'MQTTX')
    fs.outputFileSync(path.join(legacyPath, 'MQTTX.db'), 'legacy database')
    fs.ensureDirSync(newPath)
    electron.app.getPath = () => newPath
    appDataPath.getAppDataPath = () => legacyPath
  })

  afterEach(() => {
    electron.app.getPath = originalGetPath
    electron.app.commandLine.hasSwitch = originalHasSwitch
    appDataPath.getAppDataPath = originalGetAppDataPath
    fs.removeSync(directory)
  })

  it('skips legacy migration when user-data-dir is explicitly set', () => {
    electron.app.commandLine.hasSwitch = (name: string) => name === 'user-data-dir'

    expect(checkMigrationNeeded()).to.deep.equal({ needed: false })
  })

  it('still migrates a legacy database when user-data-dir is absent', () => {
    expect(checkMigrationNeeded()).to.deep.equal({
      needed: true,
      legacyPath,
      newPath,
      legacyDbPath: path.join(legacyPath, 'MQTTX.db'),
      newDbPath: path.join(newPath, 'MQTTX.db'),
    })
  })
})
