/// <reference path="../../types/global.d.ts" />
import { generate, parser, IPublishPacket } from 'mqtt-packet'
import {
  BatchPacket,
  BatchLimits,
  PublishProperties,
  parseBatchCount,
  buildTopicCarrier,
  parseTopicCarrier,
  batchItemSize,
  encodeBatchPayload,
  decodeBatch,
  calculatePublishSize,
  createBatchSelectionCheck,
} from '../../utils/batchPublishing'
import { PROTOCOL_BATCH_LIMITS } from '../../utils/constants'

const property = (count: string | string[], hex: string | Buffer, format: string | string[] = 'v1'): BatchPacket => ({
  topic: 'batch/demo',
  qos: 1,
  retain: false,
  payload: Buffer.isBuffer(hex) ? hex : Buffer.from(hex.replace(/\s/g, ''), 'hex'),
  properties: { userProperties: { 'batch-format': format, 'batch-size': count } },
})
const large = PROTOCOL_BATCH_LIMITS
const largeItem = Buffer.concat([Buffer.from('808004', 'hex'), Buffer.alloc(65536, 0x41)])
const emptyItems = Buffer.alloc(65535)
const vectors: {
  name: string
  count: string | string[]
  payload: string | Buffer
  limits?: BatchLimits
  format?: string
  error?: string
  lengths?: number[]
}[] = [
  { name: 'empty item', count: '1', payload: '00', lengths: [0] },
  { name: 'A followed by an empty item', count: '2', payload: '014100', lengths: [1, 0] },
  {
    name: 'item exceeding the old 16-bit length',
    count: '1',
    payload: largeItem,
    limits: large,
    lengths: [65536],
  },
  {
    name: 'maximum count',
    count: '65535',
    payload: emptyItems,
    limits: large,
    lengths: Array(65535).fill(0),
  },
  { name: 'count 65536', count: '65536', payload: '00', error: 'INVALID_BATCH_COUNT' },
  { name: 'count 65537', count: '65537', payload: '00', error: 'INVALID_BATCH_COUNT' },
  { name: 'leading zero', count: '01', payload: '00', error: 'INVALID_BATCH_COUNT' },
  { name: 'empty payload', count: '1', payload: '', error: 'BATCH_COUNT_MISMATCH' },
  { name: 'minimum payload', count: '2', payload: '00', error: 'BATCH_COUNT_MISMATCH' },
  { name: 'missing second frame', count: '2', payload: '0141', error: 'BATCH_COUNT_MISMATCH' },
  { name: 'trailing byte', count: '1', payload: '014100', error: 'BATCH_COUNT_MISMATCH' },
  { name: 'incomplete VBI', count: '1', payload: '80', error: 'INVALID_ITEM_LENGTH' },
  { name: 'nonminimal zero', count: '1', payload: '8000', error: 'INVALID_ITEM_LENGTH' },
  { name: 'nonminimal nonzero length', count: '1', payload: '810041', error: 'INVALID_ITEM_LENGTH' },
  { name: 'continuation on fourth byte', count: '1', payload: '8080808001', error: 'INVALID_ITEM_LENGTH' },
  { name: 'incomplete second length', count: '2', payload: '014180', error: 'INVALID_ITEM_LENGTH' },
  { name: 'maximum VBI without body', count: '1', payload: 'ffffff7f', error: 'TRUNCATED_ITEM' },
  { name: 'truncated second item', count: '2', payload: '01410242', error: 'TRUNCATED_ITEM' },
  {
    name: 'count budget',
    count: '2',
    payload: '0000',
    limits: { ...large, maxItems: 1 },
    error: 'BATCH_LIMIT_EXCEEDED',
  },
  {
    name: 'ambiguous fixed-width bytes always use VBI',
    count: '2',
    payload: Buffer.concat([Buffer.from('01008002', 'hex'), Buffer.alloc(256)]),
    lengths: [1, 256],
  },
  { name: 'no fixed-width fallback', count: '1', payload: '000141', error: 'BATCH_COUNT_MISMATCH' },
  { name: 'repeated size', count: ['1', '1'], payload: '00', error: 'INVALID_BATCH_MARKERS' },
  { name: 'unknown format', count: '1', payload: '00', format: 'unknown', error: 'UNSUPPORTED_BATCH_FORMAT' },
]

describe('Appendix B.1 decoder vectors', () => {
  it.each(vectors)('$name (properties)', (vector) => {
    const packet = property(vector.count, vector.payload, vector.format)
    const result = decodeBatch(packet, 5, vector.limits)
    const counted = decodeBatch(packet, 5, vector.limits, false)
    expect(counted?.error).toBe(vector.error)
    expect(counted?.count).toBe(result?.count)
    expect(counted?.items).toEqual(vector.error ? undefined : [])
    expect(result?.error).toBe(vector.error)
    if (vector.error) expect(result?.items).toBeUndefined()
    else expect(result?.items?.map((item) => item.length)).toEqual(vector.lengths)
  })

  it.each(vectors.filter((vector) => typeof vector.count === 'string' && !vector.format))(
    '$name ($batch topic)',
    (vector) => {
      const packet = {
        ...property(vector.count, vector.payload),
        topic: `$batch/${vector.count}/batch/demo`,
        properties: undefined,
      }
      const result = decodeBatch(packet, 4, vector.limits)
      expect(result?.error).toBe(vector.error)
      if (vector.error) expect(result?.items).toBeUndefined()
      else expect(result?.items?.map((item) => item.length)).toEqual(vector.lengths)
    },
  )

  it('includes the VBI prefix in the payload limit', () => {
    expect(decodeBatch(property('1', largeItem), 5)?.error).toBe('BATCH_LIMIT_EXCEEDED')
  })

  it('rejects item counts above the batch limit', () => {
    expect(decodeBatch(property('65535', emptyItems), 5, { ...large, maxItems: 65534 })?.error).toBe(
      'BATCH_LIMIT_EXCEEDED',
    )
  })
})

describe('minimal VBI encoding', () => {
  it.each([
    [0, '00'],
    [127, '7f'],
    [128, '8001'],
    [16383, 'ff7f'],
    [16384, '808001'],
    [65536, '808004'],
    [2097151, 'ffff7f'],
    [2097152, '80808001'],
  ] as [number, string][])('encodes and decodes %i bytes', (size, prefix) => {
    const item = Buffer.alloc(size, 0x41)
    const payload = encodeBatchPayload([item], large)
    const prefixBytes = prefix.length / 2
    expect(payload.subarray(0, prefixBytes).toString('hex')).toBe(prefix)
    expect(payload.length).toBe(size + prefixBytes)
    expect(batchItemSize(size)).toBe(payload.length)
    expect(decodeBatch(property('1', payload), 5, large)?.items?.[0].equals(item)).toBe(true)
  })
})

describe('batch topics and validation order', () => {
  it.each([
    ['$batch/2/batch/demo', '0000', undefined, 'batch/demo', 2],
    ['$batch/1//demo', '00', undefined, '/demo', 1],
    ['$batch/01/batch/demo', '00', 'INVALID_BATCH_COUNT', undefined, undefined],
    ['$batch/0/batch/demo', '00', 'INVALID_BATCH_COUNT', undefined, undefined],
    ['$batch/2', '00', 'INVALID_BATCH_TOPIC', undefined, undefined],
    ['$batch/2/', '00', 'INVALID_BATCH_TOPIC', undefined, undefined],
    ['$batch', '00', 'INVALID_BATCH_TOPIC', undefined, undefined],
    ['$batch/2/$SYS/demo', '00', 'INVALID_BATCH_TOPIC', undefined, undefined],
    ['$batch/1/a+b', '00', 'INVALID_BATCH_TOPIC', undefined, undefined],
    ['$batch/1/a#b', '00', 'INVALID_BATCH_TOPIC', undefined, undefined],
    ['$batch/1/a\0b', '00', 'INVALID_BATCH_TOPIC', undefined, undefined],
  ])('decodes %s', (topic, hex, error, logicalTopic?, count?) => {
    const result = decodeBatch({ topic: topic as string, payload: Buffer.from(hex as string, 'hex'), qos: 1 }, 4)
    expect(result?.error).toBe(error)
    if (error) expect(result?.items).toBeUndefined()
    else expect(result).toMatchObject({ logicalTopic, count })
  })

  it('keeps slashes in topic names', () => {
    expect(buildTopicCarrier(2, '/a//b/')).toBe('$batch/2//a//b/')
    expect(parseTopicCarrier('$batch/2//a//b/')).toEqual({ countText: '2', logicalTopic: '/a//b/' })
  })

  it('rejects topics above the UTF-8 byte limit', () => {
    expect(() => buildTopicCarrier(1, 'é'.repeat(32768))).toThrow('INVALID_BATCH_TOPIC')
  })

  it('rejects unpaired surrogates in topics', () => {
    expect(() => buildTopicCarrier(1, '\ud800')).toThrow('INVALID_BATCH_TOPIC')
  })

  it('checks $batch topic metadata before its item count', () => {
    const packet = property('1', '00')
    packet.topic = '$batch/01/demo'
    expect(decodeBatch(packet, 5)?.error).toBe('INVALID_BATCH_METADATA')
    packet.properties = undefined
    packet.retain = true
    expect(decodeBatch(packet, 4)?.error).toBe('INVALID_BATCH_METADATA')
  })

  it.each(['', '0', '-1', '+1', '1 ', ' 1', '1\n', '１', '١', '10000000000000000000000'])(
    'rejects count %j',
    (count) => {
      expect(() => parseBatchCount(count)).toThrow('INVALID_BATCH_COUNT')
    },
  )

  it.each([false, 0, undefined])('accepts PFI %p', (payloadFormatIndicator) => {
    const packet = property('1', '00')
    packet.properties!.payloadFormatIndicator = payloadFormatIndicator
    expect(decodeBatch(packet, 5)?.items).toHaveLength(1)
  })

  it('checks QoS and batch metadata before payload limits', () => {
    const packet = property('01', '00', 'unknown')
    packet.qos = 2
    expect(decodeBatch(packet, 5)?.error).toBe('UNSUPPORTED_BATCH_QOS')
    packet.qos = 1
    delete packet.properties!.userProperties!['batch-size']
    expect(decodeBatch(packet, 5)?.error).toBe('INVALID_BATCH_MARKERS')
    packet.properties!.userProperties!['batch-size'] = '01'
    expect(decodeBatch(packet, 5)?.error).toBe('UNSUPPORTED_BATCH_FORMAT')
    packet.properties!.userProperties!['batch-format'] = 'v1'
    packet.properties!.payloadFormatIndicator = true
    expect(decodeBatch(packet, 5)?.error).toBe('INVALID_BATCH_METADATA')
    packet.properties!.payloadFormatIndicator = false
    expect(decodeBatch(packet, 5)?.error).toBe('INVALID_BATCH_COUNT')
    packet.properties!.userProperties!['batch-size'] = '1'
    expect(decodeBatch(packet, 5, { ...large, maxBytes: 0 })?.error).toBe('BATCH_LIMIT_EXCEEDED')
  })

  it('ignores MQTT 5 packets without batch markers', () => {
    expect(decodeBatch({ ...property('1', '00'), properties: undefined }, 5)).toBeUndefined()
  })

  it('rejects duplicate format markers', () => {
    expect(decodeBatch(property('1', '00', ['v1', 'v1']), 5)?.error).toBe('INVALID_BATCH_MARKERS')
  })

  it('treats marker names as case sensitive', () => {
    const packet = property('1', '00')
    packet.properties = { userProperties: { 'Batch-format': 'v1', 'Batch-size': '1' } }
    expect(decodeBatch(packet, 5)).toBeUndefined()
  })

  it('ignores property markers in MQTT 3.1.1', () => {
    expect(decodeBatch(property('1', '00'), 4)).toBeUndefined()
  })

  it('keeps item order, spaces, empty items and binary bytes', () => {
    const payload = encodeBatchPayload([Buffer.from(' A '), Buffer.alloc(0), Buffer.from([0xff])])
    const decoded = decodeBatch(property('3', payload), 5)!
    expect(decoded.items).toEqual([Buffer.from(' A '), Buffer.alloc(0), Buffer.from([0xff])])
  })

  it('rejects an item that exceeds the payload limit with its prefix', () => {
    expect(() => encodeBatchPayload([Buffer.alloc(65534)])).toThrow('BATCH_LIMIT_EXCEEDED')
  })

  it('rejects an empty batch', () => {
    expect(() => encodeBatchPayload([], large)).toThrow('INVALID_BATCH_COUNT')
  })
})

const hex5 =
  '32 42 00 0A 62 61 74 63 68 2F 64 65 6D 6F 00 01 23 26 00 0C 62 61 74 63 68 2D 66 6F 72 6D 61 74 00 02 76 31 26 00 0A 62 61 74 63 68 2D 73 69 7A 65 00 01 32 04 4D 73 67 31 0A 4C 6F 6E 67 65 72 4D 73 67 32'

const hex4 =
  '32 27 00 13 24 62 61 74 63 68 2F 32 2F 62 61 74 63 68 2F 64 65 6D 6F 00 01 04 4D 73 67 31 0A 4C 6F 6E 67 65 72 4D 73 67 32'

const fromHex = (hex: string) => Buffer.from(hex.replace(/\s/g, ''), 'hex')

const wire = (packet: BatchPacket, version: number) =>
  generate(
    {
      cmd: 'publish',
      dup: false,
      retain: false,
      ...packet,
      qos: packet.qos as 0 | 1 | 2,
      messageId: 1,
    } as IPublishPacket,
    { protocolVersion: version },
  )

const parsed = (bytes: Buffer, version: number) => {
  let packet: IPublishPacket | undefined
  const packets = parser({ protocolVersion: version })
  packets.on('packet', (value) => {
    if (value.cmd === 'publish') packet = value
  })
  packets.parse(bytes)
  return packet as BatchPacket
}

describe('exact batch packets', () => {
  const base5 = property('2', encodeBatchPayload([Buffer.from('Msg1'), Buffer.from('LongerMsg2')]))
  const base4 = { ...base5, topic: '$batch/2/batch/demo', properties: undefined }
  it.each([
    [5, base5, fromHex(hex5), undefined],
    [4, base4, fromHex(hex4), undefined],
    [
      5,
      { ...base5, qos: 0 },
      Buffer.concat([fromHex('3040'), fromHex(hex5).subarray(2, 14), fromHex(hex5).subarray(16)]),
      undefined,
    ],
    [
      4,
      { ...base4, qos: 0 },
      Buffer.concat([fromHex('3025'), fromHex(hex4).subarray(2, 23), fromHex(hex4).subarray(25)]),
      undefined,
    ],
    [
      5,
      { ...base5, qos: 2, retain: true },
      Buffer.concat([fromHex('3542'), fromHex(hex5).subarray(2)]),
      'UNSUPPORTED_BATCH_QOS',
    ],
    [4, { ...base4, qos: 2 }, Buffer.concat([fromHex('3427'), fromHex(hex4).subarray(2)]), 'UNSUPPORTED_BATCH_QOS'],
    [
      5,
      { ...base4, qos: 2 },
      Buffer.concat([fromHex('3428'), fromHex(hex4).subarray(2, 25), fromHex('00'), fromHex(hex4).subarray(25)]),
      'UNSUPPORTED_BATCH_QOS',
    ],
  ] as [number, BatchPacket, Buffer, string | undefined][])(
    'matches golden packet #%# (%i)',
    (version, packet, expected, error) => {
      const generated = wire(packet, version)
      expect(generated).toEqual(expected)
      expect(calculatePublishSize(packet, version)).toBe(expected.length)
      const result = decodeBatch(parsed(generated, version), version)
      expect(result?.error).toBe(error)
      if (error) expect(result?.items).toBeUndefined()
      else expect(result?.items?.map((item) => item.toString())).toEqual(['Msg1', 'LongerMsg2'])
    },
  )
  it('accepts either property order', () => {
    const packet = { ...base5, properties: { userProperties: { 'batch-size': '2', 'batch-format': 'v1' } } }
    expect(decodeBatch(parsed(wire(packet, 5), 5), 5)?.items).toHaveLength(2)
  })
})

describe('PUBLISH size against mqtt-packet.generate', () => {
  const properties: PublishProperties[] = [
    {},
    { payloadFormatIndicator: false },
    { messageExpiryInterval: 123 },
    { topicAlias: 1 },
    { responseTopic: 'reply/测试' },
    { correlationData: 'é-測試' },
    { correlationData: Buffer.from([0, 255]) },
    { subscriptionIdentifier: 127 },
    { subscriptionIdentifier: 128 },
    { subscriptionIdentifier: 16384 },
    { contentType: 'application/octet-stream' },
    { userProperties: { hello: 'world', key: ['one', 'two', 'é'] } },
    { userProperties: { a: 'x'.repeat(110) } },
    { userProperties: { a: 'x'.repeat(16380) } },
  ]
  it.each(properties)('counts bytes for PUBLISH property %#', (properties) => {
    const packet = { ...property('1', '00'), properties }
    expect(calculatePublishSize(packet, 5)).toBe(wire(packet, 5).length)
  })

  it.each([0, 1, 2] as const)('counts all property bytes at QoS %i', (qos) => {
    const merged = Object.assign({}, ...properties.slice(1, 12))
    const packet = { ...property('1', '00'), qos, properties: merged }
    expect(calculatePublishSize(packet, 5)).toBe(wire(packet, 5).length)
  })

  it.each([4, 5])('counts VBI and Topic Alias bytes in MQTT version %i', (version) => {
    for (const size of [0, 99, 100, 127, 128, 16370, 16384, 2097152]) {
      for (const topic of ['', '测试/topic']) {
        const packet: BatchPacket = { topic, payload: Buffer.alloc(size), qos: 1, properties: { topicAlias: 1 } }
        expect(calculatePublishSize(packet, version)).toBe(wire(packet, version).length)
      }
    }
  })
})

describe('batch-publish=v1 replies', () => {
  it.each([undefined, 'unknown', ['v1', 'v1'], ['v1', 'unknown']])(
    'rejects missing, wrong or repeated broker replies %p',
    (value) => {
      const userProperties = value === undefined ? undefined : { 'batch-publish': value }
      const check = createBatchSelectionCheck({ 'batch-publish': 'v1' })
      expect(check({ properties: { userProperties } })).toBe(false)
    },
  )

  const selected = { properties: { userProperties: { 'batch-publish': 'v1' } } }

  it('requires a single batch-publish=v1 offer', () => {
    expect(createBatchSelectionCheck()(selected)).toBe(false)
    expect(createBatchSelectionCheck({ 'batch-publish': ['v1', 'unknown'] })(selected)).toBe(false)
  })

  it('rejects session resume without batch-publish=v1', () => {
    const check = createBatchSelectionCheck({ 'batch-publish': 'v1' }, true)
    expect(check(selected)).toBe(true)
    expect(() => check({ sessionPresent: true })).toThrow('Broker did not confirm batch-publish=v1 on session resume.')
  })

  it('requires batch-publish=v1 on each new session', () => {
    const check = createBatchSelectionCheck({ 'batch-publish': 'v1' }, true)
    check(selected)
    expect(() => check({ sessionPresent: false })).toThrow('Broker did not return batch-publish=v1 exactly once.')
  })

  it('clears an optional pin when a new session starts without selection', () => {
    const check = createBatchSelectionCheck({ 'batch-publish': 'v1' })
    check(selected)
    expect(check({ sessionPresent: false })).toBe(false)
    expect(check({ sessionPresent: true })).toBe(false)
  })

  it('accepts session resume before any batch-publish=v1 reply', () => {
    const unpinned = createBatchSelectionCheck()
    expect(unpinned({ sessionPresent: true })).toBe(false)
  })
})
