import { once } from 'events'
import { callbackify } from 'util'
import { Agent as HttpAgent, request as httpRequest } from 'http'
import { Agent as HttpsAgent, request as httpsRequest, RequestOptions } from 'https'
import { isIP, Socket } from 'net'
import { Duplex } from 'stream'
import { connect as connectTLS } from 'tls'
import { IClientOptions, MqttClient } from 'mqtt'
import WebSocket from 'ws'
import { SocksClient } from 'socks'
import { MqttProxyConfig, validateProxy } from './proxyConfig'

// socks exposes SOCKS5 reply codes only through its error messages.
const socksErrorCodes: Record<string, string> = {
  'Socks5 proxy rejected connection - ConnectionRefused': 'ECONNREFUSED',
  'Socks5 proxy rejected connection - NetworkUnreachable': 'ENETUNREACH',
  'Socks5 proxy rejected connection - HostUnreachable': 'EHOSTUNREACH',
  'Socks5 proxy rejected connection - TTLExpired': 'ETIMEDOUT',
  'Proxy connection timed out': 'ETIMEDOUT',
  'Socket closed': 'ECONNRESET',
}

// MQTT.js needs a synchronous stream, but the broker must not receive CONNECT until the proxy tunnel is ready.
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

async function openSocksTunnel(
  proxy: MqttProxyConfig,
  password: string,
  destination: { host: string; port: number },
  timeout: number | undefined,
  signal: AbortSignal,
): Promise<Socket> {
  const socket = new Socket({ signal })
  try {
    socket.connect(proxy.port, proxy.host)
    await once(socket, 'connect')
    await SocksClient.createConnection({
      command: 'connect',
      proxy: { type: 5, host: proxy.host, port: proxy.port, userId: proxy.username, password },
      destination,
      timeout,
      existing_socket: socket,
    })
    return socket
  } catch (error) {
    socket.destroy()
    // SocksClientError contains the full proxy credentials in its options.
    const { message, code } = error as NodeJS.ErrnoException
    throw Object.assign(new Error(`SOCKS5: ${message}`), { code: code || socksErrorCodes[message] || 'SOCKS' })
  }
}

function openHttpTunnel(
  proxy: MqttProxyConfig,
  password: string,
  authority: string,
  signal: AbortSignal,
  proxyCa?: Buffer,
): Promise<Socket> {
  const request = proxy.type === 'https' ? httpsRequest : httpRequest
  const headers: Record<string, string> = { Host: authority }
  if (proxy.username) {
    headers['Proxy-Authorization'] = 'Basic ' + Buffer.from(`${proxy.username}:${password}`).toString('base64')
  }
  return new Promise((resolve, reject) => {
    const options: RequestOptions = {
      hostname: proxy.host,
      port: proxy.port,
      method: 'CONNECT',
      path: authority,
      headers,
      agent: false,
      signal,
      // The Host header names the broker, but TLS must authenticate the proxy.
      servername: isIP(proxy.host) ? '' : proxy.host,
      rejectUnauthorized: true,
      ca: proxyCa,
    }
    const req = request(options)
    req.once('error', reject)
    req.once('connect', (response, socket, head) => {
      const status = response.statusCode!
      if (status < 200 || status >= 300) {
        socket.destroy()
        const codes: Record<number, string> = {
          408: 'ETIMEDOUT',
          502: 'ECONNREFUSED',
          503: 'EHOSTUNREACH',
          504: 'ETIMEDOUT',
        }
        const message = status === 407 ? 'Proxy authentication required (407)' : `Proxy CONNECT failed (HTTP ${status})`
        reject(Object.assign(new Error(message), { code: codes[status] || 'HTTP_PROXY' }))
        return
      }
      if (head.length) socket.unshift(head)
      resolve(socket)
    })
    req.end()
  })
}

export function connectViaProxy(
  url: string,
  options: IClientOptions,
  proxy: MqttProxyConfig,
  password: string,
  proxyCa?: Buffer,
): MqttClient {
  const { username } = proxy
  const invalid = validateProxy(proxy, password)
  if (invalid === 'proxyAddressError') throw new Error('Invalid proxy address')
  if (invalid || (username && !password)) {
    throw new Error('Invalid proxy credentials. Enter the proxy username and password.')
  }
  const target = new URL(url)
  const host = target.hostname.replace(/^\[|\]$/g, '')
  const protocol = target.protocol.slice(0, -1)
  if (protocol !== 'mqtt' && protocol !== 'mqtts' && protocol !== 'ws' && protocol !== 'wss') {
    throw new Error('Unsupported connection protocol')
  }
  const port = Number(target.port || { mqtt: 1883, mqtts: 8883, ws: 80, wss: 443 }[protocol])
  const secure = protocol === 'mqtts' || protocol === 'wss'
  let proxyTunnelPending = false
  const open = async (signal: AbortSignal): Promise<Socket> => {
    proxyTunnelPending = true
    const socket =
      proxy.type === 'http' || proxy.type === 'https'
        ? await openHttpTunnel(proxy, password, `${target.hostname}:${port}`, signal, proxyCa)
        : await openSocksTunnel(proxy, password, { host, port }, options.connectTimeout, signal)
    proxyTunnelPending = false
    try {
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
        ALPNProtocols: Array.isArray(ALPNProtocols) ? ALPNProtocols.map(String) : ALPNProtocols,
      })
    } catch (error) {
      socket.destroy()
      throw error
    }
  }

  const client = new MqttClient(
    () => {
      if (protocol === 'mqtt' || protocol === 'mqtts') return proxyStream(open)

      // Explicitly use Node's ws. The browser WebSocket implementation ignores proxy agents.
      const controller = new AbortController()
      const Agent = secure ? HttpsAgent : HttpAgent
      const agent = new (class extends Agent {
        createConnection(_options: unknown, done?: (error: Error | null, socket: Duplex) => void) {
          if (!done) throw new Error('Proxy connection requires an asynchronous HTTP agent')
          callbackify(open)(controller.signal, done)
          return undefined
        }
      })()
      const headers = options.wsOptions && 'headers' in options.wsOptions ? options.wsOptions.headers : undefined
      const ws = new WebSocket(url, options.protocolVersion === 3 ? 'mqttv3.1' : 'mqtt', { headers, agent })
      // MQTT.js ignores stream errors without a code, including rejected WebSocket upgrades.
      const onHandshakeError = (error: NodeJS.ErrnoException) => {
        // Destroying a pending stream after a timeout also closes ws and emits a cancellation error.
        if (!stream.destroyed && !error.code) error.code = 'WS_HANDSHAKE'
      }
      ws.once('error', onHandshakeError)
      ws.once('open', () => ws.off('error', onHandshakeError))
      const stream = WebSocket.createWebSocketStream(ws)
      ws.once('close', () => {
        controller.abort()
        stream.destroy()
      })
      return stream
    },
    { ...options, host, hostname: host, port, protocol },
  )
  // MQTT.js starts its CONNACK timer before the proxy handshake finishes. Reuse that deadline for the tunnel.
  client.on('error', (error) => {
    if (proxyTunnelPending && error.message === 'connack timeout') {
      Object.assign(error, { code: 'ETIMEDOUT', message: 'Proxy handshake timed out' })
    }
  })
  return client
}
