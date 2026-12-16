import { MigrationInterface, QueryRunner } from 'typeorm'

export class socksProxy1797403646000 implements MigrationInterface {
  name = 'socksProxy1797403646000'

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE "ConnectionEntity" ADD COLUMN "socksProxy" text')
    await queryRunner.query('ALTER TABLE "HistoryConnectionEntity" ADD COLUMN "socksProxy" text')
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE "ConnectionEntity" DROP COLUMN "socksProxy"')
    await queryRunner.query('ALTER TABLE "HistoryConnectionEntity" DROP COLUMN "socksProxy"')
  }
}
