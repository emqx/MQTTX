import mqtt, { MqttClient, IClientOptions } from 'mqtt'
import Store from '@/store'
import { getClientId } from '@/utils/idGenerator'
import time from '@/utils/time'
import { getSSLFile } from '@/utils/getFiles'
import { ScramAuth } from '@/utils/scramAuth'
import { setupScramAuth, setupAuthHandler } from '@/utils/scramUtils'
import { setMQTT5Properties, setWillMQTT5Properties } from '@/utils/mqtt5Properties'
import { encodePayloadByType } from '@/utils/payloadEncoder'
import { mqttVersionDict } from '@/utils/constant'
import { hasMarker } from '@/utils/batchPublishing'

export { setMQTT5Properties, setWillMQTT5Properties }

export const getClientOptions = (record: ConnectionModel): IClientOptions => {
  const {
    clientId,
    username,
    password,
    keepalive,
    clean,
    connectTimeout,
    ssl,
    certType,
    mqttVersion,
    reconnect,
    reconnectPeriod, // reconnectPeriod = 0 disabled automatic reconnection in the client
    will,
    rejectUnauthorized,
    ALPNProtocols,
    clientIdWithTime,
  } = record
  const protocolVersion = mqttVersionDict[mqttVersion]

  const options: IClientOptions = {
    clientId,
    keepalive,
    clean,
    reconnectPeriod: reconnect ? reconnectPeriod : 0,
    protocolVersion,
  }
  options.connectTimeout = time.convertSecondsToMs(connectTimeout)
  // Append timestamp to MQTT client id
  if (clientIdWithTime) {
    const clickIconTime = Date.parse(new Date().toString())
    options.clientId = `${options.clientId}_${clickIconTime}`
  }
  // MQTT Version
  if (protocolVersion === 5 && record.properties) {
    const properties = setMQTT5Properties(record)
    if (properties && Object.keys(properties).length > 0) {
      options.properties = properties
    }
  } else if (protocolVersion === 3) {
    options.protocolId = 'MQIsdp'
  }
  // Authentication
  // MQTT 5 allows Password to be used without a Username
  // MQTT 3.1.1 requires a Username if a Password is set
  if (username !== '') {
    options.username = username
  }
  if (password !== '') {
    options.password = password
    if (username === undefined || username === '') {
      options.username = ''
    }
  }
  // SSL
  if (ssl) {
    options.rejectUnauthorized = rejectUnauthorized === undefined ? true : rejectUnauthorized
    if (ALPNProtocols) {
      options.ALPNProtocols = ALPNProtocols.replace(/[\[\] ]/g, '').split(',')
    }
    if (certType === 'self') {
      const sslRes: SSLContent | undefined = getSSLFile({
        ca: record.ca,
        cert: record.cert,
        key: record.key,
      })
      if (sslRes) {
        options.ca = sslRes.ca
        options.cert = sslRes.cert
        options.key = sslRes.key
      }
    }
  }
  // Will Message
  if (will) {
    const {
      lastWillTopic: topic,
      lastWillPayload: payload,
      lastWillPayloadType: payloadType = 'Plaintext',
      lastWillQos: qos,
      lastWillRetain: retain,
    } = will
    if (topic) {
      const batchRequested = options.properties?.userProperties?.['batch-publish'] !== undefined
      const willMarkers = protocolVersion === 5 && hasMarker(will.properties?.userProperties)
      if (
        (protocolVersion === 4 || protocolVersion === 5) &&
        (Store.getters.batchPublishEnabled || batchRequested) &&
        (topic === '$batch' || topic.startsWith('$batch/') || willMarkers)
      ) {
        throw new Error('Batch messages cannot be used as Wills.')
      }
      // Encode the payload the same way the publish box does.
      // The form already validates it; if encoding still fails, send the raw text.
      let willPayload: Buffer | string = payload
      try {
        willPayload = encodePayloadByType(payload, payloadType)
      } catch (error) {
        willPayload = payload
      }
      options.will = { topic, payload: willPayload, qos: qos as QoS, retain }
      if (protocolVersion === 5) {
        const { properties } = will
        if (properties) {
          const willProperties = setWillMQTT5Properties(properties)
          if (willProperties && Object.keys(willProperties).length > 0) {
            options.will.properties = willProperties
          }
        }
      }
    }
  }
  // Auto Resubscribe, Valid only when reconnecting
  options.resubscribe = Store.getters.autoResub
  return options
}

export const getUrl = (record: ConnectionModel): string => {
  const { host, port } = record
  const protocol = getMQTTProtocol(record)

  let url = `${protocol}://${host}:${port}`
  if (protocol === 'ws' || protocol === 'wss') {
    const path = record.path ?? ''
    url = `${url}${path.startsWith('/') ? '' : '/'}${path}`
  }
  return url
}

export const createClient = (
  record: ConnectionModel,
): Promise<{ curConnectClient: MqttClient; connectUrl: string; scramAuth?: ScramAuth }> => {
  return new Promise((resolve, reject) => {
    const options: IClientOptions = getClientOptions(record)
    const url = getUrl(record)
    // Map options.properties.topicAliasMaximum to options.topicAliasMaximum, as that is where MQTT.js looks for it.
    // TODO: remove after bug fixed in MQTT.js.
    const tempOptions = {
      ...options,
      topicAliasMaximum: options.properties ? options.properties.topicAliasMaximum : undefined,
    }
    const { password, username, protocolVersion } = tempOptions
    if (password && (username === undefined || username === '') && protocolVersion !== 5) {
      return reject(new Error('MQTT 3.1.1 requires a Username if a Password is set'))
    }

    // MQTT 5.0 Enhanced Authentication configuration
    let scramAuth: ScramAuth | undefined
    if (protocolVersion === 5 && record.properties?.authenticationMethod && record.username && record.password) {
      scramAuth = setupScramAuth(record, tempOptions)
    }

    const curConnectClient: MqttClient = mqtt.connect(url, tempOptions)

    // MQTT 5.0 Enhanced Authentication handler setup
    if (scramAuth && record.properties?.authenticationMethod) {
      setupAuthHandler(curConnectClient, scramAuth, record.properties.authenticationMethod)
    }

    return resolve({ curConnectClient, connectUrl: url, scramAuth })
  })
}

// Prevent old data from missing protocol field
export const getMQTTProtocol = (data: ConnectionModel): Protocol => {
  const { protocol, ssl } = data
  if (!protocol) {
    return ssl ? 'mqtts' : 'mqtt'
  }
  return protocol as Protocol
}

export const getDefaultRecord = (): ConnectionModel => {
  return {
    clientId: getClientId(),
    createAt: time.getNowDate(),
    updateAt: time.getNowDate(),
    name: '',
    clean: true,
    protocol: 'mqtt',
    host: 'broker.emqx.io',
    keepalive: 60,
    connectTimeout: 10,
    reconnect: true,
    reconnectPeriod: 4000,
    username: '',
    password: '',
    path: '/mqtt',
    port: 1883,
    ssl: false,
    certType: '',
    rejectUnauthorized: true,
    ALPNProtocols: '',
    ca: '',
    cert: '',
    key: '',
    mqttVersion: '5.0',
    subscriptions: [],
    messages: [],
    unreadMessageCount: 0,
    will: {
      lastWillTopic: '',
      lastWillPayload: '',
      lastWillPayloadType: 'Plaintext',
      lastWillQos: 0,
      lastWillRetain: false,
      properties: {
        willDelayInterval: undefined,
        payloadFormatIndicator: undefined,
        messageExpiryInterval: undefined,
        contentType: '',
        responseTopic: '',
        correlationData: undefined,
        userProperties: undefined,
      },
    },
    properties: {
      sessionExpiryInterval: 0,
      receiveMaximum: undefined,
      maximumPacketSize: undefined,
      topicAliasMaximum: undefined,
      requestResponseInformation: undefined,
      requestProblemInformation: undefined,
      userProperties: undefined,
      authenticationMethod: undefined,
      authenticationData: undefined,
    },
    clientIdWithTime: false,
    isCollection: false,
    parentId: null,
  }
}

export const ignoreQoS0Message = (qos: QoS): boolean => {
  return Store.getters.ignoreQoS0Message && qos === 0
}

export default {}
