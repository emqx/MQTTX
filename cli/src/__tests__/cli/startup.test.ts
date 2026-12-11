import { readFileSync, writeFileSync } from 'fs'
import { join, sep } from 'path'
import { createCli } from '../helpers/cli'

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
  const cli = createCli()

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
    const hook = join(cli.directory, 'cache.cjs')
    const loadLog = join(cli.directory, 'cache.json')
    writeFileSync(join(cli.directory, 'message.txt'), 'hello')
    writeFileSync(
      hook,
      `
      const fs = require('fs')
      process.on('exit', () => fs.writeFileSync(${JSON.stringify(loadLog)}, JSON.stringify(Object.keys(require.cache))))
    `,
    )
    const cliArgs = args.map((arg, index) => (args[index - 1]?.startsWith('--file-') ? join(cli.directory, arg) : arg))
    const command = cli.launch(cliArgs, { env: { NODE_OPTIONS: `--require ${JSON.stringify(hook)}` } })
    const { code, stdout } = await command.closed
    expect(code).toBe(0)
    expect(stdout).toContain(output)
    const cached: string[] = JSON.parse(readFileSync(loadLog, 'utf8'))
    const paths = cached.map((file) => file.split(sep).join('/'))
    expect(heavyPackages.filter((name) => paths.some((file) => file.includes(`/node_modules/${name}/`)))).toEqual([])
  })
})
