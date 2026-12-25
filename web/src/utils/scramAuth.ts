export type ScramAlgorithm = 'SCRAM-SHA-1' | 'SCRAM-SHA-256' | 'SCRAM-SHA-512'

export class ScramAuth {
  private username: string
  private password: string
  private algorithm: ScramAlgorithm
  private clientNonce = ''
  private clientFirstMessage = ''
  private serverSignature?: Buffer

  constructor(username: string, password: string, algorithm: ScramAlgorithm = 'SCRAM-SHA-256') {
    this.username = username
    this.password = password
    this.algorithm = algorithm
  }

  private generateNonce(): string {
    // Generate a random nonce for browser environment
    const array = new Uint8Array(32)
    crypto.getRandomValues(array)
    return btoa(String.fromCharCode(...array))
  }

  private getHashFunction(): string {
    switch (this.algorithm) {
      case 'SCRAM-SHA-1':
        return 'SHA-1'
      case 'SCRAM-SHA-256':
        return 'SHA-256'
      case 'SCRAM-SHA-512':
        return 'SHA-512'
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

  private async pbkdf2(
    password: string,
    salt: ArrayBuffer,
    iterations: number,
    keyLength: number,
    hashAlg: string,
  ): Promise<ArrayBuffer> {
    const encoder = new TextEncoder()
    const passwordKey = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits'])

    return crypto.subtle.deriveBits(
      {
        name: 'PBKDF2',
        salt: salt,
        iterations: iterations,
        hash: hashAlg,
      },
      passwordKey,
      keyLength * 8,
    )
  }

  private async hmac(key: ArrayBuffer, data: string, hashAlg: string): Promise<ArrayBuffer> {
    const encoder = new TextEncoder()
    const cryptoKey = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: hashAlg }, false, ['sign'])
    return crypto.subtle.sign('HMAC', cryptoKey, encoder.encode(data))
  }

  private async hash(data: ArrayBuffer, hashAlg: string): Promise<ArrayBuffer> {
    return crypto.subtle.digest(hashAlg, data)
  }

  private arrayBufferToBase64(buffer: ArrayBuffer): string {
    const bytes = new Uint8Array(buffer)
    let binary = ''
    for (let i = 0; i < bytes.byteLength; i++) {
      binary += String.fromCharCode(bytes[i])
    }
    return btoa(binary)
  }

  clientFirst(): Buffer {
    this.serverSignature = undefined
    this.clientNonce = this.generateNonce()
    // SCRAM escapes delimiters in the username field only.
    const escapedUsername = this.username.replace(/=/g, '=3D').replace(/,/g, '=2C')
    this.clientFirstMessage = `n,,n=${escapedUsername},r=${this.clientNonce}`
    return Buffer.from(this.clientFirstMessage)
  }

  async clientFinal(serverFirstData: Buffer): Promise<Buffer> {
    const first = this.clientFirstMessage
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
    const saltedPassword = await this.pbkdf2(
      this.password,
      Uint8Array.from(salt).buffer,
      iterationCount,
      hashLength,
      hashFunc,
    )

    // Calculate keys
    const clientKey = await this.hmac(saltedPassword, 'Client Key', hashFunc)
    const storedKey = await this.hash(clientKey, hashFunc)

    // Build auth message
    const clientFinalWithoutProof = `c=biws,r=${fullNonce}`
    const authMessage = `${first.substring(3)},${serverFirst},${clientFinalWithoutProof}`

    // Calculate client proof
    const clientSignature = await this.hmac(storedKey, authMessage, hashFunc)
    const clientKeyBytes = new Uint8Array(clientKey)
    const clientSignatureBytes = new Uint8Array(clientSignature)
    const clientProof = new Uint8Array(clientKeyBytes.length)

    for (let i = 0; i < clientKeyBytes.length; i++) {
      clientProof[i] = clientKeyBytes[i] ^ clientSignatureBytes[i]
    }

    const serverKey = await this.hmac(saltedPassword, 'Server Key', hashFunc)
    const signature = await this.hmac(serverKey, authMessage, hashFunc)
    if (first !== this.clientFirstMessage) throw new Error('SCRAM exchange expired')
    this.serverSignature = Buffer.from(signature)

    // Build final message
    const clientFinalMessage = `${clientFinalWithoutProof},p=${this.arrayBufferToBase64(clientProof.buffer)}`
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
    let difference = 0
    for (let i = 0; i < expected.length; i++) difference |= actual[i] ^ expected[i]
    return difference === 0
  }
}
