import { jsonParse, jsonStringify } from './jsonUtils'

// json-bigint also preserves long decimal/exponent tokens, not just large integers.
const longNumber = /-?\d[\d.eE+-]{14,}/
const legacyEscapes =
  /[\u007f-\u009f\u00ad\u0600-\u0604\u070f\u17b4\u17b5\u200c-\u200f\u2028-\u202f\u2060-\u206f\ud800-\udfff\ufeff\ufff0-\uffff]|\\u[dD][89a-fA-F][\da-fA-F]{2}/

const formatWithBigInt = (jsonStrValue: string): string | undefined => {
  const value = jsonParse(jsonStrValue)
  return value ? jsonStringify(value, null, 2) : undefined
}

export default (jsonStrValue: string): string | undefined => {
  if (legacyEscapes.test(jsonStrValue)) {
    try {
      return formatWithBigInt(jsonStrValue)
    } catch {
      // A later duplicate key can discard the escape and allow native formatting.
    }
  }
  if (!longNumber.test(jsonStrValue)) {
    try {
      const value = JSON.parse(jsonStrValue)
      if (!value) return undefined
      const formatted = JSON.stringify(value, null, 2)
      if (!legacyEscapes.test(formatted)) return formatted
    } catch {
      // Retain json-bigint's accepted inputs and error behavior.
    }
  }
  return formatWithBigInt(jsonStrValue)
}
