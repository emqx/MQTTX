import { MigrationInterface, QueryRunner } from 'typeorm'

export class messageIndexes1796515200000 implements MigrationInterface {
  name = 'messageIndexes1796515200000'

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_MessageEntity_connection_createAt" ON "MessageEntity" ("connection_id", "createAt", "out")`,
    )
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_MessageEntity_connection_topic" ON "MessageEntity" ("connection_id", "topic")`,
    )
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_MessageEntity_connection_topic"`)
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_MessageEntity_connection_createAt"`)
  }
}
