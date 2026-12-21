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
