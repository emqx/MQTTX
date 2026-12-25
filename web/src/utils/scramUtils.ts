import { MqttClient, IClientOptions } from 'mqtt'
import { ScramAuth } from '@/utils/scramAuth'

export const setupScramAuth = async (
  record: ConnectionModel,
  options: IClientOptions,
): Promise<ScramAuth | undefined> => {
  // Only work with MQTT 5.0
  if (record.mqttVersion !== '5.0') {
    return undefined
  }

  const authMethod = record.properties?.authenticationMethod

  // Check if it's a supported SCRAM method
  if (authMethod !== 'SCRAM-SHA-1' && authMethod !== 'SCRAM-SHA-256' && authMethod !== 'SCRAM-SHA-512') {
    return undefined
  }

  const { username, password } = record
  if (!username || !password) throw new Error('SCRAM requires a username and password')

  const scramAuth = new ScramAuth(username, password, authMethod)
  options.properties = {
    ...options.properties,
    authenticationMethod: authMethod,
    authenticationData: scramAuth.clientFirst(),
  }
  // Only the SCRAM exchange needs the password, never the CONNECT password field.
  delete options.password
  delete options.auth
  options.manualConnect = true
  return scramAuth
}

export const setupAuthHandler = (client: MqttClient, scramAuth: ScramAuth, authMethod: string): void => {
  let challenged = false
  client.on('reconnect', () => {
    challenged = false
    client.options.properties!.authenticationData = scramAuth.clientFirst()
  })

  // MQTT.js 5.18 dispatches this same object synchronously before replaying stored messages.
  // Closing the stream alone still lets a successful CONNACK enter _onConnect.
  client.prependListener('packetreceive', (packet) => {
    if (packet.cmd !== 'connack' || packet.reasonCode !== 0) return
    if (
      packet.properties?.authenticationMethod === authMethod &&
      scramAuth.verifyServerFinal(packet.properties.authenticationData)
    )
      return

    packet.reasonCode = 0x87
    client.prependOnceListener('error', (error) => {
      error.message = 'SCRAM server proof missing or invalid'
    })
  })

  client.handleAuth = async (packet, callback) => {
    if (packet.reasonCode !== 0x18 || challenged) {
      callback(new Error('Unexpected SCRAM challenge'))
      return
    }
    challenged = true
    const stream = client.stream
    try {
      const serverAuthData = packet.properties?.authenticationData
      if (!serverAuthData) {
        callback(new Error('No authentication data from server'))
        return
      }

      const clientFinalData = await scramAuth.clientFinal(serverAuthData)
      // Web Crypto may finish after this connection has been replaced.
      if (stream !== client.stream || stream.destroyed) return
      const authResponse = {
        cmd: 'auth' as const,
        reasonCode: 0x18,
        properties: {
          authenticationMethod: authMethod,
          authenticationData: clientFinalData,
        },
      }

      callback(undefined, authResponse)
    } catch (error) {
      if (stream !== client.stream || stream.destroyed) return
      callback(error instanceof Error ? error : new Error('SCRAM authentication failed'))
    }
  }
}
