import { MigrationInterface, QueryRunner } from 'typeorm'

const openAI = { model: 'gpt-4o', host: 'https://api.openai.com/v1' } as const
const deepSeek = { model: 'deepseek-flash', host: 'https://api.deepseek.com/v1' } as const
type Defaults = typeof openAI | typeof deepSeek

const settingColumns = `
  "id", "width", "height", "autoCheck", "currentLang", "currentTheme",
  "maxReconnectTimes", "autoResub", "syncOsTheme", "multiTopics", "jsonHighlight",
  "openAIAPIKey", "model", "enableAgent", "logLevel", "openAIAPIHost", "ignoreQoS0Message"
`

// SQLite needs a table rebuild to change column defaults in either direction.
async function changeDefaults(queryRunner: QueryRunner, from: Defaults, to: Defaults): Promise<void> {
  await queryRunner.query(`
    CREATE TABLE "temporary_SettingEntity" (
        "id" varchar PRIMARY KEY NOT NULL,
        "width" integer NOT NULL DEFAULT (1025),
        "height" integer NOT NULL DEFAULT (749),
        "autoCheck" boolean NOT NULL DEFAULT (1),
        "currentLang" varchar CHECK(currentLang IN ('zh', 'en', 'ja', 'tr', 'hu', 'ko')) NOT NULL DEFAULT ('en'),
        "currentTheme" varchar CHECK(currentTheme IN ('light', 'dark', 'night')) NOT NULL DEFAULT ('light'),
        "maxReconnectTimes" integer NOT NULL DEFAULT (10),
        "autoResub" boolean NOT NULL DEFAULT (1),
        "syncOsTheme" boolean NOT NULL DEFAULT (0),
        "multiTopics" boolean NOT NULL DEFAULT (1),
        "jsonHighlight" boolean NOT NULL DEFAULT (1),
        "openAIAPIKey" varchar NOT NULL DEFAULT (''),
        "model" varchar NOT NULL DEFAULT ('${to.model}'),
        "enableAgent" boolean NOT NULL DEFAULT (1),
        "logLevel" varchar CHECK(logLevel IN ('debug', 'info', 'warn', 'error')) NOT NULL DEFAULT ('info'),
        "openAIAPIHost" varchar NOT NULL DEFAULT ('${to.host}'),
        "ignoreQoS0Message" boolean NOT NULL DEFAULT (0)
    )
  `)
  await queryRunner.query(`
    INSERT INTO "temporary_SettingEntity" (${settingColumns})
    SELECT ${settingColumns} FROM "SettingEntity"
  `)
  await queryRunner.query(`DROP TABLE "SettingEntity"`)
  await queryRunner.query(`ALTER TABLE "temporary_SettingEntity" RENAME TO "SettingEntity"`)
  await queryRunner.query(`
    UPDATE "SettingEntity"
    SET "model" = '${to.model}', "openAIAPIHost" = '${to.host}'
    WHERE ("openAIAPIKey" IS NULL OR TRIM("openAIAPIKey") = '')
      AND "openAIAPIHost" = '${from.host}'
      AND "model" = '${from.model}'
  `)
}

export class changeDefaultAIProviderToDeepSeek1797868800000 implements MigrationInterface {
  name = 'changeDefaultAIProviderToDeepSeek1797868800000'

  public up(queryRunner: QueryRunner): Promise<void> {
    return changeDefaults(queryRunner, openAI, deepSeek)
  }

  public down(queryRunner: QueryRunner): Promise<void> {
    return changeDefaults(queryRunner, deepSeek, openAI)
  }
}
