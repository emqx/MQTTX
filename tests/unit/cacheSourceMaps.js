// mocha-webpack parses the source map of the whole test bundle again for every error stack that is read. That takes
// hundreds of milliseconds, so on a slow machine a test with a few errors runs into its timeout.
const runner = require.resolve('mocha-webpack')
const sourceMapSupport = require(require.resolve('source-map-support', { paths: [runner] }))
const { default: parseArgv } = require('mocha-webpack/lib/cli/parseArgv')
const { install } = sourceMapSupport

// Only watch mode builds the bundle more than once
const { watch } = parseArgv(process.argv.slice(2))

sourceMapSupport.install = (options) => install({ ...options, emptyCacheBetweenOperations: watch })
