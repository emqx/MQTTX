import type signalePackage from 'signale'
import chalk from 'chalk'
import { inspect } from 'util'
import getErrorReason from './mqttErrorReason'
import state from '../state'
import type ora from 'ora'
import type { IClientOptions, IConnackPacket, IDisconnectPacket } from 'mqtt'

const isLogFormat = state.getConfig('output') === 'log'

const singaleConfig = {
  displayLabel: false,
  displayDate: isLogFormat,
  displayTimestamp: isLogFormat,
  displayScope: false,
}

let logger: signalePackage.Signale<'running'>
let progress: ora.Ora

const backends = {
  get Signale() {
    return (require('signale') as typeof signalePackage).Signale
  },
  get signale() {
    return (logger ??= new this.Signale({
      config: singaleConfig,
      types: {
        running: {
          badge: '❯',
          color: 'yellow',
          label: 'Running',
        },
      },
    }))
  },
  get spinner() {
    // By default ora takes over stdin while spinning and leaves it paused, so interactive
    // pub would ignore everything typed after a reconnect.
    return (progress ??= (require('ora') as typeof ora)({ discardStdin: false }))
  },
}

// These getters let conn, sub, and pub import logger names without loading signale or ora until first use.
export declare const Signale: typeof backends.Signale
export declare const signale: typeof backends.signale
export declare const spinner: typeof backends.spinner
Object.defineProperties(exports, Object.getOwnPropertyDescriptors(backends))

const logWrapper = {
  await: (msg: string) => (isLogFormat ? signale.await(msg) : spinner.start(msg)),
  success: (msg: string) => (isLogFormat ? signale.success(msg) : spinner.succeed(msg)),
  fail: (msg: string) => (isLogFormat ? signale.error(msg) : spinner.fail(msg)),
  warn: (msg: string) => (isLogFormat ? signale.warn(msg) : spinner.warn(msg)),
  info: (msg: string) => (isLogFormat ? signale.info(msg) : spinner.info(msg)),
  log: (msg: string) => signale.log(msg),
  running: (msg: string) => signale.running(msg),
}

const formatValue = (value: any) => (typeof value === 'object' ? inspect(value, false, null, true) : value)

const msgLog = (msg: MsgItem[]) => {
  const payloadItems = msg.filter((item) => item.label === 'payload')
  const subInfoItems = msg.filter((item) => item.label !== 'payload')

  const payloadStrings = payloadItems.map((item) => formatValue(item.value))
  const subInfoStrings = subInfoItems.map((item) => `${chalk.green(item.label)}: ${formatValue(item.value)}`)
  const outputString = `${subInfoStrings.join(', ')}\n${payloadStrings.join('\n')}`
  signale.log(isLogFormat ? outputString : `${outputString}\n`)
}

// Escape control characters but leave quotes and backslashes alone.
const escapeControlCharacter = (character: string): string => {
  if (character === '\n') return '\\n'
  if (character === '\r') return '\\r'
  return `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`
}

const batchLog = {
  payload: (items: (string | { b64: string })[]) => {
    const width = String(items.length).length + 2
    return items
      .map((item, index) => {
        const text =
          typeof item === 'string' ? item.replace(/[\u0000-\u001f]/g, escapeControlCharacter) : JSON.stringify(item)
        const label = chalk.dim(`[${index + 1}]`.padStart(width))
        return text ? `${label}  ${text}` : label
      })
      .join('\n')
  },
  rejected: (error: string, topic: string, bytes: number) => {
    let message = `Batch rejected (${error}): ${topic}, ${bytes} B, no items delivered.`
    if (error === 'BATCH_LIMIT_EXCEEDED') {
      message += ' Check --batch-max-items and --batch-max-bytes.'
    }
    logWrapper.fail(message)
  },
  published: (items: number, batches: number) =>
    logWrapper.success(
      `Published ${items} ${items === 1 ? 'item' : 'items'} in ${batches} ${batches === 1 ? 'batch' : 'batches'}`,
    ),
}

const basicLog = {
  connecting: (config: boolean | string | undefined, host: string, port = 1883, topic?: string, message?: string) => {
    if (!config) {
      logWrapper.await('Connecting...')
    } else {
      logWrapper.await(
        `Connecting using configuration file, host: ${host}, port: ${port}${topic ? `, topic: ${topic}` : ''}${
          message ? `, message: ${message}` : ''
        }`,
      )
    }
  },
  connected: () => logWrapper.success('Connected'),
  responseInformation: (connOpts: IClientOptions, packet: IConnackPacket): void => {
    const responseInformation = packet.properties?.responseInformation
    if (connOpts.protocolVersion !== 5 || !connOpts.properties?.requestResponseInformation || !responseInformation) {
      return
    }

    // JSON escapes C0 controls; also escape C1 controls and Unicode line separators.
    const escaped = JSON.stringify(responseInformation).replace(/[\u007f-\u009f\u2028\u2029]/g, escapeControlCharacter)
    logWrapper.info(`Response Information: ${escaped}`)
  },
  subscribing: (t: string) => logWrapper.await(`Subscribing to ${t}...`),
  subscribed: (t: string) => logWrapper.success(`Subscribed to ${t}`),
  subscriptionNegated: (sub: { topic: string; qos: number }, clientId?: string) => {
    let errorLog = `Subscription negated to "${sub.topic}" with code ${sub.qos}`
    if (clientId) {
      errorLog = `Client ID: ${clientId}, ${errorLog}`
    }
    logWrapper.fail(errorLog)
  },
  publishing: () => logWrapper.await('Message publishing...'),
  published: () => logWrapper.success('Message published'),
  enterToPublish: () => logWrapper.success('Connected, input and press Enter to publish'),
  error: (err: Error) => logWrapper.fail(err.toString()),
  close: () => logWrapper.fail('Connection closed'),
  reconnecting: (retryTimes: number, maxReTryTimes: number) =>
    logWrapper.await(`Reconnecting...[${retryTimes}/${maxReTryTimes}]`),
  reconnectTimesLimit: () => logWrapper.fail('Exceed the maximum reconnect times limit, stop retry'),
  disconnect: (packet: IDisconnectPacket, clientId?: string) => {
    const { reasonCode = 0 } = packet
    const reason = reasonCode === 0 ? 'Normal disconnection' : getErrorReason(reasonCode)
    logWrapper.warn(
      `${
        clientId ? `Client ID: ${clientId}, ` : ''
      }The Broker has actively disconnected, Reason: ${reason} (Code: ${reasonCode})`,
    )
  },
  fileReading: () => logWrapper.await('Reading file...'),
  fileReadSuccess: () => logWrapper.success('Read file successfully'),
}

interface PublishStats {
  total: number
  failed: number
}

export interface ReceiveCounts {
  total: number
  packets: number
  failed: number
  ordinary: number
}

const benchLog = {
  start: {
    conn: (config: boolean | string | undefined, count: number, interval: number, host: string, port = 1883) => {
      if (!config) {
        logWrapper.running(`Starting connect benchmark, connections: ${count}, req interval: ${interval}ms`)
      } else {
        logWrapper.running(
          `Starting connect benchmark, connections: ${count}, req interval: ${interval}ms, host: ${host}, port: ${port}`,
        )
      }
    },
    sub: (
      config: boolean | string | undefined,
      count: number,
      interval: number,
      host: string,
      port = 1883,
      topic: string,
    ) => {
      if (!config) {
        logWrapper.running(
          `Starting subscribe benchmark, connections: ${count}, req interval: ${interval}ms, topic: ${topic}`,
        )
      } else {
        logWrapper.running(
          `Starting subscribe benchmark, connections: ${count}, req interval: ${interval}ms, host: ${host}, port: ${port}, topic: ${topic}`,
        )
      }
    },
    pub: (
      config: boolean | string | undefined,
      count: number,
      interval: number,
      messageInterval: number,
      host: string,
      port = 1883,
      topic: string,
      message: string,
    ) => {
      if (!config) {
        logWrapper.running(
          `Starting publish benchmark, connections: ${count}, req interval: ${interval}ms, message interval: ${messageInterval}ms`,
        )
      } else {
        logWrapper.running(
          `Starting publish benchmark, connections: ${count}, req interval: ${interval}ms, message interval: ${messageInterval}ms, host: ${host}, port: ${port}, topic: ${topic}, message: ${message}`,
        )
      }
    },
  },
  publish: (itemsPerPacket?: number) => {
    if (itemsPerPacket === undefined) {
      return {
        summary: ({ total, failed }: PublishStats) =>
          `Published total: ${total}${failed > 0 ? `, failed: ${failed}` : ''}`,
        rate: ({ total }: PublishStats, rate: number) => `Published total: ${total}, message rate: ${rate}/s`,
        finish: ({
          total,
          failed,
          sent,
          limitReached,
          limit,
          fileRead,
        }: PublishStats & {
          sent: number
          limitReached: boolean
          limit: number
          fileRead?: string
        }) => {
          if (failed > 0) return `${failed} of ${sent} messages failed to publish.`
          if (limitReached) return `All ${total} messages have been sent, reaching the limit of ${limit}.`
          return `All ${total} messages from the ${fileRead} have been successfully sent.`
        },
      }
    }
    const summary = ({ total, failed }: PublishStats) =>
      `Published total: ${total * itemsPerPacket} items (${total} packets), failed: ${failed} packets`
    return {
      summary,
      rate: (stats: PublishStats, rate: number) =>
        `${summary(stats)}, rate: ${rate * itemsPerPacket} items/s (${rate} packets/s)`,
      finish: summary,
    }
  },
  receive: (batch: boolean) => {
    if (batch) {
      const summary = ({ total, packets, failed, ordinary }: ReceiveCounts) => {
        let message = `Received total: ${total} items (${packets} batch packets)`
        if (failed > 0) message += `, failed: ${failed} packets`
        if (ordinary > 0) message += `, ordinary: ${ordinary} packets`
        return message
      }
      return {
        summary,
        rate: (counts: ReceiveCounts, rate: number) => `${summary(counts)}, rate: ${rate} items/s`,
      }
    }
    const summary = ({ total }: ReceiveCounts) => `Received total: ${total}`
    return {
      summary,
      rate: (counts: ReceiveCounts, rate: number) => `${summary(counts)}, rate: ${rate}/s`,
    }
  },
  error: (count: number, total: number, id: string, err: Error) =>
    logWrapper.fail(`[${count}/${total}] - Client ID: ${id}, ${err}`),
  close: (count: number, total: number, id: string) =>
    logWrapper.fail(`[${count}/${total}] - Client ID: ${id}, Connection closed`),
  reconnecting: (count: number, total: number, id: string) =>
    logWrapper.await(`[${count}/${total}] - Client ID: ${id}, Reconnecting...`),
  reconnected: (count: number, total: number, id: string) =>
    logWrapper.success(`[${count}/${total}] - Client ID: ${id}, Reconnected`),
  reconnectTimesLimit: (count: number, total: number, id: string) =>
    logWrapper.fail(`[${count}/${total}] - Client ID: ${id}, Exceed the maximum reconnect times limit, stop retry`),
}

const simulateLog = {
  start: {
    pub: (
      config: boolean | string | undefined,
      count: number,
      interval: number,
      messageInterval: number,
      host: string,
      port = 1883,
      topic: string,
      scenario: string,
    ) => {
      let message = `Starting publish simulation, scenario: ${scenario}, connections: ${count}, req interval: ${interval}ms, message interval: ${messageInterval}ms`
      if (config) {
        message += `, host: ${host}, port: ${port}, topic: ${topic}`
      }
      logWrapper.running(message)
    },
  },
}

export { singaleConfig, msgLog, batchLog, basicLog, benchLog, simulateLog }

export default logWrapper
