import * as mqtt from 'mqtt'
import { isIP } from 'net'
import { domainToASCII } from 'url'
import type { ClientOptions } from './parse'
import { connectViaProxy } from '../shared/mqttProxy'
import { setupScramAuth, setupAuthHandler } from './scramUtils'

/**
 * Create MQTT client with enhanced authentication support
 * @param connOpts - MQTT connection options including authentication method
 * @returns MQTT client instance with SCRAM auth configured if applicable
 */
export const createMqttClient = (connOpts: ClientOptions): mqtt.MqttClient => {
  // Initialize SCRAM authentication for MQTT 5.0 enhanced auth
  let scramAuth = undefined
  const authMethod = connOpts.properties?.authenticationMethod
  if (connOpts.protocolVersion === 5 && authMethod && connOpts.username && connOpts.password) {
    scramAuth = setupScramAuth(connOpts.username, connOpts.password.toString(), authMethod, connOpts)
  }

  let client: mqtt.MqttClient
  if (connOpts.proxy) {
    const { proxy, ...options } = connOpts
    client = connectViaProxy(brokerUrl(options), options, proxy.endpoint, proxy.password, proxy.ca)
  } else {
    client = mqtt.connect(connOpts)
  }

  // Register authentication handler for SCRAM handshake
  if (scramAuth && authMethod) {
    setupAuthHandler(client, scramAuth, authMethod)
  }

  return client
}

// Match MQTT.js when a client certificate upgrades a plain transport to TLS.
function brokerUrl(options: ClientOptions): string {
  let { protocol = 'mqtt', hostname = 'localhost', port, path = '/mqtt' } = options
  if (options.cert && options.key) {
    if (protocol === 'mqtt') protocol = 'mqtts'
    if (protocol === 'ws') protocol = 'wss'
  }
  const host = isIP(hostname) === 6 ? `[${hostname}]` : domainToASCII(hostname)
  const suffix = protocol === 'ws' || protocol === 'wss' ? (path.startsWith('/') ? path : '/' + path) : ''
  return `${protocol}://${host}${port === undefined ? '' : ':' + port}${suffix}`
}
