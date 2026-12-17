import concat from 'concat-stream'
import * as Debug from 'debug'
import * as mqtt from 'mqtt'
import { IClientOptions, IClientPublishOptions } from 'mqtt'
import pump from 'pump'
import { Writable } from 'readable-stream'
import split2 from 'split2'
import convertPayload from '../utils/convertPayload'
import delay from '../utils/delay'
import { fileDataSplitter, splitBatchFile, processPath, readFile } from '../utils/fileUtils'
import logWrapper, {
  basicLog,
  batchLog,
  benchLog,
  Signale,
  signale,
  simulateLog,
  singaleConfig,
} from '../utils/logWrapper'
import { handleLoadOptions, handleSaveOptions } from '../utils/options'
import {
  checkScenarioExists,
  checkTopicExists,
  parseConnectOptions,
  parsePublishOptions,
  validateClientCount,
  validateMaxInflight,
  validateBatchOptions,
} from '../utils/parse'
import { serializeProtobufToBuffer } from '../utils/protobuf'
import { serializeAvroToBuffer } from '../utils/avro'
import { loadSimulator } from '../utils/simulate'
import { triggerExitInfo } from '../utils/exitInfo'
import getBenchClientId from '../utils/getBenchClientId'
import createRateSampler from '../utils/createRateSampler'
import { parsePayloadSize, generateRandomPayload } from '../utils/payloadGenerator'
import { createMqttClient } from '../utils/mqttConnect'
import {
  DEFAULT_MAX_INFLIGHT,
  DEFAULT_MQTT_PUB_MESSAGE,
  MAX_INFLIGHT_LIMIT,
  SIGINT_EXIT_CODE,
  DEFAULT_BATCH_ITEMS,
  DEFAULT_BATCH_LIMITS,
  PROTOCOL_BATCH_LIMITS,
} from '../utils/constants'
import shouldRetryConnectionError from '../utils/shouldRetryConnectionError'
import {
  BatchPacket,
  batchItemSize,
  buildTopicCarrier,
  calculatePublishSize,
  createBatchSelectionCheck,
  decodeBatch,
  encodeBatchPayload,
} from '../utils/batchPublishing'

/**
 * Processes the outgoing message through two potential stages:
 * 1. Format Conversion: If a format is specified, transform the message into that format.
 *    If no format is specified, the message retains its initial state.
 * 2. Protobuf Serialization: If both protobuf path and message name are present,
 *    encapsulate the message into a protobuf format. If these settings are absent,
 *    the message remains unchanged.
 * Flow:
 *   Input Message -> [Format Conversion] -> Schema [Protobuf, Avro] -> Output Message
 * @param {string | Buffer} message - The message to be processed.
 * @param {SchemaOptions} [schemaOptions] - Options for schema-based encoding
 * @param {FormatType} [format] - The format to convert the message to.
 * @returns {Buffer | string} - The processed message.
 */
const processPublishMessage = (
  message: string | Buffer,
  schemaOptions?: SchemaOptions,
  format?: FormatType,
): Buffer | string => {
  const convertMessageFormat = (msg: string | Buffer): string | Buffer => {
    if (!format) {
      return msg
    }
    const bufferMsg = Buffer.isBuffer(msg) ? msg : Buffer.from(msg.toString())
    return convertPayload(bufferMsg, format, 'encode')
  }

  const serializeWithSchema = (msg: string | Buffer): string | Buffer => {
    if (!schemaOptions) return msg

    switch (schemaOptions.type) {
      case 'protobuf':
        return serializeProtobufToBuffer(msg, schemaOptions.protobufPath, schemaOptions.protobufMessageName)

      case 'avro':
        return serializeAvroToBuffer(msg, schemaOptions.avscPath)
    }
  }

  const pipeline = [convertMessageFormat, serializeWithSchema]

  return pipeline.reduce((msg: string | Buffer, transformer) => transformer(msg), message) as Buffer
}

const exitWithPublishError = (client: mqtt.MqttClient, err: Error) => {
  // MQTT.js reports a lost session without a dedicated error code.
  if (err.message.startsWith('Session lost (Session Present 0)')) {
    basicLog.error(new Error(`Publish outcome unknown: ${err.message}`))
  } else {
    basicLog.error(err)
  }
  process.exitCode = 1
  // Do not wait for queued QoS messages or open stdin after a terminal failure.
  client.end(true, {}, () => process.exit(1))
}

interface PublishMessage {
  topic: string
  message: string | Buffer
  schemaOptions?: SchemaOptions
  format?: FormatType
  opts: IClientPublishOptions
}

interface BatchMessage extends PublishMessage {
  message: Buffer
  size: number
}

const makeBatchPacket = (
  options: PublishOptions | BenchPublishOptions,
  payload: Buffer,
  count: number,
  opts: IClientPublishOptions,
): BatchMessage => {
  const batchOpts = { ...opts }
  if (options.mqttVersion === 5) {
    batchOpts.properties = {
      ...opts.properties,
      userProperties: { ...opts.properties?.userProperties, 'batch-format': 'v1', 'batch-size': String(count) },
    }
  }
  const topic = options.mqttVersion === 4 ? buildTopicCarrier(count, options.topic) : options.topic
  return {
    topic,
    message: payload,
    opts: batchOpts,
    size: calculatePublishSize({ ...batchOpts, topic, payload }, options.mqttVersion),
  }
}

const checkBatchPacketSize = (size: number, maximum: number) => {
  if (size > maximum) {
    throw new Error(`Batch packet too large: ${size} bytes, broker Maximum Packet Size is ${maximum}.`)
  }
}

// CONNACK can impose a smaller packet limit than the local batch limits.
// Split only unsent MQTT 5 batches, keeping views of the original framed bytes.
const splitBatch = (packet: BatchMessage, options: PublishOptions, maximum: number): BatchMessage[] => {
  const { topic, message: payload, opts } = packet
  const batch = decodeBatch({ ...opts, topic, payload }, 5, PROTOCOL_BATCH_LIMITS)
  if (!batch?.items) throw new Error(batch?.error ?? 'Invalid batch')
  // Smaller batches cannot have a larger header. Only recalculate near the limit.
  const safeBytes = maximum - (packet.size - payload.length)
  const parts: BatchMessage[] = []
  let start = 0
  let offset = 0
  let count = 0
  const flush = () => {
    const part = makeBatchPacket(options, payload.subarray(start, offset), count, opts)
    checkBatchPacketSize(part.size, maximum)
    parts.push(part)
    start = offset
    count = 0
  }
  for (const item of batch.items) {
    const end = offset + batchItemSize(item.length)
    if (count && end - start > safeBytes) {
      // A new digit in batch-size can also change the MQTT length fields.
      if (makeBatchPacket(options, payload.subarray(start, end), count + 1, opts).size > maximum) flush()
    }
    offset = end
    count++
  }
  flush()
  return parts
}

const unknownDelivery = 'Delivery of unacknowledged batches is unknown.'

// MQTT.js replays its synchronous in-memory store before the connect event.
// Close only the transport on a blocked resume. end(true) also discards the store.
const abortBatchResume = (client: mqtt.MqttClient) => {
  // MQTT.js 5 suppresses reconnect on a refused CONNACK. Only retry an interrupted batch resume.
  const { reconnectOnConnackError } = client.options
  client.options.reconnectOnConnackError = true
  client.disconnecting = true
  client.prependOnceListener('close', () => {
    client.options.reconnectOnConnackError = reconnectOnConnackError
    client.disconnecting = false
  })
  client.stream.destroy()
}

const watchBatchConnection = (client: mqtt.MqttClient, options: PublishOptions | BenchPublishOptions) => {
  const checkSelection = createBatchSelectionCheck(client.options.properties?.userProperties, options.batchNegotiate)
  const mqtt5 = options.mqttVersion === 5
  const state = { unknown: false }
  let hasSession = false
  client.on('connect', () => {
    // All callbacks for the resumed exchange have run by now.
    state.unknown = false
  })
  client.on('packetreceive', (packet) => {
    if (packet.cmd !== 'connack') return
    const store = hasSession && options.qos === 1 ? client.outgoingStore.createStream() : undefined
    let pending: BatchPacket | null = store?.read() ?? null
    if ((mqtt5 ? packet.reasonCode : packet.returnCode) !== 0) {
      // A refusal says nothing about the lifetime of the previous session.
      if (pending && client.options.reconnectPeriod) abortBatchResume(client)
      return
    }
    // MQTT 3.1.1 retries with Clean Session=0 even when Session Present=0.
    const resumed = mqtt5 ? packet.sessionPresent : !options.clean
    const limits = packet.properties
    try {
      if (mqtt5 && packet.sessionPresent && !hasSession) {
        throw new Error('Cannot resume a batch session without local session state.')
      }
      if (pending && !resumed) throw new Error('Session lost. Unacknowledged batches will not be resent.')
      const selected = checkSelection(packet)
      if (options.qos === 1 && limits?.maximumQoS === 0) {
        throw new Error('Cannot publish a QoS 1 batch with broker Maximum QoS 0.')
      }
      if (options.retain && limits?.retainAvailable === false) {
        throw new Error('Broker does not support retained batches.')
      }
      const alias = options.topicAlias
      const aliasMaximum = limits?.topicAliasMaximum ?? 0
      if (
        mqtt5 &&
        !hasSession &&
        alias !== undefined &&
        (!Number.isInteger(alias) || alias < 1 || alias > aliasMaximum)
      ) {
        throw new Error(`Invalid Topic Alias ${alias}. Broker Topic Alias Maximum is ${aliasMaximum}.`)
      }
      // The retry store already contains the full topic without the old alias.
      while (store && pending) {
        if (limits?.maximumPacketSize !== undefined) {
          checkBatchPacketSize(calculatePublishSize(pending, 5), limits.maximumPacketSize)
        }
        pending = store.read()
      }
      hasSession = true
      if (selected) logWrapper.success('Broker accepted batch-publish=v1 (QoS 0/1).')
    } catch (error) {
      const failure = error as Error
      if (!pending) return exitWithPublishError(client, failure)
      if (!state.unknown) {
        state.unknown = true
        failure.message += ` ${unknownDelivery}`
        basicLog.error(failure)
      }
      if (resumed && client.options.reconnectPeriod) return abortBatchResume(client)
      client.end(true, {}, () => process.exit(1))
    }
  })
  return state
}

// A new connection has no alias bindings. Check unsent packets only when they are due.
const prepareBatch = (packet: BatchMessage, reconnected: boolean, maximum?: number, acceptedAt?: number) => {
  const properties = packet.opts.properties
  if (reconnected && properties?.topicAlias !== undefined) {
    delete properties.topicAlias
    packet.size = calculatePublishSize({ ...packet.opts, topic: packet.topic, payload: packet.message }, 5)
  }
  if (maximum !== undefined) checkBatchPacketSize(packet.size, maximum)
  // Splitting and waiting for credit must not restart a queued item's lifetime.
  if (acceptedAt !== undefined && properties?.messageExpiryInterval !== undefined) {
    const elapsed = (performance.now() - acceptedAt) / 1000
    properties.messageExpiryInterval = Math.floor(properties.messageExpiryInterval - elapsed)
    if (properties.messageExpiryInterval <= 0) throw new Error('Batch expired before sending.')
  }
}

const buildBatchMessages = (options: PublishOptions, source: (string | Buffer)[]): BatchMessage[] => {
  const { opts } = parsePublishOptions(options)
  const limits = {
    maxItems: options.batchMaxItems ?? DEFAULT_BATCH_LIMITS.maxItems,
    maxBytes: options.batchMaxBytes ?? DEFAULT_BATCH_LIMITS.maxBytes,
  }
  const packets: BatchMessage[] = []
  let items: Buffer[] = []
  let bytes = 0
  const flush = () => {
    if (items.length) {
      packets.push(makeBatchPacket(options, encodeBatchPayload(items, limits), items.length, opts))
    }
    items = []
    bytes = 0
  }
  source.forEach((item, index) => {
    const message = options.format ? processPublishMessage(item, undefined, options.format) : item
    const buffer = Buffer.isBuffer(message) ? message : Buffer.from(message)
    const itemBytes = batchItemSize(buffer.length)
    if (itemBytes > limits.maxBytes) {
      logWrapper.fail(
        `Item ${index + 1} needs ${itemBytes} B including its VBI prefix, above --batch-max-bytes ${limits.maxBytes}.`,
      )
      process.exit(1)
    }
    if (items.length === limits.maxItems || bytes + itemBytes > limits.maxBytes) {
      if (opts.retain) {
        logWrapper.fail('A retained snapshot must fit in one batch. Check --batch-max-items and --batch-max-bytes.')
        process.exit(1)
      }
      flush()
    }
    items.push(buffer)
    bytes += itemBytes
  })
  flush()
  return packets
}

const send = (
  options: PublishOptions,
  connOpts: IClientOptions,
  source: PublishMessage | { batches: BatchMessage[]; itemCount: number; acceptedAt: number },
) => {
  const { loadOptions, maximumReconnectTimes } = options
  const batch = 'batches' in source
  const first = batch ? source.batches[0] : source
  let maximum: number | undefined
  let connections = 0
  let retryTimes = 0
  let publishComplete = false
  let pending = false
  let index = 0

  const client = createMqttClient(connOpts)
  const guard = batch ? watchBatchConnection(client, options) : undefined
  basicLog.connecting(loadOptions, connOpts.hostname!, connOpts.port, first.topic, first.message.toString())

  client.on('connect', (packet) => {
    if (client.disconnecting) return
    retryTimes = 0
    basicLog.connected()
    basicLog.responseInformation(connOpts, packet)
    maximum = packet.properties?.maximumPacketSize
    if (++connections > 1) return
    basicLog.publishing()
    const next = () => {
      if (client.disconnecting) return
      if (!client.connected) {
        client.once('connect', next)
        return
      }
      if (batch) {
        try {
          const limit = maximum
          if (index === 0 && limit !== undefined && !options.retain) {
            source.batches = source.batches.flatMap((p) => (p.size > limit ? splitBatch(p, options, limit) : p))
          }
          prepareBatch(source.batches[index], connections > 1, limit, source.acceptedAt)
        } catch (error) {
          return exitWithPublishError(client, error as Error)
        }
      }
      const pubOpts = batch ? source.batches[index] : source
      const { topic, message, schemaOptions, format } = pubOpts
      const publishMessage = schemaOptions || format ? processPublishMessage(message, schemaOptions, format) : message
      pending = true
      client.publish(topic, publishMessage, pubOpts.opts, (err) => {
        pending = false
        if (guard?.unknown) return client.end(false, {}, () => process.exit(1))
        if (err) {
          // MQTT.js flushes pending callbacks before emitting the underlying protocol error.
          return queueMicrotask(() => {
            if (!client.disconnecting) exitWithPublishError(client, err)
          })
        }
        if (batch && index + 1 < source.batches.length) {
          index += 1
          // QoS 0 callbacks can be synchronous and grow the stack.
          setImmediate(next)
          return
        }
        publishComplete = true
        if (batch) batchLog.published(source.itemCount, source.batches.length)
        else basicLog.published()
        // FIXME: When using the ws and wss protocols to connect, and QoS is 0, the message may not have been successfully sent when the publish callback is triggered. Therefore, delay closing the connection for 2 seconds.
        if (['ws', 'wss'].includes(connOpts.protocol ?? '') && pubOpts.opts.qos === 0) {
          setTimeout(() => {
            client.end()
          }, 2000)
        } else {
          client.end()
        }
      })
    }
    next()
  })

  client.on('error', (err) => {
    const retryable = shouldRetryConnectionError(err, connOpts.reconnectPeriod)
    if (batch && (client.disconnecting || (pending && retryable))) return
    if (!batch && retryable) return basicLog.error(err)
    exitWithPublishError(client, err)
  })

  client.on('close', () => {
    if (publishComplete || client.disconnecting) return
    // MQTT.js cannot replay a QoS 0 callback waiting for the old stream to drain.
    if (pending && first.opts.qos === 0) {
      return exitWithPublishError(client, new Error('Connection closed before publishing completed'))
    }
    if (connOpts.reconnectPeriod && retryTimes < maximumReconnectTimes) return
    if (guard && pending && !guard.unknown) basicLog.error(new Error(unknownDelivery))
    if (!connOpts.reconnectPeriod) process.exit(1)
    client.end(true, {}, () => {
      basicLog.reconnectTimesLimit()
      process.exit(1)
    })
  })

  client.on('reconnect', () => {
    basicLog.reconnecting(++retryTimes, maximumReconnectTimes)
  })

  client.on('disconnect', (packet) => {
    basicLog.disconnect(packet)
  })
}

const multiSend = (
  config: boolean | string | undefined,
  connOpts: IClientOptions,
  pubOpts: PublishMessage,
  maximumReconnectTimes: number,
) => {
  let isNewConnection = true
  let retryTimes = 0

  const client = createMqttClient(connOpts)
  basicLog.connecting(config, connOpts.hostname!, connOpts.port, pubOpts.topic)
  const sender = new Writable({
    objectMode: true,
  })
  let count = 0
  sender._write = (line, _enc, cb) => {
    const { topic, opts, schemaOptions, format } = pubOpts
    count++
    let omitTopic = opts.properties?.topicAlias && count >= 2
    const publishMessage = processPublishMessage(line.trim(), schemaOptions, format)
    client.publish(omitTopic ? '' : topic, publishMessage, opts, cb)
  }

  client.on('connect', (packet) => {
    basicLog.enterToPublish()
    basicLog.responseInformation(connOpts, packet)
    setTimeout(triggerExitInfo, 1000)
    retryTimes = 0
    sender.uncork()
    if (!isNewConnection) return
    isNewConnection = false
    pump(process.stdin, split2(), sender, (err) => {
      client.end()
      if (err) {
        basicLog.error(err)
        process.exit(1)
      }
    })
  })

  client.on('error', (err) => {
    if (shouldRetryConnectionError(err, connOpts.reconnectPeriod)) return basicLog.error(err)
    exitWithPublishError(client, err)
  })

  client.on('reconnect', () => {
    retryTimes += 1
    if (retryTimes > maximumReconnectTimes) {
      client.end(true, {}, () => {
        basicLog.reconnectTimesLimit()
        process.exit(1)
      })
    } else {
      basicLog.reconnecting(retryTimes, maximumReconnectTimes)
    }
  })

  client.on('close', () => {
    basicLog.close()
    const { reconnectPeriod } = connOpts
    if (!reconnectPeriod) process.exit(1)
    if (!sender.writableCorked) sender.cork()
  })

  client.on('disconnect', (packet) => {
    basicLog.disconnect(packet)
  })
}

const handlePipedMultiline = (
  connOpts: IClientOptions,
  pubOpts: { topic: string; opts: IClientPublishOptions },
  maximumReconnectTimes: number,
) => {
  let retryTimes = 0
  let started = false
  const client = createMqttClient(connOpts)
  const messageQueue: string[] = []
  let publishedCount = 0
  let failed = false
  const publishComplete = () => publishedCount > 0 && publishedCount === messageQueue.length
  const fail = (err: Error) => {
    if (failed) return
    failed = true
    exitWithPublishError(client, err)
  }
  const failIncompletePublish = () => fail(new Error('Connection closed before publishing completed'))

  process.stdin.pipe(split2()).on('data', (chunk) => {
    const message = chunk.toString()
    if (message.length > 0) {
      messageQueue.push(message)
    }
  })

  client.on('connect', (packet) => {
    basicLog.connected()
    basicLog.responseInformation(connOpts, packet)
    if (started) return
    if (messageQueue.length > 0) {
      started = true
      logWrapper.await(`Publishing ${messageQueue.length} messages...`)
      messageQueue.forEach((message) => {
        client.publish(pubOpts.topic, Buffer.from(message), pubOpts.opts, (err) => {
          if (failed) return
          // MQTT.js flushes pending callbacks before emitting the underlying protocol error.
          if (err) return queueMicrotask(() => fail(err))
          publishedCount++
          if (publishComplete()) {
            logWrapper.success(`Successfully published ${publishedCount} messages`)
          }
        })
      })
      setTimeout(() => {
        // Ending a disconnected client cancels any scheduled reconnect.
        if (!client.connected && !publishComplete()) return failIncompletePublish()
        client.end()
      }, 1000)
    }
  })

  client.on('error', (err) => {
    if (!started && shouldRetryConnectionError(err, connOpts.reconnectPeriod)) return basicLog.error(err)
    fail(err)
  })

  client.on('reconnect', () => {
    if (publishComplete()) return client.end()
    if (started) return failIncompletePublish()
    retryTimes += 1
    if (retryTimes > maximumReconnectTimes) return fail(new Error('Maximum reconnect times reached'))
    basicLog.reconnecting(retryTimes, maximumReconnectTimes)
  })

  client.on('close', () => {
    if (!publishComplete() && (!connOpts.reconnectPeriod || client.disconnecting)) {
      failIncompletePublish()
    }
  })
}

/**
 * Read file content and return as Buffer
 * @param filePath - Path to the file to read
 * @returns Buffer containing file data
 * @throws Process exits with code 1 if file reading fails
 */
const handleFileRead = (filePath: string) => {
  try {
    basicLog.fileReading()
    const bufferData = readFile(filePath)
    basicLog.fileReadSuccess()
    return bufferData
  } catch (err) {
    const error = err as Error
    logWrapper.fail(`Failed to read file: ${error.toString()}`)
    process.exit(1)
  }
}

/**
 * Generate random payload based on payloadSize option
 * @param payloadSize - Size string like "1KB", "2MB"
 * @returns Generated Buffer or null if invalid
 */
const handlePayloadSizeGeneration = (payloadSize: string): Buffer | null => {
  if (!payloadSize) {
    return null
  }

  try {
    const sizeInBytes = parsePayloadSize(payloadSize)
    const payload = generateRandomPayload(sizeInBytes)
    logWrapper.success(`Generated random payload of ${payloadSize}.`)
    return payload
  } catch (error: any) {
    logWrapper.fail(`Failed to generate payload: ${error.message}`)
    process.exit(1)
  }
}

const pub = (input: PublishInputOptions) => {
  const { debug, saveOptions, loadOptions } = input

  loadOptions && (input = handleLoadOptions('pub', loadOptions, input))

  const messages = Array.isArray(input.message) ? input.message : [input.message]
  const options: PublishOptions = { ...input, message: messages[messages.length - 1] }

  saveOptions && handleSaveOptions('pub', options)

  debug && Debug.enable('mqttjs*')

  checkTopicExists(options.topic, 'pub')
  validateBatchOptions(options, 'pub')
  if (options.batch) {
    try {
      const source = options.fileRead
        ? splitBatchFile(handleFileRead(processPath(options.fileRead)), options.split || true)
        : messages
      const acceptedAt = performance.now()
      const batches = buildBatchMessages(options, source)
      if (batches.length === 0) {
        logWrapper.success('No batch items to publish.')
        return
      }
      send(options, parseConnectOptions(options, 'pub'), { batches, itemCount: source.length, acceptedAt })
    } catch (error) {
      basicLog.error(error as Error)
      process.exit(1)
    }
    return
  }

  if (options.lineMode) {
    options.multiline = true
    options.stdin = true
  }

  const connOpts = parseConnectOptions(options, 'pub')

  const pubOpts = parsePublishOptions(options)

  const handleStdin = () => {
    // One line mode
    if (!options.multiline) {
      return process.stdin.pipe(
        concat((data) => {
          pubOpts.message = data
          send(options, connOpts, pubOpts)
        }),
      )
    }

    // Multiline mode
    const isPiped = !process.stdin.isTTY
    return isPiped
      ? handlePipedMultiline(connOpts, pubOpts, options.maximumReconnectTimes)
      : multiSend(loadOptions, connOpts, pubOpts, options.maximumReconnectTimes)
  }

  if (options.fileRead) {
    const bufferData = handleFileRead(processPath(options.fileRead!))
    pubOpts.message = bufferData
    send(options, connOpts, pubOpts)
  } else if (options.stdin) {
    handleStdin()
  } else if (options.payloadSize && options.message === DEFAULT_MQTT_PUB_MESSAGE) {
    const generatedPayload = handlePayloadSizeGeneration(options.payloadSize)
    if (generatedPayload) {
      pubOpts.message = generatedPayload
    }
    send(options, connOpts, pubOpts)
  } else {
    send(options, connOpts, pubOpts)
  }
}

// Give short catch-up batches time to finish while keeping SIGINT responsive.
const CATCH_UP_BUDGET_MS = 10

const multiPub = async (commandType: 'benchPub' | 'simulate', options: BenchPublishOptions | SimulatePubOptions) => {
  const { saveOptions, loadOptions } = options

  if (loadOptions) {
    options =
      commandType === 'simulate'
        ? handleLoadOptions('simulate', loadOptions, options as SimulatePubOptions)
        : handleLoadOptions('benchPub', loadOptions, options)
  }
  validateClientCount(options.count)
  const { maxInflight = DEFAULT_MAX_INFLIGHT } = options
  validateMaxInflight(maxInflight)
  saveOptions && handleSaveOptions(commandType, options)

  let simulator: Simulator = {} as Simulator
  if (commandType === 'simulate') {
    const simulateOptions = options as SimulatePubOptions
    checkScenarioExists(simulateOptions.scenario, simulateOptions.file)
    simulator = loadSimulator(simulateOptions.scenario, simulateOptions.file)
  }

  const {
    count,
    interval,
    messageInterval,
    limit,
    hostname,
    port,
    topic,
    clientId,
    message,
    fileRead,
    verbose,
    maximumReconnectTimes,
    split,
  } = options

  // File Handler
  let fileData: Buffer | string
  let splitMessages: readonly string[] = []
  if (fileRead) {
    fileData = handleFileRead(processPath(fileRead))
    if (split) {
      splitMessages = fileDataSplitter(fileData, split)
    }
  }

  checkTopicExists(topic, commandType)
  if (commandType === 'benchPub') {
    validateBatchOptions(options, 'benchPub')
  }

  const connOpts = parseConnectOptions(options, commandType)
  if (commandType === 'simulate' && connOpts.proxy) options.proxy = connOpts.proxy.safeUrl

  const pubOpts = parsePublishOptions(options)

  // Handle payload size generation for bench/simulate mode
  let generatedPayload: Buffer | null = null
  if (options.payloadSize && !fileRead && options.message === DEFAULT_MQTT_PUB_MESSAGE) {
    generatedPayload = handlePayloadSizeGeneration(options.payloadSize)
  }

  const batchItems = options.batch ? options.batchItems ?? DEFAULT_BATCH_ITEMS : undefined
  const publishLog = benchLog.publish(batchItems)
  const template = fileRead ? fileData! : generatedPayload ?? message
  let batchPayload: Buffer | undefined
  if (batchItems !== undefined) {
    try {
      const item = Buffer.isBuffer(template) ? template : Buffer.from(template)
      batchPayload = encodeBatchPayload(Array(batchItems).fill(item), PROTOCOL_BATCH_LIMITS)
    } catch (error) {
      basicLog.error(error as Error)
      process.exit(1)
    }
  }

  const { username } = connOpts

  let initialized = false
  let exiting = false

  let connectedCount = 0

  let exhaustedCount = 0

  let inFlightMessageCount = 0
  let hasReportedInflightLimit = false

  const splitLimit = splitMessages.length * count
  const intervalNs = messageInterval > 0 ? Math.max(1, messageInterval * 1e6) : 0
  // Short, fractional and out-of-range Node timer delays need elapsed-time accounting.
  const nativeCadence = Number.isInteger(messageInterval) && messageInterval >= 3 && messageInterval <= 0x7fffffff

  const interactivePub = new Signale({ interactive: true, config: singaleConfig })

  if (commandType === 'simulate') {
    simulateLog.start.pub(
      loadOptions,
      count,
      interval,
      messageInterval,
      hostname,
      port,
      topic,
      simulator.name || simulator.file,
    )
  } else if (commandType === 'benchPub') {
    benchLog.start.pub(loadOptions, count, interval, messageInterval, hostname, port, topic, message.toString())
  }

  const connStart = Date.now()

  const stats = { total: 0, failed: 0 }
  const reachedLimit = () => limit > 0 && stats.total + stats.failed >= limit
  const finishedSplit = () => splitLimit > 0 && stats.total + stats.failed >= splitLimit
  let readyAt: bigint | undefined
  let catchUpDeadline = 0

  process.once('SIGINT', () => {
    const elapsed = readyAt === undefined ? 0 : Number(process.hrtime.bigint() - readyAt) / 1e9
    logWrapper.log(`${publishLog.summary(stats)}, elapsed: ${elapsed.toFixed(2)}s`)
    process.exit(SIGINT_EXIT_CODE)
  })

  for (let i = 1; i <= count; i++) {
    let splitMessageIndex = 0

    ;((i: number, connOpts: mqtt.IClientOptions) => {
      const opts = { ...connOpts }

      opts.clientId = getBenchClientId(clientId, i, count)

      let topicName = topic.replaceAll('%i', i.toString()).replaceAll('%c', opts.clientId)
      username && (topicName = topicName.replaceAll('%u', username))
      commandType === 'simulate' && (topicName = topicName.replaceAll('%sc', simulator.name))

      let batchPacket: BatchMessage | undefined
      if (batchPayload) {
        // MQTT.js mutates CONNECT properties on each client's CONNACK.
        if (opts.properties) opts.properties = { ...opts.properties }
        try {
          batchPacket = makeBatchPacket({ ...options, topic: topicName }, batchPayload, batchItems!, pubOpts.opts)
        } catch (error) {
          basicLog.error(error as Error)
          process.exit(1)
        }
      }
      const packet = batchPacket ?? { topic: topicName, message: template, opts: pubOpts.opts }
      const client = createMqttClient(opts)
      const guard = batchPacket ? watchBatchConnection(client, options) : undefined
      let hasConnected = false
      let isConnected = false
      let retryTimes = 0
      let clientInFlightMessageCount = 0
      let inflightLimit = maxInflight
      const pendingQos0 = new Set<(err?: Error) => void>()
      let previousTickNs = 0 // Relative to the time all connections became ready.
      let remainderNs = 0
      let atCapacity = false

      const resumePublishing = () => {
        if (intervalNs === 0 || readyAt === undefined) return
        const nowNs = Number(process.hrtime.bigint() - readyAt)
        // A prompt ACK need not move the next send. Drop any deadlines missed while blocked.
        if (nowNs - previousTickNs + remainderNs < intervalNs) return
        previousTickNs = nowNs
        remainderNs = 0
      }

      interactivePub.await('[%d/%d] - Connecting...', connectedCount, count)

      client.on('connect', (ack) => {
        if (client.disconnecting) return
        if (batchPacket) {
          try {
            prepareBatch(batchPacket, hasConnected, ack.properties?.maximumPacketSize)
          } catch (error) {
            return exitWithPublishError(client, error as Error)
          }
        }
        if (batchPacket && packet.opts.qos === 1) {
          inflightLimit = Math.min(maxInflight, ack.properties?.receiveMaximum ?? MAX_INFLIGHT_LIMIT)
        }
        connectedCount += 1
        isConnected = true
        retryTimes = 0
        if (!hasConnected) {
          hasConnected = true
          interactivePub.success('[%d/%d] - Connected', connectedCount, count)

          setInterval(async () => {
            if (exiting) {
              return
            }
            const sent = stats.total + stats.failed
            const limitReached = reachedLimit()
            // If the message or segmented file limit is reached, exit the process.
            if (limitReached || finishedSplit()) {
              exiting = true
              // Wait for the total number of sent messages to be printed, then exit the process.
              await delay(1000)
              const logMethod = stats.failed > 0 ? logWrapper.fail : logWrapper.success
              logMethod(publishLog.finish({ ...stats, sent, limitReached, limit, fileRead }))
              process.exit(stats.failed > 0 ? 1 : 0)
            }
            if (readyAt === undefined || !isConnected) return
            let due = 1
            let availableNs = 0
            if (intervalNs > 0 && !atCapacity) {
              const nowNs = Number(process.hrtime.bigint() - readyAt)
              const elapsedNs = nowNs - previousTickNs
              previousTickNs = nowNs
              // Preserve ordinary whole-ms ticks, including the timer's sub-ms jitter.
              const onTime = nativeCadence && elapsedNs < intervalNs + 1e6
              availableNs = (onTime ? intervalNs : elapsedNs) + remainderNs
              due = Math.floor(availableNs / intervalNs)
              // Discard unused time if a guard stops this tick partway through.
              remainderNs = 0
            }
            if (due > 1 && catchUpDeadline === 0) {
              // All connections share one catch-up budget until the timers phase ends.
              catchUpDeadline = performance.now() + CATCH_UP_BUDGET_MS
              setImmediate(() => {
                catchUpDeadline = 0
              })
            }
            do {
              const scheduled = stats.total + stats.failed + inFlightMessageCount
              if (
                !client.connected ||
                (limit > 0 && scheduled >= limit) ||
                (splitLimit > 0 && scheduled >= splitLimit)
              ) {
                return
              }
              if (clientInFlightMessageCount >= inflightLimit) {
                if (!hasReportedInflightLimit) {
                  hasReportedInflightLimit = true
                  logWrapper.log(
                    inflightLimit < maxInflight
                      ? `Waiting for acknowledgements: broker Receive Maximum ${inflightLimit} reached.`
                      : `Waiting for acknowledgements: in-flight limit ${maxInflight} per connection reached. Use --max-inflight to raise it (max ${MAX_INFLIGHT_LIMIT}).`,
                  )
                }
                return
              }
              if (fileRead && split && splitMessageIndex >= splitMessages.length) return
              if (due === 0) break
              let publishTopic = packet.topic
              let publishMessage = packet.message

              if (commandType === 'simulate') {
                options.clientId = opts.clientId || options.clientId
                const simulationResult = simulator.generator(options as SimulatePubOptions)
                if (simulationResult.topic) {
                  publishTopic = simulationResult.topic
                }
                if (!fileRead) publishMessage = simulationResult.message
              }
              if (fileRead && split) {
                publishMessage = Buffer.from(splitMessages[splitMessageIndex++])
              }
              inFlightMessageCount += 1
              clientInFlightMessageCount += 1
              let completed = false
              const onPublish = (err?: Error) => {
                if (completed) {
                  return
                }
                completed = true
                pendingQos0.delete(onPublish)
                inFlightMessageCount -= 1
                clientInFlightMessageCount -= 1
                if (atCapacity) {
                  atCapacity = false
                  resumePublishing()
                }
                if (err || guard?.unknown) {
                  stats.failed += 1
                  if (err) basicLog.error(err)
                } else {
                  stats.total += 1
                }
              }
              if (pubOpts.opts.qos === 0) {
                pendingQos0.add(onPublish)
              }
              client.publish(
                batchPacket?.topic ?? publishTopic,
                batchPacket?.message ?? publishMessage,
                packet.opts,
                onPublish,
              )
              // MQTT.js can complete QoS 0 synchronously, without ever blocking the scheduler.
              if (clientInFlightMessageCount === inflightLimit) atCapacity = true
              if (due > 1 && performance.now() > catchUpDeadline) return
            } while (--due > 0)
            if (intervalNs > 0) remainderNs = availableNs % intervalNs
          }, messageInterval)
        } else {
          resumePublishing()
          benchLog.reconnected(connectedCount, count, opts.clientId!)
        }

        if (connectedCount === count && !initialized) {
          initialized = true
          readyAt = process.hrtime.bigint()
          const connEnd = Date.now()
          signale.success(`Created ${count} connections in ${(connEnd - connStart) / 1000}s`)

          const sampleRate = createRateSampler()
          setInterval(() => {
            const rate = sampleRate(stats.total)
            const logMethod = verbose ? logWrapper.log : interactivePub.log
            logMethod(publishLog.rate(stats, rate))
          }, 1000)
        }
      })

      client.on('error', (err) => {
        if (guard && client.disconnecting) return
        benchLog.error(connectedCount, count, opts.clientId!, err)
        if (!shouldRetryConnectionError(err, opts.reconnectPeriod)) {
          client.end(true, {}, () => {
            if (!reachedLimit() && !finishedSplit()) process.exit(1)
          })
        }
      })

      client.on('reconnect', () => {
        retryTimes += 1
        benchLog.reconnecting(connectedCount, count, opts.clientId!)
      })

      client.on('close', () => {
        // MQTT.js does not flush QoS 0 callbacks waiting for the old stream to drain.
        pendingQos0.forEach((callback) => callback(new Error('Connection closed')))
        if (isConnected) {
          connectedCount -= 1
          isConnected = false
        }
        benchLog.close(connectedCount, count, opts.clientId!)
        if (client.disconnecting) return
        if (reachedLimit() || finishedSplit()) {
          client.end(true)
          return
        }
        if ((client.options.reconnectPeriod ?? 0) <= 0) process.exit(1)
        if (retryTimes + 1 > maximumReconnectTimes) {
          client.end(true, {}, () => {
            // Forced shutdown does not settle MQTT.js's stored QoS 1 callbacks.
            if (guard) {
              inFlightMessageCount -= clientInFlightMessageCount
              stats.failed += clientInFlightMessageCount
            }
            benchLog.reconnectTimesLimit(connectedCount, count, opts.clientId!)
            exhaustedCount += 1
            if (!initialized || exhaustedCount === count) process.exit(1)
          })
        }
      })

      client.on('disconnect', (packet) => {
        basicLog.disconnect(packet, opts.clientId!)
      })
    })(i, connOpts)

    await delay(interval)
  }
}

const benchPub = async (options: BenchPublishOptions) => {
  multiPub('benchPub', options)
}

const simulatePub = async (options: SimulatePubOptions) => {
  multiPub('simulate', options)
}

export default pub

export { pub, benchPub, simulatePub }
