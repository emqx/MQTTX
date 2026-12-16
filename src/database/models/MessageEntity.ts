import { Entity, Column, PrimaryGeneratedColumn, ManyToOne, JoinColumn, Index } from 'typeorm'
import ConnectionEntity from './ConnectionEntity'

type QoS = 0 | 1 | 2

@Entity('MessageEntity')
@Index('IDX_MessageEntity_connection_createAt', ['connectionId', 'createAt', 'out'])
@Index('IDX_MessageEntity_connection_topic', ['connectionId', 'topic'])
export default class MessageEntity {
  @PrimaryGeneratedColumn('uuid')
  id?: string

  @Column({ type: 'varchar' })
  createAt!: string

  @Column({ type: 'boolean' })
  out!: boolean

  @Column({ type: 'varchar' })
  payload!: string

  @Column({ type: 'simple-enum', enum: [0, 1, 2], default: 0 })
  qos!: QoS

  @Column({ type: 'boolean' })
  retain!: boolean

  @Column({ type: 'varchar' })
  topic!: string

  @Column({ type: 'varchar', nullable: true })
  meta?: string

  // MQTT5 props begin
  @Column({ type: 'boolean', nullable: true })
  payloadFormatIndicator?: boolean

  @Column({ type: 'integer', nullable: true })
  messageExpiryInterval?: number

  @Column({ type: 'integer', nullable: true })
  topicAlias?: number

  @Column({ type: 'varchar', nullable: true })
  responseTopic?: string

  @Column({ type: 'varchar', nullable: true })
  correlationData?: string

  @Column({ type: 'varchar', nullable: true })
  userProperties?: string

  // Overlapping subscriptions can yield several IDs. SQLite keeps existing scalar IDs as integers.
  @Column({
    type: 'integer',
    nullable: true,
    transformer: {
      to: (ids: number | number[] | null) => (Array.isArray(ids) ? JSON.stringify(ids) : ids),
      from: (ids: number | string | null) => {
        // Older versions bound arrays directly to sqlite3, losing the IDs but not the message.
        if (ids === '[object Object]') return undefined
        return typeof ids === 'string' ? JSON.parse(ids) : ids
      },
    },
  })
  subscriptionIdentifier?: number | number[]

  @Column({ type: 'varchar', nullable: true })
  contentType?: string
  // MQTT5 props end

  // ManyToOne entities
  @ManyToOne(() => ConnectionEntity, (connection) => connection.messages, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'connection_id', referencedColumnName: 'id' })
  connection?: ConnectionEntity

  @Column({ name: 'connection_id', nullable: true })
  connectionId?: string | null
  // ManyToOne entities ends
}
