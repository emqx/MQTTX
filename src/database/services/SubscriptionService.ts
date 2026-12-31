import { Service } from 'typedi'
import moment from 'moment'
import _ from 'lodash'
import { InjectRepository } from 'typeorm-typedi-extensions'
import SubscriptionEntity from '@/database/models/SubscriptionEntity'
import { sqliteDateFormat } from '@/utils/time'
import { Repository } from 'typeorm'

/** Gets the topics of a connection and returns them as they should be. It must not change the ones that it gets */
export type SubscriptionsChange = (subscriptions: SubscriptionModel[]) => SubscriptionModel[]

@Service()
export default class SubscriptionService {
  private lastChange: Promise<unknown> = Promise.resolve()

  constructor(
    // @ts-ignore - InjectRepository decorator typing from typeorm-typedi-extensions
    @InjectRepository(SubscriptionEntity)
    private subscriptionRepository: Repository<SubscriptionEntity>,
  ) {}

  public static entitiesToModels(entities: SubscriptionEntity[]): SubscriptionModel[] {
    return entities
      .sort((a, b) => (moment(new Date(a.createAt), sqliteDateFormat).isBefore(new Date(b.createAt)) ? -1 : 1))
      .map((sub) => ({
        ...sub,
        userProperties: sub.userProperties ? JSON.parse(sub.userProperties) : undefined,
      })) as SubscriptionModel[]
  }

  private static modelToEntity(sub: SubscriptionModel, connectionId: string): SubscriptionEntity {
    const userProperties = sub.userProperties ? JSON.stringify(sub.userProperties) : null
    // Saving a row that exists skips undefined values, which would keep an option that was removed
    const unset = { alias: null, nl: false, rap: false, rh: 0, subscriptionIdentifier: null, color: null }
    return _.defaults({ ...sub, connectionId, userProperties }, unset) as SubscriptionEntity
  }

  public async getSubscriptions(connectionId: string): Promise<SubscriptionModel[]> {
    return SubscriptionService.entitiesToModels(await this.subscriptionRepository.find({ connectionId }))
  }

  /**
   * Change the saved topics of a connection. The changes run one after the other, so each one gets the topics
   * that the one before it saved.
   */
  public changeSubscriptions(connectionId: string, change: SubscriptionsChange): Promise<SubscriptionModel[]> {
    const changed = this.lastChange.then(async () => {
      const before = await this.getSubscriptions(connectionId)
      const subscriptions = change(before)
      await this.subscriptionRepository.save(
        subscriptions.map((sub) => SubscriptionService.modelToEntity(sub, connectionId)),
      )
      const kept = new Set(subscriptions.map(({ id }) => id))
      const removed = before.flatMap(({ id }) => (id && !kept.has(id) ? [id] : []))
      if (removed.length) await this.subscriptionRepository.delete(removed)
      return subscriptions
    })
    this.lastChange = changed.catch(() => undefined)
    return changed
  }
}
