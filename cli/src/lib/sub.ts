import * as mqtt from 'mqtt'
import type { ReceiveCounts } from '../utils/logWrapper'
import logWrapper, { Signale, msgLog, batchLog, basicLog, benchLog, singaleConfig, signale } from '../utils/logWrapper'
import {
  parseConnectOptions,
  parseSubscribeOptions,
  parseSchemaOptions,
  checkTopicExists,
  validateClientCount,
  validateBatchOptions,
} from '../utils/parse'
import delay from '../utils/delay'
import convertPayload from '../utils/convertPayload'
import { handleSaveOptions, handleLoadOptions } from '../utils/options'
import { writeFile, appendFile, getPathExtname, createNextNumberedFileName } from '../utils/fileUtils'
import { deserializeBufferToProtobuf } from '../utils/protobuf'
import isSupportedBinaryFormatForMQTT from '../utils/binaryFormats'
import * as Debug from 'debug'
import { deserializeBufferToAvro } from '../utils/avro'
import getBenchClientId from '../utils/getBenchClientId'
import createRateSampler from '../utils/createRateSampler'
import { formatBytes } from '../utils/formatter'
import { createMqttClient } from '../utils/mqttConnect'
import { SIGINT_EXIT_CODE, DEFAULT_BATCH_LIMITS, PROTOCOL_BATCH_LIMITS } from '../utils/constants'
import shouldRetryConnectionError from '../utils/shouldRetryConnectionError'
import { decodeBatch } from '../utils/batchPublishing'

/**
 *
 * Pipeline for processing incoming messages, following two potential steps:
 * 1. Protobuf Deserialization --> Utilized if both protobuf path and message name are defined, otherwise message passes as is.
 * 2. Format Conversion --> Engaged if a format is defined, converting the message accordingly; if not defined, message passes unchanged.
 * Flow:
 *  payload -> Schema [Protobuf, Avro] -> [Format Conversion] -> Processed Message
 * @param payload - The message payload to be processed.
 * @param {SchemaOptions} [schemaOptions] - Options for schema-based encoding
 * @param format - The format of the payload.
 * @returns The processed message as a string or Buffer.
 */
const processReceivedMessage = (
  payload: Buffer,
  schemaOptions?: SchemaOptions,
  format?: FormatType,
): string | Buffer => {
  let message: string | Buffer = payload

  const convertMessageFormat = (msg: string | Buffer): string | Buffer => {
    if (!format) {
      return msg
    }
    return convertPayload(msg, format, 'decode')
  }

  const deserializeWithSchema = (msg: string | Buffer): string | Buffer => {
    if (!schemaOptions) return msg

    switch (schemaOptions.type) {
      case 'protobuf':
        return deserializeBufferToProtobuf(
          payload,
          schemaOptions.protobufPath,
          schemaOptions.protobufMessageName,
          format,
        )

      case 'avro':
        return deserializeBufferToAvro(payload, schemaOptions.avscPath, format ? true : false)
    }
  }

  const pipeline = [deserializeWithSchema, convertMessageFormat]

  message = pipeline.reduce((msg: string | Buffer, transformer) => transformer(msg), message)

  if (Buffer.isBuffer(message) && format !== 'binary') {
    message = message.toString('utf-8')
  }

  return message
}

const handleDefaultBinaryFile = (format: FormatType | undefined, filePath?: string) => {
  if (filePath) {
    if ((!format || format !== 'binary') && isSupportedBinaryFormatForMQTT(getPathExtname(filePath))) {
      logWrapper.warn('Please use the --format binary option for handling binary files')
      if (!format) {
        return 'binary'
      }
    }
  }
  return format
}

const noteBatchFilters = (options: SubscribeOptions) => {
  if (options.batch && options.mqttVersion === 4 && options.topic.some((topic) => !topic.startsWith('$batch/'))) {
    console.error('Note: MQTT 3.1.1 batches arrive on $batch/+/<filter>; this filter will not receive them.')
  }
}

const cleanBatchItem = (item: string | Buffer): string | { b64: string } => {
  if (typeof item === 'string') return item
  const text = item.toString('utf8')
  return !text.includes('\ufffd') || Buffer.from(text).equals(item) ? text : { b64: item.toString('base64') }
}

interface SubscriptionResult {
  topic: string
  qos: number
}

const subscribeTopic = (client: mqtt.MqttClient, topic: string, options: mqtt.IClientSubscribeOptions) =>
  new Promise<SubscriptionResult[]>((resolve, reject) => {
    client.subscribe(topic, options, (error, grants, packet) => {
      // MQTT.js reports a rejected SUBACK as an error and leaves the requested QoS in grants.
      const code = packet?.granted[0]
      if (error && packet?.granted.length === 1 && typeof code === 'number' && code >= 128) {
        resolve([{ topic, qos: code }])
      } else if (error) {
        reject(error)
      } else {
        resolve(grants ?? [])
      }
    })
  })

const sub = (options: SubscribeOptions) => {
  const { loadOptions, saveOptions } = options

  loadOptions && (options = handleLoadOptions('sub', loadOptions, options))

  saveOptions && handleSaveOptions('sub', options)

  options.format = handleDefaultBinaryFile(options.format, options.fileSave || options.fileWrite)

  options.debug && Debug.enable('mqttjs*')

  checkTopicExists(options.topic, 'sub')
  validateBatchOptions(options, 'sub')
  noteBatchFilters(options)

  const connOpts = parseConnectOptions(options, 'sub')

  // The connect handler owns resubscription so MQTT.js does not skip duplicate topics with empty grants.
  const client = createMqttClient({ ...connOpts, resubscribe: false })
  let subscribed = false

  const { outputMode, maximumReconnectTimes } = options

  const outputModeClean = outputMode === 'clean'
  const batchLimits = {
    maxItems: options.batchMaxItems ?? DEFAULT_BATCH_LIMITS.maxItems,
    maxBytes: options.batchMaxBytes ?? DEFAULT_BATCH_LIMITS.maxBytes,
  }

  let retryTimes = 0
  let hasConnected = false

  !outputModeClean && basicLog.connecting(loadOptions, connOpts.hostname!, connOpts.port, options.topic.join(', '))

  const subscribeToTopics = async (packet: mqtt.IConnackPacket) => {
    hasConnected = true
    if (!outputModeClean) {
      basicLog.connected()
      basicLog.responseInformation(connOpts, packet)
    }

    if (subscribed && packet.sessionPresent) {
      retryTimes = 0
      return
    }
    subscribed = false
    const subOptsArray = parseSubscribeOptions(options)
    const { topic } = options

    if (!outputModeClean) {
      topic.forEach((t: string) => basicLog.subscribing(t))
    }

    const subscribePromises = topic.map(async (t: string, index: number) => {
      const grants = await subscribeTopic(client, t, subOptsArray[index])
      if (!outputModeClean) {
        for (const grant of grants) {
          if (grant.qos > 2) basicLog.subscriptionNegated(grant)
          else basicLog.subscribed(grant.topic)
        }
      }
      return grants
    })

    try {
      const results = await Promise.all(subscribePromises)
      subscribed = results.flat().some((grant) => grant.qos <= 2)
      if (!subscribed) process.exit(1)
      retryTimes = 0
    } catch (error) {
      if (client.reconnecting && error instanceof Error && error.message === 'Connection closed') return
      if (!outputModeClean && error instanceof Error) basicLog.error(error)
      process.exit(1)
    }
  }

  client.on('connect', subscribeToTopics)

  client.on('message', (topic, payload, packet) => {
    const { format, protobufPath, protobufMessageName, avscPath, fileSave, fileWrite, delimiter } = options

    const schemaOptions: SchemaOptions | undefined = parseSchemaOptions(protobufPath, protobufMessageName, avscPath)

    const batch = options.batch
      ? decodeBatch({ ...packet, topic, payload }, options.mqttVersion, batchLimits)
      : undefined
    if (batch?.error !== undefined) {
      batchLog.rejected(batch.error, topic, payload.length)
      const savePath = fileSave ? createNextNumberedFileName(fileSave) : fileWrite
      if (savePath && fileSave) writeFile(savePath, payload)
      if (outputModeClean) {
        const preview = payload.subarray(0, 1024)
        console.log(
          JSON.stringify(
            {
              topic,
              payload: preview.toString('hex'),
              packet,
              batch: {
                ...batch,
                rawPreviewEncoding: 'hex',
                rawPreviewBytes: preview.length,
                rawPreviewTruncated: preview.length < payload.length,
              },
            },
            null,
            2,
          ),
        )
      } else if (savePath) {
        logWrapper.log(`${fileSave ? 'Saved to file' : 'Appended to file'}: ${savePath}`)
      }
      return
    }

    const items = batch ? batch.items : [payload]
    const messages =
      fileWrite || format || schemaOptions
        ? items.map((item) => processReceivedMessage(item, schemaOptions, format))
        : items
    const message = !batch && !format && Buffer.isBuffer(messages[0]) ? messages[0].toString('utf8') : messages[0]
    // Without a format, show raw batch bytes even after schema decoding.
    const batchItems = batch && (format ? messages : items).map(cleanBatchItem)
    const savePath = fileSave ? createNextNumberedFileName(fileSave) : fileWrite
    if (savePath) {
      fileSave && writeFile(savePath, batch ? payload : message)
      fileWrite && appendFile(savePath, messages, delimiter)
    }
    if (outputModeClean) {
      const output = batch
        ? {
            topic,
            packet,
            batch: { carrier: batch.carrier, logicalTopic: batch.logicalTopic, count: batch.count, items: batchItems },
          }
        : { topic, payload: convertPayload(payload, format, 'decode'), packet }
      console.log(JSON.stringify(output, null, 2))
      return
    }

    const msgData: MsgItem[] = []
    const receivedMessage = batch ? batchLog.payload(batchItems!) : message
    const fileNotice = savePath ? `${fileSave ? 'Saved to file' : 'Appended to file'}: ${savePath}` : undefined
    options.verbose && msgData.push({ label: 'mqtt-packet', value: packet })

    msgData.push({ label: 'received_at', value: new Date().toISOString() })
    msgData.push({ label: 'topic', value: topic })
    msgData.push({ label: 'qos', value: packet.qos })
    msgData.push({ label: 'size', value: `${formatBytes(payload.length)}` })
    if (batch) {
      msgData.push({ label: 'batch', value: `${batch.count} ${batch.count === 1 ? 'item' : 'items'}` })
      if (batch.carrier === 'topic') msgData.push({ label: 'logical_topic', value: batch.logicalTopic })
    }

    packet.retain && msgData.push({ label: 'retain', value: packet.retain })

    if (fileNotice) {
      msgData.push({ label: 'payload', value: `${receivedMessage}\n${fileNotice}` })
    } else {
      msgData.push({ label: 'payload', value: receivedMessage })
    }

    if (packet.properties?.userProperties) {
      const up: { key: string; value: string }[] = []
      Object.entries(packet.properties.userProperties).forEach(([key, value]) => {
        if (typeof value === 'string') {
          up.push({ key, value })
        } else {
          value.forEach((v) => {
            up.push({ key, value: v })
          })
        }
      })
      msgData.push({ label: 'userProperties', value: up })
    }

    msgLog(msgData)
  })

  client.on('error', (err) => {
    !outputModeClean && basicLog.error(err)
    if (!shouldRetryConnectionError(err, connOpts.reconnectPeriod)) {
      if (connOpts.proxy) process.exitCode = 1
      client.end()
    }
  })

  client.on('reconnect', () => {
    retryTimes += 1
    !outputModeClean && basicLog.reconnecting(retryTimes, maximumReconnectTimes)
  })

  client.on('close', () => {
    !outputModeClean && basicLog.close()
    // A proxy can close the tunnel before CONNACK without emitting an error.
    if (connOpts.proxy && !hasConnected && !client.reconnecting && !client.disconnecting) process.exitCode = 1
    // MQTT.js opens the next socket immediately after emitting 'reconnect'.
    if (client.reconnecting && !client.disconnecting && retryTimes + 1 > maximumReconnectTimes) {
      !outputModeClean && basicLog.reconnectTimesLimit()
      process.exitCode = 1
      client.end(true)
    }
  })

  client.on('disconnect', (packet) => {
    !outputModeClean && basicLog.disconnect(packet)
  })
}

const benchSub = async (options: BenchSubscribeOptions) => {
  const { saveOptions, loadOptions } = options

  loadOptions && (options = handleLoadOptions('benchSub', loadOptions, options))

  validateClientCount(options.count)

  saveOptions && handleSaveOptions('benchSub', options)

  const { count, interval, topic, hostname, port, clientId, verbose, maximumReconnectTimes } = options

  checkTopicExists(topic, 'benchSub')
  validateBatchOptions(options, 'benchSub')
  noteBatchFilters(options)

  const connOpts = parseConnectOptions(options, 'sub')

  const subOptsArray = parseSubscribeOptions(options)

  const interactiveSub = new Signale({ interactive: true, config: singaleConfig })

  benchLog.start.sub(loadOptions, count, interval, hostname, port, topic.join(', '))

  const connStart = Date.now()

  const counts: ReceiveCounts = { total: 0, packets: 0, failed: 0, ordinary: 0 }
  const receiveLog = benchLog.receive(!!options.batch)
  let readyAt: bigint | undefined
  let isLogged = false
  let isConnectionsLogged = false
  let connectedCount = 0
  let exhaustedCount = 0
  let subscribedCount = 0
  const failedSubs: { clientId: string; subItem: SubscriptionResult }[] = []

  process.once('SIGINT', () => {
    const elapsed = readyAt === undefined ? 0 : Number(process.hrtime.bigint() - readyAt) / 1e9
    logWrapper.log(`${receiveLog.summary(counts)}, elapsed: ${elapsed.toFixed(2)}s`)
    process.exit(SIGINT_EXIT_CODE)
  })

  const logConnections = () => {
    if (connectedCount === count && !isConnectionsLogged) {
      const connEnd = Date.now()
      signale.success(`Created ${count} connections in ${(connEnd - connStart) / 1000}s`)
      isConnectionsLogged = true
    }
  }

  for (let i = 1; i <= count; i++) {
    ;((i: number, connOpts: mqtt.IClientOptions) => {
      // Track the initial subscription acknowledgements ourselves across reconnects.
      const opts = { ...connOpts, resubscribe: false }

      opts.clientId = getBenchClientId(clientId, i, count)

      const client = createMqttClient(opts)
      let hasConnected = false
      let isConnected = false
      let retryTimes = 0
      let confirmedSubscriptions: { name: string; options: mqtt.IClientSubscribeOptions }[] | undefined

      interactiveSub.await('[%d/%d] - Connecting...', connectedCount, count)

      client.on('connect', async (packet: mqtt.IConnackPacket) => {
        connectedCount += 1
        isConnected = true
        if (!hasConnected) {
          hasConnected = true
          interactiveSub.success('[%d/%d] - Connected', connectedCount, count)
        } else {
          benchLog.reconnected(connectedCount, count, opts.clientId!)
        }
        logConnections()

        if (confirmedSubscriptions) {
          retryTimes = 0
          const needsSubscriptions =
            client.options.clean || (client.options.protocolVersion === 5 && !packet.sessionPresent)
          if (!client.options.resubscribe && needsSubscriptions) {
            // Restore confirmed topics once, then let MQTT.js handle later resubscriptions.
            client.options.resubscribe = true
            for (const { name, options } of confirmedSubscriptions) client.subscribe(name, options)
            confirmedSubscriptions = []
          }
        } else {
          const subscriptions = topic.map((filter, index) => {
            let name = filter.replaceAll('%i', i.toString()).replaceAll('%c', opts.clientId!)
            if (opts.username) name = name.replaceAll('%u', opts.username)
            return { name, options: subOptsArray[index] }
          })
          const subscribePromises = subscriptions.map(({ name, options }) => subscribeTopic(client, name, options))

          try {
            const grants = await Promise.all(subscribePromises)
            confirmedSubscriptions = subscriptions.filter((_, index) => grants[index].some((sub) => sub.qos <= 2))
            for (const sub of grants.flat()) {
              if (sub.qos > 2) failedSubs.push({ clientId: opts.clientId!, subItem: sub })
              subscribedCount += 1
            }
            retryTimes = 0
          } catch (error) {
            // MQTT.js fails pending SUBSCRIBE callbacks before its close handler schedules a retry.
            if (error instanceof Error && error.message === 'Connection closed') return
            logWrapper.fail(`[${i}/${count}] - Client ID: ${opts.clientId}, ${error}`)
            process.exit(1)
          }
        }

        if (connectedCount === count && subscribedCount === count * topic.length && !isLogged) {
          const successfulCount = subscribedCount - failedSubs.length
          if (failedSubs.length === 0) {
            logWrapper.success(`All connections subscribed`)
          } else if (successfulCount > 0) {
            logWrapper.warn(`Subscribed ${successfulCount} of ${subscribedCount} subscriptions`)
          }

          if (failedSubs.length > 0) {
            failedSubs.forEach((sub) => {
              basicLog.subscriptionNegated(sub.subItem, sub.clientId)
            })
          }

          if (successfulCount === 0) {
            process.exit(1)
          }

          Object.assign(counts, { total: 0, packets: 0, failed: 0, ordinary: 0 })
          isLogged = true
          readyAt = process.hrtime.bigint()
          const sampleRate = createRateSampler()

          const logRate = () => {
            const logMethod = verbose ? logWrapper.log : interactiveSub.log
            logMethod(receiveLog.rate(counts, sampleRate(counts.total)))
          }

          setInterval(logRate, 1000)
        }
      })

      client.on('message', (topic, payload, packet) => {
        if (!options.batch) {
          counts.total += 1
          return
        }
        const batch = decodeBatch({ ...packet, topic, payload }, options.mqttVersion, PROTOCOL_BATCH_LIMITS, false)
        if (!batch) {
          counts.ordinary += 1
        } else if (batch.error !== undefined) {
          counts.failed += 1
        } else {
          counts.total += batch.count
          counts.packets += 1
        }
      })

      client.on('error', (err) => {
        benchLog.error(connectedCount, count, opts.clientId!, err)
        if (!shouldRetryConnectionError(err, opts.reconnectPeriod)) {
          client.end(true, {}, () => process.exit(1))
        }
      })

      client.on('reconnect', () => {
        retryTimes += 1
        benchLog.reconnecting(connectedCount, count, opts.clientId!)
      })

      client.on('close', () => {
        if (isConnected) {
          connectedCount -= 1
          isConnected = false
        }
        benchLog.close(connectedCount, count, opts.clientId!)
        if (client.disconnecting) return
        if ((client.options.reconnectPeriod ?? 0) <= 0) process.exit(1)
        if (retryTimes + 1 > maximumReconnectTimes) {
          client.end(true, {}, () => {
            benchLog.reconnectTimesLimit(connectedCount, count, opts.clientId!)
            exhaustedCount += 1
            if (!isLogged || exhaustedCount === count) process.exit(1)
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

export default sub

export { sub, benchSub }
