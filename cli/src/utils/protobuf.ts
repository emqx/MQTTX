import type * as Protobuf from 'protobufjs'
import logWrapper from './logWrapper'
import { transformPBJSError } from './protobufErrors'

// A failed require leaves this unset so the original loader error can propagate.
let protobuf: typeof Protobuf
const schemaCache = new Map<string, Protobuf.Root>()

function getMessageType(path: string, name: string): Protobuf.Type {
  let root = schemaCache.get(path)
  if (!root) {
    protobuf ??= require('protobufjs')
    root = protobuf.loadSync(path)
    schemaCache.set(path, root)
  }
  return root.lookupType(name)
}

export const serializeProtobufToBuffer = (
  raw: string | Buffer,
  protobufPath: string,
  protobufMessageName: string,
): Buffer => {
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
    if (!protobuf) throw error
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
    if (!protobuf) throw error
    let err = transformPBJSError(error as Error)
    logWrapper.fail(err.message.split('\n')[0])
    process.exit(1)
  }
}
