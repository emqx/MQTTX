import { expect } from 'chai'
import { createHmac, pbkdf2Sync, webcrypto } from 'crypto'
import { rejects } from 'assert'
import { MqttClient } from 'mqtt'
import { PassThrough } from 'stream'
import { setupAuthHandler } from '@/utils/scramUtils'
import { ScramAuth } from '@/utils/scramAuth'

describe('Web SCRAM authentication', () => {
  // Node 18 does not expose Web Crypto globally by default.
  const original = Object.getOwnPropertyDescriptor(globalThis, 'crypto')
  before(() => {
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: webcrypto })
  })
  after(() => {
    if (original) Object.defineProperty(globalThis, 'crypto', original)
    else Reflect.deleteProperty(globalThis, 'crypto')
  })

  const password = 'abc=123,456'
  const start = (auth: ScramAuth, iterations = '4096') => {
    const first = auth.clientFirst().toString().slice(3)
    const nonce = first.split('r=')[1] + 'server'
    const challenge = Buffer.from(`r=${nonce},s=c2FsdA==,i=${iterations}`)
    return { challenge, transcript: `${first},${challenge},c=biws,r=${nonce}` }
  }

  const serverSignature = (transcript: string) => {
    const salted = pbkdf2Sync(password, 'salt', 4096, 32, 'sha256')
    const key = createHmac('sha256', salted).update('Server Key').digest()
    return createHmac('sha256', key).update(transcript).digest()
  }

  for (const proof of ['valid', 'incorrect', 'missing']) {
    it(`checks the server signature (${proof})`, async () => {
      const auth = new ScramAuth('user', password)
      const { challenge, transcript } = start(auth)
      await auth.clientFinal(challenge)
      const signature = serverSignature(transcript)
      if (proof === 'incorrect') signature[0] ^= 1
      const data = proof === 'missing' ? undefined : Buffer.from('v=' + signature.toString('base64'))
      expect(auth.verifyServerFinal(data)).to.equal(proof === 'valid')
    })
  }

  it('enforces both iteration limits and rejects malformed counts', async () => {
    const auth = new ScramAuth('user', password)
    for (const count of ['999', '100001', '4096x']) {
      await rejects(auth.clientFinal(start(auth, count).challenge), /Invalid SCRAM iteration count/)
    }
    for (const count of ['1000', '100000']) {
      await auth.clientFinal(start(auth, count).challenge)
    }
  })

  it('invalidates the previous proof when MQTT.js reconnects', async () => {
    const auth = new ScramAuth('user', password)
    const first = start(auth)
    const client = new MqttClient(() => new PassThrough(), { manualConnect: true, protocolVersion: 5, properties: {} })
    setupAuthHandler(client, auth, 'SCRAM-SHA-256')
    await auth.clientFinal(first.challenge)
    const oldProof = Buffer.from('v=' + serverSignature(first.transcript).toString('base64'))
    client.emit('reconnect')
    expect(client.options.properties?.authenticationData?.toString()).to.match(/^n,,n=user,r=.+/)
    expect(auth.verifyServerFinal(oldProof)).to.equal(false)
  })

  it('discards Web Crypto work still in progress when a new exchange starts', async () => {
    const auth = new ScramAuth('user', password)
    const first = start(auth)
    const pending = auth.clientFinal(first.challenge)
    const next = start(auth)
    expect(next.challenge.equals(first.challenge)).to.equal(false)
    await rejects(pending, /SCRAM exchange expired/)
    await auth.clientFinal(next.challenge)
  })
})
