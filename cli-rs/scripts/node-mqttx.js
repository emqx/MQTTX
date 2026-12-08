// Runs the Node edition from cli/dist (build it first: cd cli && yarn build).
const { Commander } = require('../../cli/dist/src/index.js')
const commander = new Commander()
commander.init()
commander.program.parse(process.argv)
