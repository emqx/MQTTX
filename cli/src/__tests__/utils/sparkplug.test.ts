import { decodeSparkplug, encodeSparkplug } from '../../shared/sparkplug'
import convertPayload from '../../utils/convertPayload'

describe('Sparkplug B', () => {
  it('decodes a timestamp, UInt64 alias and signed Int64 without losing precision', () => {
    const wire = Buffer.from('0880d095ffbc31121810ffffffffffffffffff0120045880808080808080808001', 'hex')
    const json = convertPayload(wire, 'sparkplug').toString()
    expect(json).toContain('"timestamp": 1700000000000')
    expect(json).toContain('"alias": 18446744073709551615')
    expect(json).toContain('"long_value": -9223372036854775808')
    expect(convertPayload(json, 'sparkplug', 'encode')).toEqual(wire)
  })

  it('keeps UInt64 digits when a Double requires the decimal parser', () => {
    const data = '{"timestamp":18446744073709551615,"metrics":[{"datatype":10,"double_value":0.12345678901234568}]}'
    const result = decodeSparkplug(encodeSparkplug(data))
    expect(result).toContain('"timestamp": 18446744073709551615')
    expect(result).toContain('"double_value": 0.12345678901234568')
  })

  it('preserves aliases, optional fields, arrays and nested values', () => {
    const data = {
      seq: 0,
      metrics: [
        { alias: 1, int_value: 0 },
        { datatype: 123, string_value: 'unknown' },
        { datatype: 11, boolean_value: false },
        { datatype: 30, bytes_value: 'AACAPwAAAEA=' },
        { datatype: 17, bytes_value: 'AQL/' },
        { datatype: 9, is_null: true },
        { datatype: 19, template_value: { metrics: [{ datatype: 1, int_value: -128 }] } },
        {
          datatype: 16,
          dataset_value: { num_of_columns: 1, types: [9], columns: ['a'], rows: [{ elements: [{ float_value: 0 }] }] },
        },
      ],
    }
    const decoded = decodeSparkplug(encodeSparkplug(JSON.stringify(data)))
    expect(JSON.parse(decoded)).toEqual(data)
  })

  it('interprets the same wire integer by column type in every DataSet row', () => {
    const wire = Buffer.from(
      '123820108a01330802120474656d701205636f756e741803180722100a0608e9ffffff0f0a0608e9ffffff0f220c0a0608ffffffff0f0a020800',
      'hex',
    )
    const json = decodeSparkplug(wire)
    const data = JSON.parse(json).metrics[0].dataset_value
    expect(data.types).toEqual([3, 7])
    expect(data.rows).toEqual([
      { elements: [{ int_value: -23 }, { int_value: 4294967273 }] },
      { elements: [{ int_value: -1 }, { int_value: 0 }] },
    ])
    expect(encodeSparkplug(json)).toEqual(wire)
  })

  it('validates each DataSet cell even when rows precede types in the input', () => {
    const dataset_value = { rows: [{ elements: [{ boolean_value: false }] }], types: [3] }
    const input = JSON.stringify({ metrics: [{ datatype: 16, dataset_value }] })
    expect(() => encodeSparkplug(input)).toThrow(
      'metrics[0].dataset_value.rows[0].elements[0].boolean_value: expected int_value',
    )
  })

  it('shows the original out-of-range UInt8 value but rejects it on publish', () => {
    const json = decodeSparkplug(Buffer.from('12052005508002', 'hex'))
    expect(JSON.parse(json).metrics[0].int_value).toBe(256)
    expect(() => encodeSparkplug(json)).toThrow('metrics[0].int_value: integer out of range')
  })

  it.each([
    ['{"temperature":23}', 'temperature'],
    ['{"seq":"18446744073709551616"}', 'seq'],
    ['{"metrics":[{"datatype":1,"int_value":128}]}', 'metrics[0].int_value'],
    ['{"metrics":[{"datatype":9,"float_value":"bad"}]}', 'metrics[0].float_value'],
    ['{"metrics":[{"datatype":30,"bytes_value":"AQ=="}]}', 'array byte length'],
    ['{"body":"??"}', 'Base64'],
    ['{"metrics":[{"int_value":1,"long_value":2}]}', 'multiple value fields'],
  ])('rejects %s before protobuf conversion', (json, error) => {
    expect(() => encodeSparkplug(json)).toThrow(error)
  })
  it('rejects truncated messages independently of the next message', () => {
    expect(() => decodeSparkplug(Buffer.from('120520', 'hex'))).toThrow()
    expect(JSON.parse(decodeSparkplug(Buffer.from('1800', 'hex')))).toEqual({ seq: 0 })
  })
})
