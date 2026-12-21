// Dump Commander metadata for the Rust edition. Use an empty HOME for reproducible defaults.
const path = require('path')
const entry = process.argv[2] || path.join(__dirname, '../../cli/dist/src/index.js')
const { Commander } = require(path.resolve(entry))
const cli = new Commander()
cli.init()
const spec = {}
const help = {}
function walk(cmd, name) {
  const helper = cmd.createHelp()
  spec[name] = cmd.options.map((o) => ({
    long: o.long || null,
    short: o.short || null,
    flags: o.flags,
    description: o.description,
    default: ['--client-id', '--password'].includes(o.long) ? null : o.defaultValue ?? null,
    ...(o.defaultValue === null ? { nullDefault: true } : {}),
    ...(o.parseArg?.name ? { parser: o.parseArg.name } : {}),
  }))
  const helpFlag = helper.visibleOptions(cmd).find((o) => o.long === '--help')
  let after = ''
  cmd.emit('afterHelp', {
    command: cmd,
    write: (s) => {
      after += s
    },
  })
  help[name] = {
    usage: helper.commandUsage(cmd),
    description: helper.commandDescription(cmd),
    helpFlag: helpFlag.flags,
    helpDescription: helpFlag.description,
    commands: helper.visibleCommands(cmd).map((child) => ({
      name: child.name(),
      term: helper.subcommandTerm(child),
      description: helper.subcommandDescription(child),
    })),
    ...(after ? { after } : {}),
  }
  for (const child of cmd.commands) walk(child, [name, child.name()].filter(Boolean).join(' '))
}
walk(cli.program, '')
process.stdout.write(JSON.stringify({ ...spec, $help: help }, null, 2) + '\n')
