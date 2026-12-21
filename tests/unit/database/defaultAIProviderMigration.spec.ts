import 'reflect-metadata'
import { expect } from 'chai'
import { Connection, createConnection, MigrationInterface } from 'typeorm'
import SettingEntity from '@/database/models/SettingEntity'
import SettingService from '@/database/services/SettingService'
import { DEFAULT_AI_API_HOST, DEFAULT_AI_MODEL } from '@/utils/data'

const OPENAI_HOST = 'https://api.openai.com/v1'
const OPENAI_MODEL = 'gpt-4o'

const getColumnDefaults = async (database: Connection) => {
  const columns = await database.query(`PRAGMA table_info('SettingEntity')`)
  const byName = Object.fromEntries(columns.map((column: any) => [column.name, column.dflt_value]))
  return {
    model: byName.model,
    openAIAPIHost: byName.openAIAPIHost,
  }
}

describe('Default AI provider migration (SQLite)', () => {
  let database: Connection

  beforeEach(async () => {
    const context = require.context('@/database/migration', false, /\.ts$/)
    const migrations = context
      .keys()
      .filter((key) => {
        const match = /^\.\/(\d+)-/.exec(key)
        return !match || Number(match[1]) <= 1797868800000
      })
      .flatMap((key) => Object.values(context(key)) as Array<new () => MigrationInterface>)
    database = await createConnection({
      name: 'default-ai-provider-migration',
      type: 'sqlite',
      database: ':memory:',
      entities: [SettingEntity],
      migrations,
    })
    await database.runMigrations()
  })

  afterEach(async () => {
    if (database?.isConnected) await database.close()
  })

  it('uses DeepSeek defaults for fresh installations', async () => {
    const settingService = new SettingService(database.getRepository(SettingEntity))
    await settingService.set()
    const setting = await settingService.get()

    expect(setting?.model).to.equal(DEFAULT_AI_MODEL)
    expect(setting?.openAIAPIHost).to.equal(DEFAULT_AI_API_HOST)
    expect(await getColumnDefaults(database)).to.deep.equal({
      model: `'${DEFAULT_AI_MODEL}'`,
      openAIAPIHost: `'${DEFAULT_AI_API_HOST}'`,
    })
  })

  it('upgrades only untouched legacy defaults and reverts cleanly', async () => {
    await database.undoLastMigration()
    expect(await getColumnDefaults(database)).to.deep.equal({
      model: `'${OPENAI_MODEL}'`,
      openAIAPIHost: `'${OPENAI_HOST}'`,
    })

    await database.query(`DELETE FROM "SettingEntity"`)
    await database.query(`
      INSERT INTO "SettingEntity" ("id", "openAIAPIKey", "openAIAPIHost", "model")
      VALUES
        ('legacy', '', '${OPENAI_HOST}', '${OPENAI_MODEL}'),
        ('configured', 'encrypted-key', '${OPENAI_HOST}', '${OPENAI_MODEL}'),
        ('custom', '', 'http://localhost:11434/v1', 'gpt-5.4')
    `)

    const applied = await database.runMigrations()
    expect(applied.map((migration) => migration.name)).to.deep.equal(['changeDefaultAIProviderToDeepSeek1797868800000'])
    expect(await getColumnDefaults(database)).to.deep.equal({
      model: `'${DEFAULT_AI_MODEL}'`,
      openAIAPIHost: `'${DEFAULT_AI_API_HOST}'`,
    })

    const upgraded = await database.query(
      `SELECT "id", "openAIAPIKey", "openAIAPIHost", "model" FROM "SettingEntity" ORDER BY "id"`,
    )
    expect(upgraded).to.deep.equal([
      { id: 'configured', openAIAPIKey: 'encrypted-key', openAIAPIHost: OPENAI_HOST, model: OPENAI_MODEL },
      { id: 'custom', openAIAPIKey: '', openAIAPIHost: 'http://localhost:11434/v1', model: 'gpt-5.4' },
      { id: 'legacy', openAIAPIKey: '', openAIAPIHost: DEFAULT_AI_API_HOST, model: DEFAULT_AI_MODEL },
    ])

    await database.undoLastMigration()
    expect(await getColumnDefaults(database)).to.deep.equal({
      model: `'${OPENAI_MODEL}'`,
      openAIAPIHost: `'${OPENAI_HOST}'`,
    })

    const reverted = await database.query(
      `SELECT "id", "openAIAPIKey", "openAIAPIHost", "model" FROM "SettingEntity" ORDER BY "id"`,
    )
    expect(reverted).to.deep.equal([
      { id: 'configured', openAIAPIKey: 'encrypted-key', openAIAPIHost: OPENAI_HOST, model: OPENAI_MODEL },
      { id: 'custom', openAIAPIKey: '', openAIAPIHost: 'http://localhost:11434/v1', model: 'gpt-5.4' },
      { id: 'legacy', openAIAPIKey: '', openAIAPIHost: OPENAI_HOST, model: OPENAI_MODEL },
    ])
  })
})
