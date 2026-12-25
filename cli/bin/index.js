#!/usr/bin/env node
const { Commander } = require('..')

try {
  const commander = new Commander()
  commander.init()
  commander.program.parse(process.argv)
} catch (e) {
  process.exitCode = 1
  console.error(e instanceof Error ? e.message : e)
}
