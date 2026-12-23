import { expect } from 'chai'
import http from 'http'
import net, { AddressInfo } from 'net'
import path from 'path'
import { createRequire } from 'module'
import type { MqttClient, IClientOptions } from 'mqtt'
import { onWebSocketRefused } from '@/utils/webSocketErrors'

// The test bundle would select the browser transport of MQTT.js. The app uses the Node.js one.
const mqtt = createRequire(path.join(process.cwd(), 'package.json'))('mqtt')

describe('WebSocket connection errors', () => {
  let server: net.Server
  let client: MqttClient
  const sockets: net.Socket[] = []

  const connect = async (options: IClientOptions, protocol = 'ws') => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const reasons: string[] = []
    const { port } = server.address() as AddressInfo
    client = mqtt.connect(`${protocol}://127.0.0.1:${port}/wrong`, options)
    client.on('error', () => {})
    onWebSocketRefused(client, (reason) => reasons.push(reason))
    return reasons
  }
  const next = (event: string) => new Promise<void>((resolve) => client.once(event as any, () => resolve()))

  afterEach(async () => {
    await new Promise<void>((resolve) => client.end(true, {}, () => resolve()))
    sockets.splice(0).forEach((socket) => socket.destroy())
    await new Promise((resolve) => server.close(resolve))
  })

  it('reports a wrong path', async () => {
    server = http.createServer((_, response) => response.writeHead(404).end())
    const reasons = await connect({ reconnectPeriod: 0 })
    await next('close')
    expect(reasons).to.deep.equal(['Unexpected server response: 404'])
  })

  it('reports a changed reason once while MQTT.js keeps reconnecting', async () => {
    const statuses = [503, 503, 404]
    server = http.createServer((_, response) => response.writeHead(statuses.shift() ?? 404).end())
    const reasons = await connect({ reconnectPeriod: 5 })
    for (let attempt = 0; attempt < 4; attempt++) await next('close')
    expect(reasons).to.deep.equal(['Unexpected server response: 503', 'Unexpected server response: 404'])
  })

  it('stays silent when the connection times out or is cancelled', async () => {
    server = net.createServer((socket) => sockets.push(socket.on('error', () => {})))
    const reasons = await connect({ reconnectPeriod: 5, connectTimeout: 30 })
    await next('reconnect')
    client.end(true)
    await next('end')
    expect(reasons).to.deep.equal([])
  })

  it('leaves errors with a code to MQTT.js', async () => {
    server = net.createServer((socket) => socket.destroy())
    const reasons = await connect({ reconnectPeriod: 0 })
    await next('close')
    expect(reasons).to.deep.equal([])
  })
})
