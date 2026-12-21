import { MigrationInterface, QueryRunner } from 'typeorm'

export class changeDefaultAIProviderToDeepSeek1797868800000 implements MigrationInterface {
  name = 'changeDefaultAIProviderToDeepSeek1797868800000'

  public async up(queryRunner: QueryRunner): Promise<void> {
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
                "model" varchar NOT NULL DEFAULT ('deepseek-flash'),
                "enableAgent" boolean NOT NULL DEFAULT (1),
                "logLevel" varchar CHECK(logLevel IN ('debug', 'info', 'warn', 'error')) NOT NULL DEFAULT ('info'),
                "openAIAPIHost" varchar NOT NULL DEFAULT ('https://api.deepseek.com/v1'),
                "ignoreQoS0Message" boolean NOT NULL DEFAULT (0)
            )
        `)
    await queryRunner.query(`
            INSERT INTO "temporary_SettingEntity"(
                    "id",
                    "width",
                    "height",
                    "autoCheck",
                    "currentLang",
                    "currentTheme",
                    "maxReconnectTimes",
                    "autoResub",
                    "syncOsTheme",
                    "multiTopics",
                    "jsonHighlight",
                    "openAIAPIKey",
                    "model",
                    "enableAgent",
                    "logLevel",
                    "openAIAPIHost",
                    "ignoreQoS0Message"
                )
            SELECT "id",
                "width",
                "height",
                "autoCheck",
                "currentLang",
                "currentTheme",
                "maxReconnectTimes",
                "autoResub",
                "syncOsTheme",
                "multiTopics",
                "jsonHighlight",
                "openAIAPIKey",
                "model",
                "enableAgent",
                "logLevel",
                "openAIAPIHost",
                "ignoreQoS0Message"
            FROM "SettingEntity"
        `)
    await queryRunner.query(`
            DROP TABLE "SettingEntity"
        `)
    await queryRunner.query(`
            ALTER TABLE "temporary_SettingEntity"
                RENAME TO "SettingEntity"
        `)
    await queryRunner.query(`
            UPDATE "SettingEntity"
            SET "model" = 'deepseek-flash', "openAIAPIHost" = 'https://api.deepseek.com/v1'
            WHERE ("openAIAPIKey" IS NULL OR TRIM("openAIAPIKey") = '')
              AND "openAIAPIHost" = 'https://api.openai.com/v1'
              AND "model" = 'gpt-4o'
        `)
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
            ALTER TABLE "SettingEntity"
                RENAME TO "temporary_SettingEntity"
        `)
    await queryRunner.query(`
            CREATE TABLE "SettingEntity" (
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
                "model" varchar NOT NULL DEFAULT ('gpt-4o'),
                "enableAgent" boolean NOT NULL DEFAULT (1),
                "logLevel" varchar CHECK(logLevel IN ('debug', 'info', 'warn', 'error')) NOT NULL DEFAULT ('info'),
                "openAIAPIHost" varchar NOT NULL DEFAULT ('https://api.openai.com/v1'),
                "ignoreQoS0Message" boolean NOT NULL DEFAULT (0)
            )
        `)
    await queryRunner.query(`
            INSERT INTO "SettingEntity"(
                    "id",
                    "width",
                    "height",
                    "autoCheck",
                    "currentLang",
                    "currentTheme",
                    "maxReconnectTimes",
                    "autoResub",
                    "syncOsTheme",
                    "multiTopics",
                    "jsonHighlight",
                    "openAIAPIKey",
                    "model",
                    "enableAgent",
                    "logLevel",
                    "openAIAPIHost",
                    "ignoreQoS0Message"
                )
            SELECT "id",
                "width",
                "height",
                "autoCheck",
                "currentLang",
                "currentTheme",
                "maxReconnectTimes",
                "autoResub",
                "syncOsTheme",
                "multiTopics",
                "jsonHighlight",
                "openAIAPIKey",
                "model",
                "enableAgent",
                "logLevel",
                "openAIAPIHost",
                "ignoreQoS0Message"
            FROM "temporary_SettingEntity"
        `)
    await queryRunner.query(`
            DROP TABLE "temporary_SettingEntity"
        `)
    await queryRunner.query(`
            UPDATE "SettingEntity"
            SET "model" = 'gpt-4o', "openAIAPIHost" = 'https://api.openai.com/v1'
            WHERE ("openAIAPIKey" IS NULL OR TRIM("openAIAPIKey") = '')
              AND "openAIAPIHost" = 'https://api.deepseek.com/v1'
              AND "model" = 'deepseek-flash'
        `)
  }
}
