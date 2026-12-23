const typeNull = 'TYPE_NULL'
const typeUndefined = 'TYPE_UNDEFINED'
const emptyString = 'EMPTY_STRING'
const emptyArray = 'EMPTY_ARRAY'
const emptyObject = 'EMPTY_OBJECT'

const specialDataTypes = [typeNull, typeUndefined, emptyString, emptyArray, emptyObject]

// properties with string values may be 'number'
const stringProps = [
  'clientId',
  'name',
  'mqttVersion',
  'password',
  'topic',
  'username',
  'lastWillPayload',
  'lastWillTopic',
  'contentType',
  'host',
  'path',
  'ca',
  'cert',
  'key',
  'payload',
  'alias',
  'responseTopic',
  'correlationData',
  'authenticationMethod',
  'authenticationData',
]

// Text that cannot be null. Desktop v1.12.1 to v1.14.0 exported it as an empty XML element.
const requiredStringProps = [
  'username',
  'password',
  'path',
  'certType',
  'ca',
  'cert',
  'key',
  'payload',
  'lastWillTopic',
  'lastWillPayload',
]

/** `JSON.stringify` replacer that marks the values an XML element cannot tell apart when it is empty. */
const markSpecialDataTypes = (_key: string, value: unknown) => {
  if (value === null) return typeNull
  if (value === '') return emptyString
  if (typeof value !== 'object') return value
  if (Array.isArray(value)) return value.length ? value : emptyArray
  return Object.values(value as Record<string, unknown>).some((item) => item !== undefined) ? value : emptyObject
}

const recoverSpecialDataTypes = (value: string) => {
  switch (value) {
    case typeNull:
      return null
    case typeUndefined:
      return undefined
    case emptyString:
      return ''
    case emptyArray:
      return []
    case emptyObject:
      return {}
    default:
      return value
  }
}

const recoverSpecialDataTypesFromString = (jsonString: string) => {
  return jsonString
    .replace(new RegExp(`"${typeNull}"`, 'g'), 'null')
    .replace(new RegExp(`"${typeUndefined}"`, 'g'), 'undefined')
    .replace(new RegExp(`"${emptyString}"`, 'g'), '""')
    .replace(new RegExp(`"${emptyArray}"`, 'g'), '[]')
    .replace(new RegExp(`"${emptyObject}"`, 'g'), '{}')
}

const recoverXMLText = (key: string, text: string, isUserProperty: boolean) => {
  if (specialDataTypes.includes(text)) return recoverSpecialDataTypes(text)
  if (isUserProperty || stringProps.includes(key)) return text
  const lowerText = text.toLowerCase()
  if (lowerText === 'true' || lowerText === 'false') return lowerText === 'true'
  // Keep the trailing zero of values such as a version number.
  if (/(\d+\.(\d+)?0)/.test(text)) return text
  const numValue = Number(text)
  return isNaN(numValue) ? text : numValue
}

const recoverEmptyXMLElement = (key: string) => {
  if (key === 'messages' || key === 'subscriptions') return []
  if (key === 'properties' || key === 'userProperties') return {}
  return requiredStringProps.includes(key) ? '' : null
}

/** Recover the exported value of an element parsed by xml-js in compact mode. */
const recoverXMLElement = (key: string, element: any, isUserProperty = false): any => {
  if (Array.isArray(element)) return element.map((item) => recoverXMLElement(key, item, isUserProperty))
  // Comments split the text of an element into several parts.
  if ('_text' in element) return recoverXMLText(key, [].concat(element._text).join(''), isUserProperty)
  const children = Object.keys(element)
  if (!children.length) return isUserProperty ? '' : recoverEmptyXMLElement(key)
  return Object.fromEntries(
    children.map((child) => [child, recoverXMLElement(child, element[child], key === 'userProperties')]),
  )
}

export {
  typeNull,
  typeUndefined,
  emptyString,
  emptyArray,
  emptyObject,
  specialDataTypes,
  stringProps,
  markSpecialDataTypes,
  recoverSpecialDataTypes,
  recoverSpecialDataTypesFromString,
  recoverXMLElement,
}
