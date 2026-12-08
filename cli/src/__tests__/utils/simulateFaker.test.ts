import type { Faker } from '@faker-js/faker'
import { readdirSync } from 'fs'
import { join } from 'path'

const scenarioDirectory = join(__dirname, '../../scenarios')
const scenarios = readdirSync(scenarioDirectory).filter((file) => file.endsWith('.ts'))

function generateMessages(scenario: string, loadFaker: () => Faker) {
  const messages: ReturnType<Simulator['generator']>[] = []
  jest.isolateModules(() => {
    const faker = loadFaker()
    const { generator } = require(join(scenarioDirectory, scenario))
    faker.seed(12345)
    for (let i = 0; i < 200; i++) {
      messages.push(generator(faker, { count: 4, clientId: `client-${i % 4}` }))
    }
  })
  return messages
}

describe('English Faker locale', () => {
  beforeAll(() => jest.useFakeTimers({ now: new Date('2024-07-01T16:00:00Z') }))
  afterAll(() => jest.useRealTimers())

  it.each(scenarios)('preserves all seeded messages from %s', (scenario) => {
    const expected = generateMessages(scenario, () => require('@faker-js/faker').faker)
    const actual = generateMessages(scenario, () => require('@faker-js/faker/locale/en').faker)
    expect(actual).toEqual(expected)
  })
})
