import protobuf from 'protobufjs'
import { jsonParse, jsonStringify } from '../../utils/jsonUtils'
import schema from './schema'

let payload: protobuf.Type
function payloadType() {
  if (!payload) {
    const root = protobuf.parse(schema, { keepCase: true }).root.resolveAll()
    payload = root.lookupType('org.eclipse.tahu.protobuf.Payload')
  }
  return payload
}

// Sparkplug stores signed and unsigned integers in the same unsigned protobuf fields.
const integerWidths: Record<number, number> = { 1: 8, 2: 16, 3: 32, 4: 64, 5: 8, 6: 16, 7: 32, 8: 64 }
const arrayWidths: Record<number, number> = {
  22: 1,
  23: 2,
  24: 4,
  25: 8,
  26: 1,
  27: 2,
  28: 4,
  29: 8,
  30: 4,
  31: 8,
  34: 8,
}

function valueField(type: number): string | undefined {
  if (type >= 22 && type <= 34) return 'bytes_value'
  switch (type) {
    case 1:
    case 2:
    case 3:
    case 5:
    case 6:
    case 7:
      return 'int_value'
    case 4:
    case 8:
    case 13:
      return 'long_value'
    case 9:
      return 'float_value'
    case 10:
      return 'double_value'
    case 11:
      return 'boolean_value'
    case 12:
    case 14:
    case 15:
      return 'string_value'
    case 16:
      return 'dataset_value'
    case 17:
    case 18:
      return 'bytes_value'
    case 19:
      return 'template_value'
    case 20:
      return 'propertyset_value'
    case 21:
      return 'propertysets_value'
  }
}

function integer(value: unknown, path: string, bits: number, datatype: number, encode: boolean) {
  if (
    !(typeof value === 'number' && Number.isSafeInteger(value)) &&
    typeof value !== 'bigint' &&
    !(typeof value === 'string' && /^-?\d+$/.test(value))
  ) {
    throw new Error(path + ': expected an integer')
  }
  const n = BigInt(value)
  const width = integerWidths[datatype] || bits
  const signed = datatype >= 1 && datatype <= 4
  if (!encode) {
    // Preserve out-of-range unsigned values for inspection instead of wrapping them.
    const decoded = signed ? BigInt.asIntN(width, n) : n
    return bits === 32 ? Number(decoded) : decoded
  }
  const inRange = signed ? BigInt.asIntN(width, n) === n : BigInt.asUintN(width, n) === n
  if (!inRange) throw new Error(path + ': integer out of range')
  const wire = BigInt.asUintN(bits, n)
  return bits === 64 ? wire.toString() : Number(wire)
}

function convertScalar(
  value: unknown,
  location: string,
  field: protobuf.Field,
  datatype: number,
  encode: boolean,
): unknown {
  // jsonParse returns BigNumber for long numeric tokens when the input also contains a long decimal.
  const floating = field.type === 'float' || field.type === 'double'
  if (
    encode &&
    (floating || field.type === 'uint64') &&
    typeof value === 'object' &&
    value !== null &&
    'toFixed' in value &&
    typeof value.toFixed === 'function'
  ) {
    value = floating ? Number(value) : String(value)
  }
  if (field.type === 'uint64' || field.type === 'uint32') {
    if ((field.name === 'datatype' || field.name === 'types') && typeof value !== 'number')
      throw new Error(location + ': expected a numeric datatype')
    return integer(value, location, field.type === 'uint64' ? 64 : 32, field.partOf ? datatype : 0, encode)
  }
  if (!encode) return value
  if (field.type === 'bytes') {
    if (typeof value !== 'string' || Buffer.from(value, 'base64').toString('base64') !== value) {
      throw new Error(location + ': invalid Base64')
    }
    const width = arrayWidths[datatype]
    if (width && Buffer.byteLength(value, 'base64') % width) {
      throw new Error(location + ': invalid array byte length')
    }
  } else if (floating) {
    if (typeof value === 'bigint') value = Number(value)
    if (typeof value !== 'number' || !Number.isFinite(field.type === 'float' ? Math.fround(value) : value)) {
      throw new Error(location + ': expected a finite number')
    }
  } else if (typeof value !== (field.type === 'bool' ? 'boolean' : 'string')) {
    throw new Error(location + ': expected ' + field.type)
  }
  return value
}

// Walk only fields present in the message, including nested Template metrics.
// Validate before fromObject, which otherwise drops unknown keys and coerces bad input.
function convert(
  obj: unknown,
  type: protobuf.Type,
  encode: boolean,
  path = '',
  columnTypes?: readonly unknown[],
  columnIndex?: number,
): void {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new Error((path || 'Payload') + ': expected an object')
  }
  const record = obj as Record<string, unknown>
  // DataSet cells have no local type. Each row uses the same ordered list of column types.
  const columns = type.name === 'DataSet' && Array.isArray(record.types) ? record.types : columnTypes
  let code = type.name === 'Metric' ? record.datatype : record.type
  if (columnIndex !== undefined) code = columns?.[columnIndex]
  const datatype = typeof code === 'number' ? code : 0
  const expected = valueField(datatype)
  let hasValue = false
  for (const [key, raw] of Object.entries(record)) {
    const name = path ? path + '.' + key : key
    const field = type.fields[key]
    if (!(field instanceof protobuf.Field)) throw new Error(name + ': unknown field')
    if (encode && field.partOf) {
      if (hasValue) throw new Error(name + ': multiple value fields')
      if (expected && expected !== key) throw new Error(name + ': expected ' + expected + ' for datatype ' + datatype)
      hasValue = true
    }
    const convertField = (value: unknown, location: string, index?: number) => {
      if (field.resolvedType instanceof protobuf.Type) {
        convert(value, field.resolvedType, encode, location, columns, key === 'elements' ? index : undefined)
        return value
      }
      return convertScalar(value, location, field, datatype, encode)
    }
    if (field.repeated) {
      if (!Array.isArray(raw)) throw new Error(name + ': expected an array')
      record[key] = raw.map((item, i) => convertField(item, name + '[' + i + ']', i))
    } else record[key] = convertField(raw, name)
  }
}

export function encodeSparkplug(input: string): Buffer {
  const type = payloadType()
  const data = jsonParse(input)
  convert(data, type, true)
  const message = type.fromObject(data)
  const error = type.verify(message)
  if (error) throw new Error(error)
  return Buffer.from(type.encode(message).finish())
}

export function decodeSparkplug(input: Buffer): string {
  const type = payloadType()
  const data = type.decode(input).toJSON()
  convert(data, type, false)
  return jsonStringify(data, null, 2)
}
