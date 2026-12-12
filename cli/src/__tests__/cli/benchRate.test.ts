/// <reference types="../../types/global" />

import { connect } from 'mqtt'
import { benchSub } from '../../lib/sub'
import { benchPub, simulatePub } from '../../lib/pub'
import * as fileUtils from '../../utils/fileUtils'
import * as simulate from '../../utils/simulate'

const mockPublish = jest.fn((_topic: string, _payload: string | Buffer, _options: unknown, done: () => void) => done())

jest.mock('mqtt', () => ({
  connect: jest.fn(() => {
    const { EventEmitter } = jest.requireActual('events')
    return Object.assign(new EventEmitter(), {
      connected: true,
      subscribe: (
        topic: string,
        _options: unknown,
        callback: (error: null, grants: { topic: string; qos: number }[]) => void,
      ) => callback(null, [{ topic, qos: 0 }]),
      publish: mockPublish,
    })
  }),
}))

jest.mock('../../utils/delay', () => ({
  __esModule: true,
  default: () => Promise.resolve(),
}))

let stdout: jest.SpyInstance
let stderr: jest.SpyInstance
let interval: jest.SpyInstance
const initialInterruptListeners = process.listeners('SIGINT')

beforeEach(() => {
  jest.clearAllMocks()
  mockPublish.mockImplementation((_topic, _payload, _options, done) => done())
  jest.useFakeTimers({ now: 0 })
  stdout = jest.spyOn(process.stdout, 'write').mockReturnValue(true)
  stderr = jest.spyOn(process.stderr, 'write').mockReturnValue(true)
  interval = jest.spyOn(global, 'setInterval')
})

afterEach(() => {
  for (const listener of process.listeners('SIGINT')) {
    if (!initialInterruptListeners.includes(listener)) process.off('SIGINT', listener)
  }
  jest.clearAllTimers()
  jest.restoreAllMocks()
  jest.useRealTimers()
})

const connection: BenchConnectOptions = {
  hostname: '127.0.0.1',
  port: 1883,
  mqttVersion: 4,
  clientId: 'rate-test',
  clean: true,
  keepalive: 60,
  reconnectPeriod: 0,
  maximumReconnectTimes: 0,
  count: 1,
  interval: 0,
}

describe.each(['sub', 'pub'] as const)('bench %s rate', (command) => {
  const start = async (verbose = true, count = 1) => {
    const options = { ...connection, count }
    if (command === 'sub') {
      await benchSub({ ...options, topic: ['rate-test'], qos: [0], verbose })
    } else {
      await benchPub({
        ...options,
        topic: 'rate-test',
        qos: 0,
        message: 'test',
        messageInterval: 0,
        limit: 0,
        verbose,
      })
    }

    const clients = jest.mocked(connect).mock.results.map(({ value }) => value)
    jest.advanceTimersByTime(5000)
    for (const client of clients) {
      await client.listeners('connect')[0]()
    }

    const sample = interval.mock.calls.find(([, milliseconds]) => milliseconds === 1000)?.[0]
    expect(typeof sample).toBe('function')
    // Drive publishing and sampling explicitly while advancing the monotonic clock.
    for (const { value } of interval.mock.results) clearInterval(value)
    const publishers = interval.mock.calls.filter(([, milliseconds]) => milliseconds === 0)

    return {
      receive: (messages: number) => {
        for (let i = 0; i < messages; i++) {
          if (command === 'sub') clients[i % clients.length].emit('message')
          else publishers[i % publishers.length][0]()
        }
      },
      sample: (elapsedMs: number) => {
        jest.advanceTimersByTime(elapsedMs)
        sample()
      },
    }
  }

  const expectReport = (total: number, rate: number) => {
    const output = [...stdout.mock.calls, ...stderr.mock.calls].map(([text]) => String(text)).join('')
    const expected =
      command === 'sub'
        ? `Received total: ${total}, rate: ${rate}/s`
        : `Published total: ${total}, message rate: ${rate}/s`
    expect(output).toContain(expected)
    stdout.mockClear()
    stderr.mockClear()
  }

  it.each([false, true])('normalizes a delayed sample across clients with verbose=%s', async (verbose) => {
    const bench = await start(verbose, 2)
    bench.receive(1000)
    bench.sample(10000)
    expectReport(1000, 100)
  })

  it.each([false, true])('uses each sampling window and reports idle periods with verbose=%s', async (verbose) => {
    const bench = await start(verbose)
    bench.receive(1000)
    bench.sample(2500)
    expectReport(1000, 400)

    bench.receive(900)
    bench.sample(1500)
    expectReport(1900, 600)

    bench.sample(2000)
    expectReport(1900, 0)
  })

  it('excludes connection setup and wall-clock changes from elapsed time', async () => {
    const bench = await start()
    bench.receive(1000)
    jest.setSystemTime(-10000)
    bench.sample(1000)
    expectReport(1000, 1000)
  })
})

describe('publish scheduling', () => {
  const start = async (overrides: Partial<BenchPublishOptions> = {}, scenario?: string) => {
    const clock = jest.spyOn(process.hrtime, 'bigint').mockReturnValue(BigInt(0))
    const options: BenchPublishOptions = {
      ...connection,
      topic: 'test',
      qos: 0,
      message: 'test',
      messageInterval: 0.1,
      limit: 0,
      verbose: true,
      ...overrides,
    }
    if (scenario) await simulatePub({ ...options, scenario, file: '' })
    else await benchPub(options)
    const clients = jest.mocked(connect).mock.results.map(({ value }) => value)
    clients.forEach((client) => client.emit('connect'))
    const publishers = interval.mock.calls.filter(([, ms]) => ms === options.messageInterval)
    const setTime = (milliseconds: number) => clock.mockReturnValue(BigInt(Math.round(milliseconds * 1e6)))
    const tick = (milliseconds: number, clientIndex = 0) => {
      setTime(milliseconds)
      return publishers[clientIndex][0]()
    }
    return { clients, tick, setTime }
  }

  it('sends each due message and carries the fraction to the next tick', async () => {
    const { tick } = await start()
    tick(0.04)
    expect(mockPublish).not.toHaveBeenCalled()
    tick(1.05)
    expect(mockPublish).toHaveBeenCalledTimes(10)
    tick(2.1)
    expect(mockPublish).toHaveBeenCalledTimes(21)
  })

  it('keeps the requested rate when a two-millisecond timer consistently runs late', async () => {
    const { tick } = await start({ messageInterval: 2 })
    tick(2.8)
    tick(5.6)
    tick(8.4)
    expect(mockPublish).toHaveBeenCalledTimes(4)
  })

  it('carries partial intervals from delayed ticks across an ordinary tick', async () => {
    const { tick } = await start({ messageInterval: 10 })
    tick(15)
    tick(25)
    expect(mockPublish).toHaveBeenCalledTimes(2)
    tick(40)
    expect(mockPublish).toHaveBeenCalledTimes(4)
  })

  it('waits for the requested interval when Node clamps an oversized timer delay', async () => {
    const messageInterval = 2 ** 31
    const { tick } = await start({ messageInterval })
    tick(1)
    expect(mockPublish).not.toHaveBeenCalled()
    tick(messageInterval)
    expect(mockPublish).toHaveBeenCalledTimes(1)
  })

  it.each([0, -1, 10, 1000])('sends one message on each regular tick with -im %s', async (messageInterval) => {
    const { tick } = await start({ messageInterval })
    const period = messageInterval > 0 ? messageInterval : 10
    expect(mockPublish).not.toHaveBeenCalled()
    tick(period - 0.1)
    expect(mockPublish).toHaveBeenCalledTimes(1)
    tick(2 * period + 0.1)
    expect(mockPublish).toHaveBeenCalledTimes(2)
    tick(3 * period)
    expect(mockPublish).toHaveBeenCalledTimes(3)
  })

  it('drops messages due while disconnected', async () => {
    const { clients, tick } = await start()
    tick(1)
    clients[0].connected = false
    tick(101)
    expect(mockPublish).toHaveBeenCalledTimes(10)
    clients[0].connected = true
    tick(102)
    expect(mockPublish).toHaveBeenCalledTimes(20)
  })

  it.each([false, true])(
    'drops the gap and the old fraction on reconnect with a tick while offline=%s',
    async (tickWhileOffline) => {
      const { clients, tick, setTime } = await start({ maximumReconnectTimes: 1, reconnectPeriod: 100 })
      const client = clients[0]
      tick(1.08)
      client.options = { reconnectPeriod: 100 }
      client.connected = false
      client.emit('close')
      if (tickWhileOffline) tick(101.9)
      setTime(101.95)
      client.connected = true
      client.emit('connect')
      tick(102)
      expect(mockPublish).toHaveBeenCalledTimes(10)
      tick(102.05)
      expect(mockPublish).toHaveBeenCalledTimes(11)
    },
  )

  it('resumes at the first ACK that frees a slot even when no tick observed the full window', async () => {
    mockPublish.mockImplementation(() => {})
    const { tick, setTime } = await start({ qos: 1, maxInflight: 3 })
    tick(0.38)
    expect(mockPublish).toHaveBeenCalledTimes(3)
    const [first, second, third] = mockPublish.mock.calls.map(([, , , acknowledge]) => acknowledge)
    setTime(1.95)
    first()
    setTime(1.99)
    second()
    third()
    tick(2)
    expect(mockPublish).toHaveBeenCalledTimes(3)
    tick(2.05)
    expect(mockPublish).toHaveBeenCalledTimes(4)
  })

  it('keeps the next scheduled send when the ACK arrives before it is due', async () => {
    mockPublish.mockImplementation(() => {})
    const { tick, setTime } = await start({ qos: 1, maxInflight: 1, messageInterval: 1 })
    tick(1)
    setTime(1.2)
    const [, , , acknowledge] = mockPublish.mock.calls[0]
    acknowledge()
    tick(2)
    expect(mockPublish).toHaveBeenCalledTimes(2)
  })

  it('enforces the in-flight cap within a tick and drops blocked time', async () => {
    mockPublish.mockImplementation(() => {})
    const { tick } = await start({ qos: 1, maxInflight: 3 })
    tick(1)
    tick(101)
    expect(mockPublish).toHaveBeenCalledTimes(3)
    for (const [, , , acknowledge] of mockPublish.mock.calls) acknowledge()
    tick(101.1)
    expect(mockPublish).toHaveBeenCalledTimes(4)
    const output = [...stdout.mock.calls, ...stderr.mock.calls].map(([text]) => String(text)).join('')
    expect(output.match(/Waiting for acknowledgements:/g)).toHaveLength(1)
  })

  it('checks the global limit after each publish, including pending completions', async () => {
    mockPublish.mockImplementationOnce((_topic, _payload, _options, done) => done()).mockImplementation(() => {})
    const { tick } = await start({ count: 2, limit: 3 })
    tick(1, 0)
    tick(1, 1)
    expect(mockPublish).toHaveBeenCalledTimes(3)
  })

  it('publishes split items in order and stops at the end', async () => {
    jest.spyOn(fileUtils, 'readFile').mockReturnValue(Buffer.from('one\ntwo\nthree'))
    mockPublish.mockImplementation(() => {})
    const { tick } = await start({ fileRead: 'messages.txt', split: true })
    tick(0.2)
    expect(mockPublish).toHaveBeenCalledTimes(2)
    tick(1)
    tick(2)
    expect(mockPublish.mock.calls.map(([, payload]) => payload.toString())).toEqual(['one', 'two', 'three'])
  })

  it('calls the scenario generator with client options for each due message', async () => {
    const generator = jest
      .fn<ReturnType<Simulator['generator']>, Parameters<Simulator['generator']>>()
      .mockReturnValueOnce({ message: 'first' })
      .mockReturnValueOnce({ topic: 'override', message: 'second' })
      .mockReturnValueOnce({ message: 'third' })
    jest.spyOn(simulate, 'getLocalScenarioList').mockReturnValue(['weather'])
    jest.spyOn(simulate, 'loadSimulator').mockReturnValue({ name: 'weather', file: '', realFilePath: '', generator })
    const { tick } = await start({ topic: '%sc/%i/%u/%c', clientId: 'device-%i', username: 'guest' }, 'weather')
    tick(0.3)
    expect(generator).toHaveBeenCalledTimes(3)
    for (const args of generator.mock.calls) {
      expect(args).toEqual([expect.objectContaining({ scenario: 'weather', clientId: 'device-1', username: 'guest' })])
    }
    expect(mockPublish.mock.calls.map(([topic, payload]) => [topic, payload])).toEqual([
      ['weather/1/guest/device-1', 'first'],
      ['override', 'second'],
      ['weather/1/guest/device-1', 'third'],
    ])
  })
})
