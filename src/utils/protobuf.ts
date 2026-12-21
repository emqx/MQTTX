import protobuf from 'protobufjs'
import { convertObject } from './schemaUtils'
import { transformPBJSError } from './protobufErrors'

const messageTypes = new Map<string, Map<string, protobuf.Type>>()

const getMessageType = (schema: string, name: string): protobuf.Type => {
  const typesByName = messageTypes.get(schema) ?? new Map<string, protobuf.Type>()
  let type = typesByName.get(name)
  if (!type) {
    type = protobuf.parse(schema, { keepCase: true }).root.lookupType(name)
    typesByName.set(name, type)
  }
  messageTypes.delete(schema)
  messageTypes.set(schema, typesByName)
  if (messageTypes.size > 20) messageTypes.delete(messageTypes.keys().next().value!)
  return type
}

export const printObjectAsString = (obj: any, indent = 2) => {
  const indentation = ' '.repeat(indent)
  let str = `{\n`
  const keys = Object.keys(obj)
  try {
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]
      const value = obj[key]
      str += `${indentation}  ${key}: `
      if (typeof value === 'object' && value !== null) {
        str += `${printObjectAsString(value, indent + 2)}`
      } else {
        str += `${JSON.stringify(value)}`
      }
      if (i < keys.length - 1) {
        str += `,`
      }
      str += `\n`
    }
  } catch (error) {
    throw new TypeError((error as Error).toString())
  }
  str += `${' '.repeat(Math.max(0, indent - 2))}}`
  return str
}

export const checkProtobufInput = (proto: string, input: string, name: string, format?: PayloadType): string => {
  try {
    const Message = getMessageType(proto, name)
    const content = JSON.parse(convertObject(input, format))
    const validationResult = Message.verify(content)
    if (validationResult) {
      throw new Error('Message Test Error: ' + validationResult)
    } else {
      const result = deserializeBufferToProtobuf(
        Buffer.from(Message.encode(Message.create(content)).finish()),
        proto,
        name,
      )
      if (!result) {
        return ''
      }
      return result.toString()
    }
  } catch (error) {
    throw new Error('Message Test Failed: ' + error)
  }
}

export const serializeProtobufToBuffer = (
  raw: string,
  proto: string,
  protobufMessageName: string,
  format?: PayloadType,
): Buffer => {
  let rawData = ''
  try {
    rawData = convertObject(raw, format)
  } catch (error) {
    throw new TypeError(`Message format type error : ${(error as Error).message.split('\n')[0]}`)
  }

  let bufferMessage = Buffer.from(rawData)
  try {
    const Message = getMessageType(proto, protobufMessageName)
    const err = Message.verify(JSON.parse(rawData))
    if (err) {
      throw new SyntaxError(`Message serialization error: ${err}`)
    }
    const data = Message.create(JSON.parse(rawData))
    const serializedMessage = Message.encode(data).finish()
    bufferMessage = Buffer.from(serializedMessage)
    return bufferMessage
  } catch (error) {
    throw new SyntaxError(`Message serialization error: ${(error as Error).message.split('\n')[0]}`)
  }
}

export const deserializeBufferToProtobuf = (
  payload: Buffer,
  proto: string,
  protobufMessageName: string,
  to?: PayloadType,
): Buffer | string => {
  try {
    const Message = getMessageType(proto, protobufMessageName)
    const MessageData = Message.decode(Buffer.from(payload))
    const err = Message.verify(MessageData)
    if (err) {
      throw new SyntaxError(`Message deserialization error: ${err}`)
    }
    if (to) {
      return Buffer.from(JSON.stringify(MessageData.toJSON()))
    }
    // return MessageData
    return protobufMessageName + ' ' + printObjectAsString(MessageData)
  } catch (error) {
    const err = transformPBJSError(error as Error)
    throw new SyntaxError(err.message.split('\n')[0])
  }
}
