/// <reference path="../../types/global.d.ts" />
import { writeFileSync } from 'fs'
import { join } from 'path'
import { generate, IPublishPacket } from 'mqtt-packet'
import { Commander } from '../../index'
import { createBatchBroker } from '../helpers/batchBroker'

jest.setTimeout(60000)

describe('batch pub', () => {
  const broker = createBatchBroker()
  const { listen, write, connack, launch, publish, items } = broker

  it('does not report success after a negative PUBACK', async () => {
    let publications = 0
    const port = await listen(5, (packet, socket) => {
      if (packet.cmd === 'connect') connack(socket)
      if (packet.cmd === 'publish') {
        publications++
        write(socket, { cmd: 'puback', messageId: packet.messageId, reasonCode: 0x83 })
      }
    })
    const result = await launch(port, 'pub -b -q 1 -t demo -m test'.split(' ')).closed
    expect(result.code).toBe(1)
    expect(result.output).toContain('Publish error: Implementation specific error')
    expect(result.stdout).not.toContain('Published 1 item in 1 batch')
    expect(result.output).not.toContain('Published 1 item in 1 batch')
    expect(publications).toBe(1)
  })

  it('keeps spaces and empty items when batching repeated -m', async () => {
    const repeated = await publish(['-b', '-m', ' A ', '-m', '', '-m', 'B', '--batch-max-items', '2'])
    expect(repeated.code).toBe(0)
    expect(repeated.packets.map((packet) => items(packet))).toEqual([[' A ', ''], ['B']])
    expect(repeated.output).toContain('Published 3 items in 2 batches')
  })

  it.each([5, 4])('uses the MQTT-BATCH-1.0 wire payload for protocol version %i', async (version) => {
    const result = await publish(['-b', '-t', 'batch/demo', '-m', 'Msg1', '-m', 'LongerMsg2'], { version })
    expect(result.code).toBe(0)
    const [packet] = result.packets
    expect(packet.payload).toEqual(Buffer.from('044d7367310a4c6f6e6765724d736732', 'hex'))
    expect(generate(packet, { protocolVersion: version }).length).toBe(version === 5 ? 68 : 41)
  })

  it('encodes each item before adding $batch', async () => {
    const topicCarrier = await publish(['-b', '-m', '41', '-m', '', '-f', 'hex'], { version: 4 })
    expect(topicCarrier.code).toBe(0)
    expect(topicCarrier.packets[0].topic).toBe('$batch/2/demo/topic')
    expect(topicCarrier.packets[0].payload).toEqual(Buffer.from('014100', 'hex'))
    expect(items(topicCarrier.packets[0], 4)).toEqual(['A', ''])
  })

  const itemsFile = (content: string) => {
    const file = join(broker.directory, 'items.txt')
    writeFileSync(file, content)
    return file
  }

  it('defaults to 100 items per packet', async () => {
    const file = itemsFile('item\n'.repeat(101))
    const result = await publish(['-b', '--file-read', file])

    expect(result.code).toBe(0)
    expect(result.packets.map((packet) => items(packet)?.length)).toEqual([100, 1])
  })

  it.each(['pub', 'sub'])('shows the batch format, item default and byte limit in %s help', (name) => {
    const commander = new Commander()
    commander.init()
    const command = commander.program.commands.find((command) => command.name() === name)!
    command.parseOptions([])

    expect(command.opts()).toMatchObject({ batchMaxItems: 100, batchMaxBytes: 65536 })
    expect(command.helpInformation()).toContain('VBI')
    expect(command.helpInformation()).toContain('default: 100')
  })

  it('reads CRLF files with empty items', async () => {
    const file = itemsFile(' a \r\n\r\nb\r\n')
    const fromFile = await publish(['-b', '--file-read', file])
    expect(items(fromFile.packets[0])).toEqual([' a ', '', 'b'])
  })

  it('reads piped input through /dev/stdin', async () => {
    const piped = await publish(['-b', '--file-read', '/dev/stdin'], { input: 'one\n\nthree\n' })
    expect(piped.code).toBe(0)
    expect(items(piped.packets[0])).toEqual(['one', '', 'three'])
  })

  it('splits files on a custom separator', async () => {
    const file = itemsFile('a::b::::')
    expect(items((await publish(['-b', '--file-read', file, '--split', '::'])).packets[0])).toEqual(['a', 'b', ''])
  })

  it('publishes many QoS 0 packets without growing the call stack', async () => {
    const file = itemsFile('\n'.repeat(2000))
    const many = await publish(['-b', '--file-read', file, '--batch-max-items', '1', '-q', '0'], { version: 4 })
    expect(many.code).toBe(0)
    expect(many.packets).toHaveLength(2000)
    expect(many.output.match(/Message publishing\.\.\./g)).toHaveLength(1)
  })

  it('splits batches at the byte limit', async () => {
    const bytes = await publish(['-b', '-m', 'x'.repeat(1021), '-m', '', '-m', '', '--batch-max-bytes', '1024'])
    expect(bytes.code).toBe(0)
    expect(bytes.packets.map((packet) => packet.payload.length)).toEqual([1024, 1])
  })

  it.each([
    ['--batch-max-items', '1', '-m', 'A', '-m', 'B'],
    ['--batch-max-bytes', '1024', '-m', 'x'.repeat(1022), '-m', ''],
  ])('refuses to split a retained snapshot at %s', async (...args) => {
    const result = await publish(['-b', '-r', ...args])
    expect(result.code).toBe(1)
    expect(result.offers).toHaveLength(0)
    expect(result.output).toContain('A retained snapshot must fit in one batch.')
  })

  it('publishes one empty retained item with a single zero byte', async () => {
    const result = await publish(['-b', '-r', '-m', ''])
    expect(result.code).toBe(0)
    expect(result.packets).toHaveLength(1)
    expect(result.packets[0]).toMatchObject({ retain: true, payload: Buffer.from([0]) })
  })

  it('rejects items above --batch-max-bytes before connecting', async () => {
    const tooBig = await publish(['-b', '-m', 'x'.repeat(1023), '--batch-max-bytes', '1024'])
    expect(tooBig.code).toBe(1)
    expect(tooBig.packets).toHaveLength(0)
    expect(tooBig.output).toContain('Item 1 needs 1025 B including its VBI prefix, above --batch-max-bytes 1024.')
    expect(tooBig.output).not.toContain('Error:')
  })

  it('accepts 65536 item bytes when the limit includes all three VBI bytes', async () => {
    const file = itemsFile('x'.repeat(65536))
    const result = await publish(['-b', '--file-read', file, '--batch-max-bytes', '65539'])
    expect(result.code).toBe(0)
    expect(result.packets[0].payload).toHaveLength(65539)
    expect(result.packets[0].payload.slice(0, 3)).toEqual(Buffer.from('808004', 'hex'))
    const over = await publish(['-b', '--file-read', file, '--batch-max-bytes', '65538'])
    expect(over.code).toBe(1)
    expect(over.offers).toHaveLength(0)
  })

  it('uses the last -m without -b', async () => {
    expect((await publish(['-m', 'first', '-m', 'last'])).packets.map((packet) => packet.payload.toString())).toEqual([
      'last',
    ])
  })

  it('reads the whole file without -b', async () => {
    const file = itemsFile('a::b::::')
    expect((await publish(['--file-read', file])).packets[0].payload.toString()).toBe('a::b::::')
  })

  it('allows manual $batch topics without -b', async () => {
    const manual = await publish('-t $batch/1/demo -m 0141 -f hex'.split(' '))
    expect(manual.code).toBe(0)
    expect(manual.packets[0].payload).toEqual(Buffer.from('0141', 'hex'))
  })

  it('exchanges batch-publish=v1', async () => {
    const selected = await publish(['-b', '-m', 'x', '--batch-negotiate'], {
      properties: { userProperties: { 'batch-publish': 'v1' } },
    })
    expect(selected.code).toBe(0)
    expect(selected.offers).toEqual([{ 'batch-publish': 'v1' }])
  })

  it('stops before publishing without batch-publish=v1', async () => {
    const declined = await publish(['-b', '--batch-negotiate'])
    expect(declined.code).toBe(1)
    expect(declined.packets).toHaveLength(0)
    expect(declined.output).toContain('Broker did not return batch-publish=v1 exactly once.')
  })

  it('validates Topic Alias before handing a QoS 1 batch to MQTT.js', async () => {
    const args = ['-b', '-ta', '1', '-m', 'x']
    const blocked = await publish(args)
    expect(blocked.code).toBe(1)
    expect(blocked.packets).toHaveLength(0)
    expect(blocked.output).toContain('Broker Topic Alias Maximum is 0')
    const accepted = await publish(args, { properties: { topicAliasMaximum: 1 } })
    expect(accepted.code).toBe(0)
    expect(accepted.packets[0].properties?.topicAlias).toBe(1)
  })

  it('checks the broker Maximum Packet Size', async () => {
    const selected = await publish(['-b', '-m', 'x'])
    const size = generate(selected.packets[0], { protocolVersion: 5 }).length
    expect((await publish(['-b', '-m', 'x'], { properties: { maximumPacketSize: size } })).code).toBe(0)
    const over = await publish(['-b', '-m', 'x'], { properties: { maximumPacketSize: size - 1 } })
    expect(over.code).toBe(1)
    expect(over.packets).toHaveLength(0)
    expect(over.output).toContain('Batch packet too large:')
  })

  it('splits a non-retained batch at the broker limit, including the next batch-size digit', async () => {
    // Ten empty items need 63 bytes (52 header bytes + one extra count digit + 10 VBIs).
    const args = ['-b', ...Array(10).fill(['-m', '']).flat()]
    const result = await publish(args, { properties: { maximumPacketSize: 62 } })
    expect(result.code).toBe(0)
    expect(result.packets.map((packet) => items(packet)?.length)).toEqual([9, 1])
    expect(result.packets.map((packet) => generate(packet, { protocolVersion: 5 }).length)).toEqual([61, 53])
    expect(result.output).toContain('Published 10 items in 2 batches')
  })

  it('accounts for Remaining Length width without splitting a retained snapshot', async () => {
    // Two items take the Remaining Length from 127 to 128, adding another header byte.
    const args = ['-b', '-m', 'x'.repeat(76), '-m', '']
    const limits = { properties: { maximumPacketSize: 130 } }
    const result = await publish(args, limits)
    expect(result.code).toBe(0)
    expect(result.packets.map((packet) => items(packet))).toEqual([['x'.repeat(76)], ['']])
    const snapshot = await publish([...args, '-r'], limits)
    expect(snapshot.code).toBe(1)
    expect(snapshot.packets).toHaveLength(0)
    expect(snapshot.output).toContain('Batch packet too large: 131 bytes')
  })

  it('sends nothing when even one item cannot fit the broker packet limit', async () => {
    const result = await publish(['-b', '-m', 'A', '-m', 'longer'], { properties: { maximumPacketSize: 54 } })
    expect(result.code).toBe(1)
    expect(result.packets).toHaveLength(0)
    expect(result.output).toContain('Batch packet too large: 59 bytes')
  })

  it('rejects $batch prefixes before connecting', async () => {
    const prefix = await publish(['-b', '-t', '$batch/2/demo/topic'])
    expect(prefix.code).toBe(1)
    expect(prefix.output).toContain('Try: -t demo/topic')
    expect(prefix.offers).toHaveLength(0)
  })

  it.each([
    { sessionPresent: false, properties: {}, message: 'Session lost' },
    { sessionPresent: true, properties: { maximumQoS: 0 }, message: 'Maximum QoS 0' },
    { sessionPresent: true, properties: { retainAvailable: false }, message: 'does not support retained batches' },
    { sessionPresent: true, properties: { maximumPacketSize: 32 }, message: 'Batch packet too large' },
    {
      sessionPresent: true,
      negotiate: true,
      properties: {},
      message: 'Broker did not confirm batch-publish=v1 on session resume.',
    },
  ])('blocks QoS 1 replay on reconnect with $message', async ({ sessionPresent, properties, message, negotiate }) => {
    const initial = negotiate ? { userProperties: { 'batch-publish': 'v1' } } : undefined
    let connects = 0
    let publications = 0
    const port = await listen(5, (packet, socket) => {
      if (packet.cmd === 'connect') {
        connects++
        connack(socket, 5, connects === 1 ? initial : properties, connects > 1 && sessionPresent)
      } else if (packet.cmd === 'publish') {
        if (++publications === 1) socket.destroy()
        else write(socket, { cmd: 'puback', messageId: packet.messageId, reasonCode: 0 })
      }
    })
    const args = 'pub -b -V 5 --no-clean -rp 10 --maximum-reconnect-times 1 -t demo -q 1 -m x'.split(' ')
    const result = await launch(port, [...args, negotiate ? '--batch-negotiate' : '-r']).closed
    expect(result.code).toBe(1)
    expect(result.output).toContain(message)
    expect(result.output).toContain('Delivery of unacknowledged batches is unknown.')
    expect(connects).toBe(2)
    expect(publications).toBe(1)
  })

  const replayBatch = async (messages: string, limits: (number | 'refused')[]) => {
    let connects = 0
    const publishes: IPublishPacket[] = []
    const sentOn: number[] = []
    const port = await listen(5, (packet, socket) => {
      if (packet.cmd === 'connect') {
        if (++connects === 1) return connack(socket, 5, { topicAliasMaximum: 1 })
        const maximumPacketSize = limits[connects - 2]
        if (maximumPacketSize === 'refused') {
          write(socket, { cmd: 'connack', reasonCode: 0x88, sessionPresent: false })
          return socket.end()
        }
        connack(socket, 5, { topicAliasMaximum: 1, maximumPacketSize }, true)
      } else if (packet.cmd === 'publish') {
        sentOn.push(connects)
        publishes.push(packet)
        if (publishes.length === 1) socket.destroy()
        else write(socket, { cmd: 'puback', messageId: packet.messageId, reasonCode: 0 })
      }
    })
    const args = 'pub -b -V 5 -q 1 -t batch/demo --no-clean -rp 10 -se 90 --maximum-reconnect-times 3'
    const result = await launch(port, (args + ' ' + messages).split(' ')).closed
    expect(sentOn).toEqual([1, limits.length + 1])
    const [first, replay] = publishes
    expect(replay).toMatchObject({ dup: true, messageId: first.messageId, payload: first.payload })
    const sizes = publishes.map((packet) => generate(packet, { protocolVersion: 5 }).length)
    return { ...result, first, replay, sizes }
  }

  it.each([68, 'refused' as const, 67])('replays without the old Topic Alias after CONNACK %s', async (limit) => {
    const limits = limit === 68 ? [68] : [limit, 68]
    const result = await replayBatch('-m Msg1 -m LongerMsg2 -ta 1', limits)
    expect(result.sizes).toEqual([71, 68])
    expect(result.first.properties?.topicAlias).toBe(1)
    expect(result.replay.properties?.topicAlias).toBeUndefined()
    const warnings = result.output.match(/Delivery of unacknowledged batches is unknown/g) ?? []
    expect(warnings).toHaveLength(limit === 67 ? 1 : 0)
    expect(result.code).toBe(limit === 67 ? 1 : 0)
    if (limit === 67) expect(result.output).not.toContain('Published 2 items')
  })

  it('replays the pending batch before rejecting an oversized unsent batch', async () => {
    const result = await replayBatch('--batch-max-items 1 -m A -m LongerMsg2', [55])
    expect(result.sizes).toEqual([54, 54])
    expect(result.code).toBe(1)
    expect(result.output).toContain('Batch packet too large: 63 bytes')
  })

  it('does not send a split batch that expired while awaiting PUBACK', async () => {
    const publishes: IPublishPacket[] = []
    const port = await listen(5, (packet, socket) => {
      if (packet.cmd === 'connect') connack(socket, 5, { maximumPacketSize: 68 })
      if (packet.cmd === 'publish') {
        publishes.push(packet)
        setTimeout(() => write(socket, { cmd: 'puback', messageId: packet.messageId, reasonCode: 0 }), 1100)
      }
    })
    const result = await launch(port, 'pub -b -V 5 -q 1 -t batch/demo -m Msg1 -m LongerMsg2 -e 2'.split(' ')).closed
    expect(publishes.map((packet) => items(packet))).toEqual([['Msg1']])
    expect(publishes[0].properties?.messageExpiryInterval).toBe(1)
    expect(result.code).toBe(1)
    expect(result.output).toContain('expired')
  })

  it.each([5, 4])('replays the intact QoS 1 batch with DUP on protocol version %i', async (version) => {
    const publishes: IPublishPacket[] = []
    const port = await listen(version, (packet, socket) => {
      if (packet.cmd === 'connect') {
        connack(socket, version, undefined, version === 5 && publishes.length > 0)
      } else if (packet.cmd === 'publish') {
        publishes.push(packet)
        if (publishes.length === 1) socket.destroy()
        else write(socket, { cmd: 'puback', messageId: packet.messageId, reasonCode: 0 }, version)
      }
    })
    const args = 'pub -b --no-clean -rp 10 -t demo -q 1 -m x -m y -V'.split(' ')
    const result = await launch(port, [...args, version === 5 ? '5' : '3.1.1']).closed
    expect(result.code).toBe(0)
    expect(publishes).toHaveLength(2)
    expect(publishes[0].dup).toBe(false)
    expect(publishes[1]).toEqual({ ...publishes[0], dup: true })
  })
})
