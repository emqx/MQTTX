import type { MigrationInterface } from 'typeorm'

// Keep undoLastMigration() pointed at the migration under test as newer ones are added.
export function migrationsThrough(timestamp: number) {
  const context = require.context('@/database/migration', false, /\.ts$/)
  return context
    .keys()
    .filter((key) => {
      const match = /^\.\/(\d+)-/.exec(key)
      return !match || Number(match[1]) <= timestamp
    })
    .flatMap((key) => Object.values(context(key)) as Array<new () => MigrationInterface>)
}
