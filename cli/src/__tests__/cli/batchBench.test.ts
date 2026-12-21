/// <reference path="../../types/global.d.ts" />
import { IPublishPacket } from 'mqtt-packet'
import { Commander } from '../../index'
import { benchLog } from '../../utils/logWrapper'
import { createBatchBroker } from '../helpers/batchBroker'

jest.setTimeout(60000)

describe('batch benchmarks', () => {
  const broker = createBatchBroker()
  const { listen, write, connack, launch, items, publication } = broker

  it.each([
    { failed: 0, ordinary: 0, expected: 'Received total: 10 items (2 batch packets)' },
    { failed: 1, ordinary: 0, expected: 'Received total: 10 items (2 batch packets), failed: 1 packets' },
    { failed: 0, ordinary: 2, expected: 'Received total: 10 items (2 batch packets), ordinary: 2 packets' },
  ])('hides zero counters with failed=$failed and ordinary=$ordinary', ({ failed, ordinary, expected }) => {
    const log = benchLog.receive(true)
    const counts = { total: 10, packets: 2, failed, ordinary }

    expect([log.summary(counts), log.rate(counts, 30)]).toEqual([expected, `${expected}, rate: 30 items/s`])
  })

  const benchmarkBroker = async () => {
    const publications: IPublishPacket[] = []
    const port = await listen(5, (packet, socket) => {
      if (packet.cmd === 'connect') connack(socket)
      if (packet.cmd === 'publish') {
        publications.push(packet)
        write(socket, { cmd: 'puback', messageId: packet.messageId, reasonCode: publications.length === 2 ? 0x83 : 0 })
      }
      if (packet.cmd === 'subscribe') {
        write(socket, { cmd: 'suback', messageId: packet.messageId, granted: [1] })
        write(socket, publication('demo', publications[0].payload, { properties: publications[0].properties }))
        write(socket, publication('demo', Buffer.from('02ff', 'hex'), { count: 1 }))
        write(socket, publication('demo', 'ordinary'))
      }
    })

    return { port, publications }
  }

  it('counts -L in packets and reports successful items and failures', async () => {
    const { port, publications } = await benchmarkBroker()
    const published = await launch(port, 'bench pub -b -bi 101 -S 1KB -c 1 -im 1 -L 3 -q 1 -t demo -v'.split(' '))
      .closed
    expect(published.code).toBe(1)
    expect(publications).toHaveLength(3)
    expect(publications[0].payload.length).toBeGreaterThan(65536)
    expect(items(publications[0])).toHaveLength(101)
    expect(items(publications[0])![0]).toBe(items(publications[0])![100])
    expect(published.output).toContain('Published total: 202 items (2 packets), failed: 1 packets')
  })

  it('defaults to 100 items per packet', async () => {
    const { port, publications } = await benchmarkBroker()
    const defaults = await launch(port, 'bench pub -b -c 1 -im 1 -L 1 -q 1 -t demo -m template'.split(' ')).closed
    expect(defaults.code).toBe(0)
    expect(publications).toHaveLength(1)
    expect(items(publications[0])).toEqual(Array(100).fill('template'))
    expect(defaults.output).toContain('Published total: 100 items (1 packets), failed: 0 packets')
  })

  it('publishes 64 eight-byte items with one-byte lengths', async () => {
    const { port, publications } = await benchmarkBroker()
    const result = await launch(port, 'bench pub -b -bi 64 -c 1 -im 1 -L 1 -q 1 -t demo -m 12345678'.split(' ')).closed
    expect(result.code).toBe(0)
    expect(publications[0].payload).toEqual(Buffer.from('\x0812345678'.repeat(64)))
    expect(publications[0].properties?.userProperties).toMatchObject({ 'batch-format': 'v1', 'batch-size': '64' })
  })

  it('keeps the requested benchmark batch size fixed when the broker limit is smaller', async () => {
    let publishes = 0
    const port = await listen(5, (packet, socket) => {
      if (packet.cmd === 'connect') connack(socket, 5, { maximumPacketSize: 60 })
      if (packet.cmd === 'publish') publishes++
    })
    const result = await launch(port, 'bench pub -b -bi 64 -c 1 -im 1 -L 1 -q 1 -t demo -m x'.split(' ')).closed
    expect(result.code).toBe(1)
    expect(result.output).toContain('Batch packet too large')
    expect(publishes).toBe(0)
  })

  it('respects broker Receive Maximum for QoS 1 batches', async () => {
    let count = 0
    let ackFirst: () => void
    const port = await listen(5, (packet, socket) => {
      if (packet.cmd === 'connect') connack(socket, 5, { receiveMaximum: 1 })
      if (packet.cmd === 'publish') {
        const ack = () => write(socket, { cmd: 'puback', messageId: packet.messageId, reasonCode: 0 })
        if (++count === 1) ackFirst = ack
        else ack()
      }
    })
    const client = launch(port, 'bench pub -b -c 1 -im 1 -L 2 -q 1 -t demo -m x'.split(' '))
    await client.until(() => count > 0 && client.output.includes('broker Receive Maximum 1 reached'), 'broker limit')
    expect(count).toBe(1)
    ackFirst!()
    const result = await client.closed
    expect(result.code).toBe(0)
    expect(count).toBe(2)
  })

  it('isolates CONNECT limits and counts a blocked batch once when one client exhausts retries', async () => {
    const limits: (number | undefined)[] = []
    let publishes = 0
    const port = await listen(5, (packet, socket) => {
      if (packet.cmd === 'connect') {
        limits.push(packet.properties?.maximumPacketSize)
        const resumed = limits.length > 2
        connack(socket, 5, { maximumPacketSize: resumed ? 32 : 256, receiveMaximum: 1 }, resumed)
      } else if (packet.cmd === 'publish') {
        if (++publishes === 1) socket.destroy()
        else write(socket, { cmd: 'puback', messageId: packet.messageId, reasonCode: 0 })
      }
    })
    const args = 'bench pub -b -bi 1 -c 2 -i 75 -im 10 -L 3 -q 1 -t demo -m x --no-clean -rp 20'
    const result = await launch(port, `${args} --maximum-reconnect-times 1 --maximum-packet-size 4096`.split(' '))
      .closed
    expect(limits).toEqual([4096, 4096, 4096])
    expect(publishes).toBe(3)
    expect(result.code).toBe(1)
    expect(result.output).toContain('Published total: 2 items (2 packets), failed: 1 packets')
  })

  it('counts items, rejected batches and ordinary messages separately', async () => {
    const { port, publications } = await benchmarkBroker()
    publications.push(publication('demo', Array(101).fill(Buffer.alloc(1024))))
    const subscribed = launch(port, 'bench sub -b -c 1 -t demo -v'.split(' '))
    await subscribed.until('Received total: 101 items (1 batch packets), failed: 1 packets, ordinary: 1 packets')
    const result = await broker.stop(subscribed, 'SIGINT')
    expect(result.code).toBe(130)
    expect(result.output).toContain('Received total: 101 items')
  })

  it('shows the bench batch default and -bi requirement', () => {
    const commander = new Commander()
    commander.init()
    const benchPub = commander.program.commands
      .find((command) => command.name() === 'bench')!
      .commands.find((command) => command.name() === 'pub')!
    benchPub.parseOptions(['-b', '-bi', '101'])
    expect(benchPub.opts()).toMatchObject({ batch: true, batchItems: 101 })
    const help = benchPub.helpInformation()
    expect(help).toContain('-b, --batch')
    expect(help).toContain('batches of 100 items by default')
    expect(help).toContain('requires -b')
  })
})
