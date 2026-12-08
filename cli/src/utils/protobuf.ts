import type * as Protobuf from 'protobufjs'
import logWrapper from './logWrapper'
import { transformPBJSError } from './protobufErrors'

let protobuf: typeof Protobuf
const schemaCache = new Map<string, { root: Protobuf.Root; types: Map<string, Protobuf.Type> }>()

function getMessageType(path: string, name: string): Protobuf.Type {
  let schema = schemaCache.get(path)
  if (!schema) {
    schema = { root: protobuf.loadSync(path), types: new Map() }
    schemaCache.set(path, schema)
  }
  let type = schema.types.get(name)
  if (!type) {
    type = schema.root.lookupType(name)
    schema.types.set(name, type)
  }
  return type
}

export const serializeProtobufToBuffer = (
  raw: string | Buffer,
  protobufPath: string,
  protobufMessageName: string,
): Buffer => {
  protobuf ??= require('protobufjs')
  let rawData = raw.toString('utf-8')
  let bufferMessage = Buffer.from(rawData)
  try {
    const Message = getMessageType(protobufPath, protobufMessageName)
    const err = Message.verify(JSON.parse(rawData))
    if (err) {
      logWrapper.fail(`Message serialization error: ${err}`)
      process.exit(1)
    }
    const data = Message.create(JSON.parse(rawData))
    const serializedMessage = Message.encode(data).finish()
    bufferMessage = Buffer.from(serializedMessage)
  } catch (error: unknown) {
    logWrapper.fail(`Message serialization error: ${(error as Error).message.split('\n')[0]}`)
    process.exit(1)
  }
  return bufferMessage
}

export const deserializeBufferToProtobuf = (
  payload: Buffer,
  protobufPath: string,
  protobufMessageName: string,
  needFormat: FormatType | undefined,
): string | Buffer => {
  protobuf ??= require('protobufjs')
  try {
    const Message = getMessageType(protobufPath, protobufMessageName)
    const MessageData = Message.decode(payload)
    const err = Message.verify(MessageData)
    if (err) {
      logWrapper.fail(`Message deserialization error: ${err}`)
      process.exit(1)
    }
    if (needFormat) {
      return Buffer.from(JSON.stringify(MessageData.toJSON()))
    }
    return JSON.stringify(MessageData.toJSON())
  } catch (error: unknown) {
    let err = transformPBJSError(error as Error)
    logWrapper.fail(err.message.split('\n')[0])
    process.exit(1)
  }
}
