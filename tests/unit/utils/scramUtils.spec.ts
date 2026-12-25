import { EventEmitter, once } from 'events'
import { createHmac, pbkdf2Sync } from 'crypto'
import { MqttClient, IClientOptions } from 'mqtt'
import { generate } from 'mqtt-packet'
import { Duplex } from 'stream'
import { expect } from 'chai'
import { setupScramAuth, setupAuthHandler } from '@/utils/scramUtils'
import { connectionErrorSummary } from '@/utils/ai/agent/connectionBridge'
import { ScramAuth } from '@/utils/scramAuth'

describe('scramUtils', () => {
  describe('setupScramAuth', () => {
    let mockRecord: ConnectionModel
    let mockOptions: any

    beforeEach(() => {
      mockRecord = {
        username: 'testuser',
        password: 'testpass',
        properties: {
          authenticationMethod: 'SCRAM-SHA-256',
        },
      } as ConnectionModel

      mockOptions = {
        protocolVersion: 5,
        properties: {},
      }
    })

    it('should return undefined for non-MQTT5', () => {
      mockOptions.protocolVersion = 4
      const result = setupScramAuth(mockRecord, mockOptions)
      expect(result).to.be.undefined
    })

    it('should return undefined when no auth method', () => {
      mockRecord.properties!.authenticationMethod = undefined
      const result = setupScramAuth(mockRecord, mockOptions)
      expect(result).to.be.undefined
    })

    for (const field of ['username', 'password'] as const) {
      it(`should reject an empty ${field}`, () => {
        mockRecord[field] = ''
        expect(() => setupScramAuth(mockRecord, mockOptions)).to.throw('SCRAM requires')
      })
    }

    it('should return undefined for unsupported auth method', () => {
      mockRecord.properties!.authenticationMethod = 'PLAIN'
      const result = setupScramAuth(mockRecord, mockOptions)
      expect(result).to.be.undefined
    })

    it('should create ScramAuth for SCRAM-SHA-1', () => {
      mockRecord.properties!.authenticationMethod = 'SCRAM-SHA-1'
      const result = setupScramAuth(mockRecord, mockOptions)
      expect(result).to.be.instanceOf(ScramAuth)
    })

    it('should create ScramAuth for SCRAM-SHA-256', () => {
      mockRecord.properties!.authenticationMethod = 'SCRAM-SHA-256'
      const result = setupScramAuth(mockRecord, mockOptions)
      expect(result).to.be.instanceOf(ScramAuth)
    })

    it('should create ScramAuth for SCRAM-SHA-512', () => {
      mockRecord.properties!.authenticationMethod = 'SCRAM-SHA-512'
      const result = setupScramAuth(mockRecord, mockOptions)
      expect(result).to.be.instanceOf(ScramAuth)
    })

    it('should set authentication properties in options', () => {
      const result = setupScramAuth(mockRecord, mockOptions)
      expect(result).to.be.instanceOf(ScramAuth)
      expect(mockOptions.properties.authenticationMethod).to.equal('SCRAM-SHA-256')
      expect(mockOptions.properties.authenticationData).to.be.instanceOf(Buffer)
    })

    it('should create properties object if not exists', () => {
      delete mockOptions.properties
      const result = setupScramAuth(mockRecord, mockOptions)
      expect(result).to.be.instanceOf(ScramAuth)
      expect(mockOptions.properties).to.be.an('object')
      expect(mockOptions.properties.authenticationMethod).to.equal('SCRAM-SHA-256')
    })
  })

  describe('setupAuthHandler', () => {
    let mockClient: any
    let mockScramAuth: any
    let authMethod: string
    let clientFinalCalled: boolean
    let clientFinalArgs: any[]

    beforeEach(() => {
      clientFinalCalled = false
      clientFinalArgs = []

      mockClient = new EventEmitter()
      mockScramAuth = {
        clientFinal: (data: Buffer) => {
          clientFinalCalled = true
          clientFinalArgs.push(data)
          return Buffer.from('final-response')
        },
      }
      authMethod = 'SCRAM-SHA-256'
    })

    it('should set handleAuth function on client', () => {
      setupAuthHandler(mockClient, mockScramAuth, authMethod)
      expect(mockClient.handleAuth).to.be.a('function')
    })

    it('should handle auth packet correctly', () => {
      setupAuthHandler(mockClient, mockScramAuth, authMethod)

      const mockPacket = {
        reasonCode: 0x18,
        properties: {
          authenticationData: Buffer.from('server-data'),
        },
      }
      let callbackError: any = undefined
      let callbackResponse: any = undefined
      const mockCallback = (error: any, response: any) => {
        callbackError = error
        callbackResponse = response
      }

      mockClient.handleAuth(mockPacket, mockCallback)

      expect(clientFinalCalled).to.be.true
      expect(clientFinalArgs).to.have.lengthOf(1)
      expect(clientFinalArgs[0]).to.deep.equal(mockPacket.properties.authenticationData)

      expect(callbackError).to.be.undefined // no error
      expect(callbackResponse).to.be.an('object') // auth response
      expect(callbackResponse.cmd).to.equal('auth')
      expect(callbackResponse.reasonCode).to.equal(0x18)
      expect(callbackResponse.properties.authenticationMethod).to.equal(authMethod)
      expect(callbackResponse.properties.authenticationData).to.be.instanceOf(Buffer)
    })

    it('should handle missing authentication data', () => {
      setupAuthHandler(mockClient, mockScramAuth, authMethod)

      const mockPacket = {
        reasonCode: 0x18,
        properties: {},
      }
      let callbackError: any = undefined
      let callbackResponse: any = undefined
      const mockCallback = (error: any, response: any) => {
        callbackError = error
        callbackResponse = response
      }

      mockClient.handleAuth(mockPacket, mockCallback)

      expect(callbackError).to.be.instanceOf(Error)
      expect(callbackError.message).to.equal('No authentication data from server')
    })

    it('should handle ScramAuth clientFinal error', () => {
      mockScramAuth.clientFinal = () => {
        throw new Error('SCRAM error')
      }
      setupAuthHandler(mockClient, mockScramAuth, authMethod)

      const mockPacket = {
        reasonCode: 0x18,
        properties: {
          authenticationData: Buffer.from('server-data'),
        },
      }
      let callbackError: any = undefined
      let callbackResponse: any = undefined
      const mockCallback = (error: any, response: any) => {
        callbackError = error
        callbackResponse = response
      }

      mockClient.handleAuth(mockPacket, mockCallback)

      expect(callbackError).to.be.instanceOf(Error)
      expect(callbackError.message).to.equal('SCRAM error')
    })

    it('should handle unknown error types', () => {
      mockScramAuth.clientFinal = () => {
        throw 'string error'
      }
      setupAuthHandler(mockClient, mockScramAuth, authMethod)

      const mockPacket = {
        reasonCode: 0x18,
        properties: {
          authenticationData: Buffer.from('server-data'),
        },
      }
      let callbackError: any = undefined
      let callbackResponse: any = undefined
      const mockCallback = (error: any, response: any) => {
        callbackError = error
        callbackResponse = response
      }

      mockClient.handleAuth(mockPacket, mockCallback)

      expect(callbackError).to.be.instanceOf(Error)
      expect(callbackError.message).to.equal('SCRAM authentication failed')
    })
  })
})

describe('MQTT.js SCRAM handshake', () => {
  for (const proof of ['valid', 'incorrect', 'missing', 'broker refusal']) {
    it(`checks the server response before releasing queued messages (${proof})`, async () => {
      const authenticationMethod = 'SCRAM-SHA-256'
      const password = 'abc=123,456'
      const record = { username: 'user', password, properties: { authenticationMethod } } as ConnectionModel
      const options: IClientOptions = {
        protocolVersion: 5,
        password: record.password,
        reconnectPeriod: 0,
        keepalive: 0,
      }
      const auth = setupScramAuth(record, options)!
      expect(options).not.to.have.property('password')
      const socket = new Duplex({
        read() {},
        write(_chunk, _encoding, done) {
          done()
        },
      })
      const client = new MqttClient(() => socket, options)
      setupAuthHandler(client, auth, authenticationMethod)
      const sent: string[] = []
      client.on('packetsend', ({ cmd }) => sent.push(cmd))
      client.connect()
      try {
        client.publish('test', 'queued')
        const first = options.properties!.authenticationData!.toString().slice(3)
        const nonce = first.split('r=')[1] + 'server'
        const challenge = `r=${nonce},s=c2FsdA==,i=4096`
        const response = once(client, 'packetsend')
        socket.push(
          generate(
            {
              cmd: 'auth',
              reasonCode: 0x18,
              properties: { authenticationMethod, authenticationData: Buffer.from(challenge) },
            },
            { protocolVersion: 5 },
          ),
        )
        await response
        const salted = pbkdf2Sync(password, 'salt', 4096, 32, 'sha256')
        const key = createHmac('sha256', salted).update('Server Key').digest()
        const signature = createHmac('sha256', key).update(`${first},${challenge},c=biws,r=${nonce}`).digest()
        if (proof === 'incorrect') signature[0] ^= 1
        const properties =
          proof === 'missing'
            ? { authenticationMethod }
            : { authenticationMethod, authenticationData: Buffer.from('v=' + signature.toString('base64')) }
        const reasonCode = proof === 'broker refusal' ? 0x87 : 0
        const received = once(client, 'packetreceive')
        const result = once(client, proof === 'valid' ? 'connect' : 'error')
        socket.push(
          generate(
            { cmd: 'connack', sessionPresent: false, returnCode: 0, reasonCode, properties },
            { protocolVersion: 5 },
          ),
        )
        const [event] = await result
        expect(client.connected).to.equal(proof === 'valid')
        expect(sent.includes('publish')).to.equal(proof === 'valid')
        const [packet] = await received
        if (proof === 'broker refusal') {
          expect(connectionErrorSummary(event)).to.equal('MQTT reason code 135')
          expect(packet).not.to.have.property('scramVerificationFailed')
        } else if (proof !== 'valid') {
          expect(event.message).to.contain('SCRAM server proof')
          expect(connectionErrorSummary(event)).to.equal('SCRAM_SERVER_PROOF_INVALID')
          expect(packet.scramVerificationFailed).to.equal(true)
        }
      } finally {
        client.end(true)
      }
    })
  }
})
