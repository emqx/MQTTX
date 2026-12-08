import { execFile } from 'child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve, sep } from 'path'
import { promisify } from 'util'

const execFileAsync = promisify(execFile)
const cliBin = resolve(__dirname, '../../../bin/index.js')
const heavyPackages = [
  'core-js',
  'mqtt',
  'protobufjs',
  'avsc',
  'cbor',
  'msgpackr',
  'signale',
  'ora',
  'js-yaml',
  '@inquirer',
  'cli-table3',
  'pbkdf2',
  '@faker-js/faker',
]
jest.setTimeout(20000)

describe('CLI startup', () => {
  let directory: string
  let hook: string
  let loadLog: string

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'mqttx-startup-'))
    hook = join(directory, 'cache.cjs')
    loadLog = join(directory, 'cache.json')
    writeFileSync(join(directory, 'message.txt'), 'hello')
    writeFileSync(
      hook,
      `
      const fs = require('fs')
      process.on('exit', () => fs.writeFileSync('cache.json', JSON.stringify(Object.keys(require.cache))))
    `,
    )
  })

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true })
  })

  it.each([
    { args: ['--help'], output: 'Usage: mqttx [options] [command]' },
    { args: ['-v'], output: 'https://mqttx.app/changelogs/' },
    { args: ['--version'], output: 'https://mqttx.app/changelogs/' },
    { args: ['bench', 'pub', '--help'], output: 'Usage: mqttx bench pub [options]' },
    { args: ['simulate', '--help'], output: 'Usage: mqttx simulate [options]' },
    {
      args: ['pub', '--file-read', 'message.txt', '--format', 'cbor', '-q', '1', '--help'],
      output: 'Usage: mqttx pub',
    },
    { args: ['sub', '--file-write', 'messages', '--output-mode', 'clean', '--help'], output: 'Usage: mqttx sub' },
    { args: ['sub', '--file-save', 'messages', '--help'], output: 'Usage: mqttx sub' },
  ])('keeps command dependencies out of the cache for $args', async ({ args, output }) => {
    const { stdout } = await execFileAsync(process.execPath, ['--require', hook, cliBin, ...args], {
      cwd: directory,
      env: { ...process.env, HOME: directory, USERPROFILE: directory },
      timeout: 15000,
    })
    expect(stdout).toContain(output)
    const cached: string[] = JSON.parse(readFileSync(loadLog, 'utf8'))
    const paths = cached.map((file) => file.split(sep).join('/'))
    expect(heavyPackages.filter((name) => paths.some((file) => file.includes(`/node_modules/${name}/`)))).toEqual([])
  })
})
