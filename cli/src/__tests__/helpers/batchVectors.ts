export const large = { maxItems: 65535, maxBytes: 268435455 }
export const largeItem = Buffer.concat([Buffer.from('808004', 'hex'), Buffer.alloc(65536, 0x41)])
export const emptyItems = Buffer.alloc(65535)
export const vectors: {
  name: string
  count: string | string[]
  payload: string | Buffer
  limits?: typeof large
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

// Item length and its minimal VBI prefix.
export const vbiLengths: [number, string][] = [
  [0, '00'],
  [127, '7f'],
  [128, '8001'],
  [16383, 'ff7f'],
  [16384, '808001'],
  [65536, '808004'],
  [2097151, 'ffff7f'],
  [2097152, '80808001'],
]

// Topic, payload, error, logical topic, count.
export const topicCases: [string, string, string | undefined, string | undefined, number | undefined][] = [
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
]

// Complete PUBLISH packets for MQTT 5.0 and 3.1.1.
export const hex5 =
  '32 42 00 0A 62 61 74 63 68 2F 64 65 6D 6F 00 01 23 26 00 0C 62 61 74 63 68 2D 66 6F 72 6D 61 74 00 02 76 31 26 00 0A 62 61 74 63 68 2D 73 69 7A 65 00 01 32 04 4D 73 67 31 0A 4C 6F 6E 67 65 72 4D 73 67 32'
export const hex4 =
  '32 27 00 13 24 62 61 74 63 68 2F 32 2F 62 61 74 63 68 2F 64 65 6D 6F 00 01 04 4D 73 67 31 0A 4C 6F 6E 67 65 72 4D 73 67 32'
