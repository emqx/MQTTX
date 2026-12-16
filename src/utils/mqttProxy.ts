import { once } from 'events'
import { Agent as HttpAgent } from 'http'
import { Agent as HttpsAgent } from 'https'
import { isIP, Socket } from 'net'
import { Duplex } from 'stream'
import { connect as connectTLS } from 'tls'
import { IClientOptions, MqttClient } from 'mqtt'
import WebSocket from 'ws'
import { SocksClient } from 'socks'
import { validateSocksProxy } from './socksProxyConfig'

// socks exposes SOCKS5 reply codes only through its error messages.
const socksErrorCodes: Record<string, string> = {
  'Socks5 proxy rejected connection - ConnectionRefused': 'ECONNREFUSED',
  'Socks5 proxy rejected connection - NetworkUnreachable': 'ENETUNREACH',
  'Socks5 proxy rejected connection - HostUnreachable': 'EHOSTUNREACH',
  'Socks5 proxy rejected connection - TTLExpired': 'ETIMEDOUT',
  'Proxy connection timed out': 'ETIMEDOUT',
  'Socket closed': 'ECONNRESET',
}

// MQTT.js needs a synchronous stream, but the broker must not receive CONNECT until SOCKS negotiation succeeds.
function proxyStream(open: (signal: AbortSignal) => Promise<Socket>): Duplex {
  const controller = new AbortController()
  let socket: Socket
  const stream = new Duplex({
    read() {
      socket?.resume()
    },
    write(chunk, encoding, done) {
      socket.write(chunk, encoding, done)
    },
    final(done) {
      socket.end(done)
    },
    destroy(error, done) {
      controller.abort()
      socket?.destroy()
      done(error)
    },
  })
  stream.cork()
  open(controller.signal).then(
    (connected) => {
      if (stream.destroyed) return connected.destroy()
      socket = connected
      socket.on('data', (data) => {
        if (!stream.push(data)) socket.pause()
      })
      socket.once('end', () => stream.push(null))
      socket.once('close', () => stream.destroy())
      socket.once('error', (error) => stream.destroy(error))
      stream.uncork()
    },
    (error) => stream.destroy(error),
  )
  return stream
}

export function connectViaSocks(
  url: string,
  options: IClientOptions,
  proxy: SocksProxyConfig,
  password: string,
): MqttClient {
  const { username } = proxy
  const invalid = validateSocksProxy(proxy, password)
  if (invalid === 'proxyAddressError') throw new Error('Invalid SOCKS5 proxy address')
  if (invalid || (username && !password)) {
    throw new Error('Invalid SOCKS5 credentials. Edit the connection and enter the proxy username and password.')
  }
  const target = new URL(url)
  const host = target.hostname.replace(/^\[|\]$/g, '')
  const protocol = target.protocol.slice(0, -1)
  if (protocol !== 'mqtt' && protocol !== 'mqtts' && protocol !== 'ws' && protocol !== 'wss') {
    throw new Error('Unsupported SOCKS5 connection protocol')
  }
  const port = Number(target.port || { mqtt: 1883, mqtts: 8883, ws: 80, wss: 443 }[protocol])
  const secure = protocol === 'mqtts' || protocol === 'wss'
  const open = async (signal: AbortSignal): Promise<Socket> => {
    const socket = new Socket({ signal })
    try {
      socket.connect(proxy.port, proxy.host)
      await once(socket, 'connect')
      await SocksClient.createConnection({
        command: 'connect',
        proxy: { type: 5, host: proxy.host, port: proxy.port, userId: username, password },
        destination: { host, port },
        timeout: options.connectTimeout,
        existing_socket: socket,
      })
      if (!secure) return socket
      const { ca, cert, key, rejectUnauthorized, ALPNProtocols } = options
      return connectTLS({
        socket,
        host,
        servername: isIP(host) ? undefined : host,
        ca,
        cert,
        key,
        rejectUnauthorized,
        ALPNProtocols,
      })
    } catch (error) {
      socket.destroy()
      // SocksClientError contains the full proxy credentials in its options.
      const { message, code } = error as NodeJS.ErrnoException
      throw Object.assign(new Error(`SOCKS5: ${message}`), { code: code || socksErrorCodes[message] || 'SOCKS' })
    }
  }

  return new MqttClient(
    () => {
      if (protocol === 'mqtt' || protocol === 'mqtts') return proxyStream(open)

      // Explicitly use Node's ws. The browser WebSocket implementation ignores proxy agents.
      const controller = new AbortController()
      const Agent = secure ? HttpsAgent : HttpAgent
      const agent = new (class extends Agent {
        createConnection(_options: unknown, done: (error: Error | null, socket?: Socket) => void) {
          open(controller.signal).then((socket) => done(null, socket), done)
        }
      })()
      const ws = new WebSocket(url, options.protocolVersion === 3 ? 'mqttv3.1' : 'mqtt', { agent })
      const stream = WebSocket.createWebSocketStream(ws)
      ws.once('close', () => {
        controller.abort()
        stream.destroy()
      })
      return stream
    },
    { ...options, host, hostname: host, port, protocol },
  )
}
