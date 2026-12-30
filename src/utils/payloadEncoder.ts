import cbor from 'cbor'
import { pack, unpack } from 'msgpackr'
import validFormatJson from './validFormatJson'
import { decodeSparkplug, encodeSparkplug } from '../../cli/src/shared/sparkplug'
import { jsonStringify } from './jsonUtils'

export const willPayloadTypeOptions: PayloadType[] = ['Plaintext', 'JSON', 'Base64', 'Hex', 'CBOR', 'MsgPack']
export const payloadTypeOptions: PayloadType[] = [...willPayloadTypeOptions, 'Sparkplug B']

export const batchPayloadTypeOptions: PayloadType[] = ['Plaintext', 'Hex', 'Base64', 'JSON']

/**
 * Editor language for a payload type. Binary formats are written as JSON.
 */
export const payloadTypeToEditorLang = (type: PayloadType): string => {
  switch (type) {
    case 'JSON':
    case 'CBOR':
    case 'MsgPack':
    case 'Sparkplug B':
      return 'json'
    default:
      return 'plaintext'
  }
}

/**
 * Encode editor text into the payload to send.
 * `Plaintext` and `JSON` stay strings; other types become a Buffer.
 * Throws if the text is not valid for the type.
 */
export const encodePayloadByType = (value: string, type: PayloadType = 'Plaintext'): Buffer | string => {
  switch (type) {
    case 'Base64':
      return Buffer.from(value, 'base64')
    case 'Hex':
      return Buffer.from(value.replace(/\s/g, ''), 'hex')
    case 'JSON':
      validFormatJson(value)
      return value
    case 'CBOR':
      return cbor.encodeOne(JSON.parse(value))
    case 'MsgPack':
      return pack(JSON.parse(value))
    case 'Sparkplug B':
      return encodeSparkplug(value)
    default:
      return value
  }
}

export const decodePayloadByType = (value: Buffer, type: PayloadType = 'Plaintext'): string => {
  switch (type) {
    case 'Base64':
      return value.toString('base64')
    case 'Hex':
      return value.toString('hex').replace(/(.{4})/g, '$1 ')
    case 'JSON':
      return validFormatJson(value.toString()) || value.toString()
    case 'CBOR':
      return jsonStringify(cbor.decodeFirstSync(value), null, 2)
    case 'MsgPack':
      return jsonStringify(unpack(value), null, 2)
    case 'Sparkplug B':
      return decodeSparkplug(value)
    default:
      return value.toString()
  }
}

/**
 * Check that a payload is valid for the given type.
 * Base64 and Hex are checked by hand because `Buffer.from` ignores bad characters.
 *
 * @returns `undefined` if valid, otherwise the error reason.
 */
export const validatePayloadByType = (value: string, type: PayloadType = 'Plaintext'): string | undefined => {
  if (!value) {
    return undefined
  }
  switch (type) {
    case 'Base64': {
      const normalized = value.replace(/\s/g, '')
      if (normalized.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(normalized)) {
        return 'Invalid Base64 string'
      }
      return undefined
    }
    case 'Hex': {
      const normalized = value.replace(/\s/g, '')
      if (normalized.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(normalized)) {
        return 'Invalid Hex string'
      }
      return undefined
    }
    default:
      try {
        encodePayloadByType(value, type)
        return undefined
      } catch (error) {
        return (error as Error).message
      }
  }
}
