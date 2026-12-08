// Dumps the Node edition's Commander tree as JSON: the source of truth for native flag names.
// usage: HOME=$(mktemp -d) node scripts/dump-node-spec.js > node-spec.json   (after: cd cli && yarn build)
// An empty HOME keeps ~/.mqttx-cli/config out of the defaults.
const path = require('path')
const entry = process.argv[2] || path.join(__dirname, '../../cli/dist/src/index.js')
const Commander = require(path.resolve(entry)).default
const c = new Commander()
c.init()
const walk = (cmd, name) => {
  const out = {}
  out[name] = cmd.options.map((o) => ({
    long: o.long || null,
    short: o.short || null,
    flags: o.flags,
    description: o.description,
    // Client ids default to a random mqttx_xxxxxxxx; drop it so the dump is reproducible.
    default: typeof o.defaultValue === 'function' || o.long === '--client-id' ? null : o.defaultValue ?? null,
  }))
  for (const child of cmd.commands) Object.assign(out, walk(child, [name, child.name()].filter(Boolean).join(' ')))
  return out
}
process.stdout.write(JSON.stringify(walk(c.program, ''), null, 2) + '\n')
