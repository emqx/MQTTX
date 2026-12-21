import { expect } from 'chai'
import { MqttClient, IConnackPacket, IPublishPacket } from 'mqtt'
import { generate, Packet } from 'mqtt-packet'
import { Duplex } from 'stream'
import { batchPublishLimit, createBatchSessionGuard, publishQos1Batch } from '@/utils/batchSession'
import { getClientOptions, getDefaultRecord } from '@/utils/mqttUtils'

const offer = { userProperties: { 'batch-publish': 'v1' } }
const markers = { userProperties: { 'batch-format': 'v1', 'batch-size': '1' } }

// Keep MQTT.js's real in-memory publish store across transport failures.
async function session(
  protocolVersion: 4 | 5 = 5,
  { present = false, negotiate = true, reconnectPeriod = 60000 } = {},
) {
  let socket!: Duplex
  const client = new MqttClient(
    () => {
      socket = new Duplex({
        read() {},
        write(_chunk, _encoding, done) {
          done()
        },
      })
      return socket
    },
    {
      protocolVersion,
      clientId: 'batch-session',
      clean: false,
      reconnectPeriod,
      keepalive: 0,
      properties: protocolVersion === 5 ? { sessionExpiryInterval: 3600, ...(negotiate && offer) } : undefined,
    },
  )
  const sent: IPublishPacket[] = []
  const results: (string | undefined)[] = []
  const resume = createBatchSessionGuard(client, () => 'unknown')
  client.on('packetreceive', (packet) => {
    if (packet.cmd === 'connack') resume(packet)
  })
  client.on('packetsend', (packet) => {
    if (packet.cmd === 'publish') sent.push(packet)
  })
  const receive = async (packet: Packet) => {
    const received = new Promise<void>((resolve) => client.once('packetreceive', () => resolve()))
    socket.push(generate(packet, { protocolVersion }))
    await received
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  const connack = (sessionPresent: boolean, properties?: IConnackPacket['properties'], reasonCode = 0) =>
    receive({ cmd: 'connack', sessionPresent, returnCode: 0, reasonCode, properties })
  await connack(present, negotiate ? offer : undefined)
  const close = async () => {
    const closed = new Promise<void>((resolve) => client.once('close', () => resolve()))
    socket.destroy()
    await closed
  }
  return {
    client,
    close,
    sent,
    results,
    publish(retain = false) {
      publishQos1Batch(
        client,
        protocolVersion === 5 ? 'demo' : '$batch/1/demo',
        Buffer.from([1, 65]),
        { qos: 1, properties: markers, retain },
        (error) => results.push(error?.message),
      )
    },
    async reconnect(present: boolean, properties: IConnackPacket['properties'] = offer, reasonCode = 0) {
      if (!socket.destroyed) await close()
      client.reconnect({ outgoingStore: client.outgoingStore, incomingStore: client.incomingStore })
      await connack(present, properties, reasonCode)
    },
    ack: (reasonCode = 0) => receive({ cmd: 'puback', reasonCode, messageId: sent[0].messageId }),
  }
}

describe('Desktop batch session recovery', () => {
  it('checks current CONNACK limits and releases credit on acknowledgment', async () => {
    const { client, publish, reconnect, ack } = await session()
    const packet = { topic: 'demo', qos: 1, retain: false }
    const aliased = { ...packet, properties: { topicAlias: 1 } }
    expect(batchPublishLimit(client, aliased)).to.equal('Topic Alias Maximum')
    await reconnect(true, { ...offer, maximumQoS: 0, retainAvailable: false })
    expect(batchPublishLimit(client, packet)).to.equal('Maximum QoS')
    expect(batchPublishLimit(client, { ...packet, qos: 0, retain: true })).to.equal('Retain Available')
    await reconnect(true, { ...offer, topicAliasMaximum: 1, receiveMaximum: 1 })
    expect(batchPublishLimit(client, aliased)).to.equal(undefined)
    publish()
    expect(batchPublishLimit(client, packet)).to.equal('Receive Maximum')
    expect(batchPublishLimit(client, { ...packet, qos: 0 })).to.equal(undefined)
    await ack()
    expect(batchPublishLimit(client, packet)).to.equal(undefined)
    client.publish('ordinary', 'payload', { qos: 1 })
    expect(batchPublishLimit(client, packet)).to.equal('Receive Maximum')
    client.end(true)
  })

  it('rejects a first CONNACK resuming an unknown batch session even when negotiation succeeds', async () => {
    const { client } = await session(5, { present: true })
    expect(client.disconnecting).to.equal(true)
    const ordinary = await session(5, { present: true, negotiate: false })
    expect(ordinary.client.connected).to.equal(true)
    ordinary.client.end(true)
  })

  it('reports unknown exactly once on final close or explicit shutdown', async () => {
    for (const reconnectPeriod of [0, 60000]) {
      const { client, results, close, publish } = await session(5, { reconnectPeriod })
      publish()
      if (!reconnectPeriod) {
        await close()
        expect(results).to.deep.equal(['unknown'])
      }
      await new Promise<void>((resolve) => client.end(true, {}, () => resolve()))
      expect(results).to.deep.equal(['unknown'])
    }
  })

  it('withdraws outstanding batches before MQTT 5 replay on session loss and leaves manual sends alone', async () => {
    const { client, sent, results, publish, reconnect } = await session()
    publish()
    client.publish('manual', 'payload', { qos: 1, properties: markers })
    await reconnect(false)
    expect(results).to.deep.equal(['unknown'])
    expect(sent.map((packet) => packet.topic)).to.deep.equal(['demo', 'manual', 'manual'])
    client.end(true)
  })

  for (const version of [4, 5] as const) {
    it(`replays the original packet with DUP for protocol version ${version}`, async () => {
      const { client, sent, results, publish, reconnect, ack } = await session(version)
      publish()
      await reconnect(version === 5)
      expect(sent).to.have.length(2)
      expect(sent[0].dup).to.equal(false)
      expect(sent[1]).to.deep.equal({ ...sent[0], dup: true })
      await ack()
      expect(results).to.deep.equal([undefined])
      client.end(true)
    })
  }

  it('pins selection before publishing the first batch', async () => {
    const { client, reconnect } = await session()
    await reconnect(true, {})
    expect(client.disconnecting).to.equal(true)
  })

  it('keeps the pending exchange across a refused CONNACK', async () => {
    const { client, sent, results, publish, reconnect, ack } = await session()
    // Mirror Desktop's normal connection-error policy unless the guard already closed the transport.
    client.once('error', () => {
      if (!client.disconnecting) client.end(true)
    })
    publish()
    await reconnect(false, {}, 0x88)
    expect(client.connected).to.equal(false)
    expect(sent).to.have.length(1)
    expect(results).to.deep.equal([])
    await reconnect(true)
    expect(sent[1]).to.deep.equal({ ...sent[0], dup: true })
    await ack()
    expect(results).to.deep.equal([undefined])
    client.end(true)
  })

  for (const properties of [
    {},
    { ...offer, maximumQoS: 0 },
    { ...offer, retainAvailable: false },
    { ...offer, maximumPacketSize: 1 },
  ]) {
    it(`defers replay until a compatible resume after ${JSON.stringify(properties)}`, async () => {
      const { client, sent, results, publish, reconnect, ack } = await session()
      publish(true)
      await reconnect(true, properties)
      expect(client.connected).to.equal(false)
      expect(sent).to.have.length(1)
      expect(results).to.deep.equal(['unknown'])
      await reconnect(true)
      expect(sent[1]).to.deep.equal({ ...sent[0], dup: true })
      await ack()
      expect(results).to.deep.equal(['unknown'])
      client.end(true)
    })
  }

  it('does not report success after a negative PUBACK', async () => {
    const { client, sent, results, publish, reconnect, ack } = await session()
    publish()
    await ack(0x83)
    await reconnect(true)
    expect(results).to.have.length(1)
    expect(results[0]).to.include('Publish error')
    expect(sent).to.have.length(1)
    client.end(true)
  })

  it('blocks batch Wills on connections requesting batch negotiation', () => {
    const record = getDefaultRecord()
    record.will!.lastWillTopic = '$batch/1/demo'
    expect(getClientOptions(record).will?.topic).to.equal('$batch/1/demo')
    record.properties = offer
    expect(() => getClientOptions(record)).to.throw('Wills')
    record.will!.lastWillTopic = 'demo'
    expect(getClientOptions(record).will?.topic).to.equal('demo')
    record.will!.properties = markers
    expect(() => getClientOptions(record)).to.throw('Wills')
  })
})
