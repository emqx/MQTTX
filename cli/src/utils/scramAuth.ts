import * as crypto from 'crypto'
import * as pbkdf2 from 'pbkdf2'

export type ScramAlgorithm = 'SCRAM-SHA-1' | 'SCRAM-SHA-256' | 'SCRAM-SHA-512'

export class ScramAuth {
  private username: string
  private password: string
  private algorithm: ScramAlgorithm
  private clientNonce = ''
  private clientFirstMessage: string = ''
  private serverSignature?: Buffer

  constructor(username: string, password: string, algorithm: ScramAlgorithm = 'SCRAM-SHA-256') {
    this.username = username
    this.password = password
    this.algorithm = algorithm
  }

  private getHashFunction(): string {
    switch (this.algorithm) {
      case 'SCRAM-SHA-1':
        return 'sha1'
      case 'SCRAM-SHA-256':
        return 'sha256'
      case 'SCRAM-SHA-512':
        return 'sha512'
      default:
        throw new Error(`Unsupported algorithm: ${this.algorithm}`)
    }
  }

  private getHashLength(): number {
    switch (this.algorithm) {
      case 'SCRAM-SHA-1':
        return 20
      case 'SCRAM-SHA-256':
        return 32
      case 'SCRAM-SHA-512':
        return 64
      default:
        throw new Error(`Unsupported algorithm: ${this.algorithm}`)
    }
  }

  clientFirst(): Buffer {
    this.serverSignature = undefined
    this.clientNonce = crypto.randomBytes(32).toString('base64')
    // SCRAM escapes delimiters in the username field only.
    const escapedUsername = this.username.replace(/=/g, '=3D').replace(/,/g, '=2C')
    this.clientFirstMessage = `n,,n=${escapedUsername},r=${this.clientNonce}`
    return Buffer.from(this.clientFirstMessage)
  }

  clientFinal(serverFirstData: Buffer): Buffer {
    const serverFirst = Buffer.from(serverFirstData).toString()
    const fields = new Map<string, string>()
    for (const attribute of serverFirst.split(',')) {
      const key = attribute[0]
      if (!/^[a-zA-Z]=./.test(attribute) || key === 'm' || fields.has(key)) {
        throw new Error('Invalid SCRAM server attributes')
      }
      fields.set(key, attribute.slice(2))
    }

    const fullNonce = fields.get('r')
    if (!fullNonce?.startsWith(this.clientNonce) || fullNonce === this.clientNonce || !/^[!-~]+$/.test(fullNonce)) {
      throw new Error('Invalid server nonce')
    }
    const encodedSalt = fields.get('s')
    const salt = Buffer.from(encodedSalt ?? '', 'base64')
    if (!salt.length || salt.toString('base64') !== encodedSalt) {
      throw new Error('Invalid SCRAM salt')
    }
    const iterations = fields.get('i')
    const iterationCount = Number(iterations)
    // Keep legacy 1,000-round brokers working while bounding work before PBKDF2.
    if (!iterations || !/^[1-9][0-9]*$/.test(iterations) || iterationCount < 1000 || iterationCount > 100000) {
      throw new Error('Invalid SCRAM iteration count (expected 1000–100000)')
    }

    // Calculate saltedPassword
    const hashFunc = this.getHashFunction()
    const hashLength = this.getHashLength()
    const saltedPassword = Buffer.from(pbkdf2.pbkdf2Sync(this.password, salt, iterationCount, hashLength, hashFunc))

    // Calculate keys
    const clientKey = crypto.createHmac(hashFunc, saltedPassword).update('Client Key').digest()
    const storedKey = crypto.createHash(hashFunc).update(clientKey).digest()

    // Build auth message
    const clientFinalWithoutProof = `c=biws,r=${fullNonce}`
    const authMessage = `${this.clientFirstMessage.substring(3)},${serverFirst},${clientFinalWithoutProof}`

    // Calculate client proof
    const clientSignature = crypto.createHmac(hashFunc, storedKey).update(authMessage).digest()
    const clientProof = Buffer.alloc(clientKey.length)
    for (let i = 0; i < clientKey.length; i++) {
      clientProof[i] = clientKey[i] ^ clientSignature[i]
    }

    const serverKey = crypto.createHmac(hashFunc, saltedPassword).update('Server Key').digest()
    this.serverSignature = crypto.createHmac(hashFunc, serverKey).update(authMessage).digest()

    // Build final message
    const clientFinalMessage = `${clientFinalWithoutProof},p=${clientProof.toString('base64')}`
    return Buffer.from(clientFinalMessage)
  }

  verifyServerFinal(data?: Buffer): boolean {
    const expected = this.serverSignature
    this.serverSignature = undefined
    if (!expected || !data) return false

    const [verifier, ...extensions] = Buffer.from(data).toString().split(',')
    if (!verifier.startsWith('v=') || extensions.some((attr) => !/^[a-zA-Z]=./.test(attr) || /^[vem]=/.test(attr))) {
      return false
    }
    const encoded = verifier.slice(2)
    const actual = Buffer.from(encoded, 'base64')
    if (actual.length !== expected.length || actual.toString('base64') !== encoded) return false
    return crypto.timingSafeEqual(actual, expected)
  }
}
