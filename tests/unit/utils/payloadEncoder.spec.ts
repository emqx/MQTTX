import { expect } from 'chai'
import cbor from 'cbor'
import { unpack } from 'msgpackr'
import {
  decodePayloadByType,
  encodePayloadByType,
  payloadTypeOptions,
  payloadTypeToEditorLang,
  validatePayloadByType,
  willPayloadTypeOptions,
  batchPayloadTypeOptions,
} from '@/utils/payloadEncoder'

describe('payloadEncoder', () => {
  it('lists the payload types in order', () => {
    expect(payloadTypeOptions).to.deep.equal(['Plaintext', 'JSON', 'Base64', 'Hex', 'CBOR', 'MsgPack', 'Sparkplug B'])
  })

  it('excludes Sparkplug B from will and batch formats', () => {
    expect(willPayloadTypeOptions).not.to.include('Sparkplug B')
    expect(batchPayloadTypeOptions).not.to.include('Sparkplug B')
  })

  describe('payloadTypeToEditorLang', () => {
    it('uses the JSON highlighter for the JSON-authored formats', () => {
      expect(payloadTypeToEditorLang('JSON')).to.equal('json')
      expect(payloadTypeToEditorLang('CBOR')).to.equal('json')
      expect(payloadTypeToEditorLang('Sparkplug B')).to.equal('json')
      expect(payloadTypeToEditorLang('MsgPack')).to.equal('json')
    })

    it('falls back to plaintext for the raw formats', () => {
      expect(payloadTypeToEditorLang('Plaintext')).to.equal('plaintext')
      expect(payloadTypeToEditorLang('Base64')).to.equal('plaintext')
      expect(payloadTypeToEditorLang('Hex')).to.equal('plaintext')
    })
  })

  it('displays signed Sparkplug values and sends the original unsigned protobuf bytes', () => {
    const wire = Buffer.from('1208200350e9ffffff0f', 'hex')
    const json = decodePayloadByType(wire, 'Sparkplug B')
    expect(JSON.parse(json)).to.deep.equal({ metrics: [{ datatype: 3, int_value: -23 }] })
    expect(encodePayloadByType(json, 'Sparkplug B')).to.deep.equal(wire)
    expect(validatePayloadByType('{"metrics":[{"datatype":9,"int_value":1}]}', 'Sparkplug B')).to.include(
      'metrics[0].int_value',
    )
  })

  describe('encodePayloadByType', () => {
    it('keeps plaintext and JSON as strings', () => {
      expect(encodePayloadByType('offline', 'Plaintext')).to.equal('offline')
      expect(encodePayloadByType('{"status":"offline"}', 'JSON')).to.equal('{"status":"offline"}')
    })

    it('defaults to plaintext when no type is given', () => {
      expect(encodePayloadByType('offline')).to.equal('offline')
    })

    it('decodes Base64 into the bytes it represents', () => {
      const result = encodePayloadByType('b2ZmbGluZQ==', 'Base64')
      expect(Buffer.isBuffer(result)).to.be.true
      expect((result as Buffer).toString()).to.equal('offline')
    })

    it('decodes Hex, ignoring the spacing the editor adds', () => {
      const result = encodePayloadByType('6f66 666c 696e 65', 'Hex')
      expect(Buffer.isBuffer(result)).to.be.true
      expect((result as Buffer).toString()).to.equal('offline')
    })

    it('decodes newline-separated Hex without truncating the bytes', () => {
      const result = encodePayloadByType('6f66\n666c696e65', 'Hex')
      expect((result as Buffer).toString('hex')).to.equal('6f66666c696e65')
    })

    it('decodes tab-separated Hex without truncating the bytes', () => {
      const result = encodePayloadByType('6f66\t666c696e65', 'Hex')
      expect((result as Buffer).toString('hex')).to.equal('6f66666c696e65')
    })

    it('encodes CBOR so the broker receives real CBOR bytes', () => {
      const result = encodePayloadByType('{"status":"offline"}', 'CBOR')
      expect(Buffer.isBuffer(result)).to.be.true
      expect(cbor.decodeFirstSync(result as Buffer)).to.deep.equal({ status: 'offline' })
    })

    it('encodes MsgPack so the broker receives real MsgPack bytes', () => {
      const result = encodePayloadByType('{"status":"offline"}', 'MsgPack')
      expect(Buffer.isBuffer(result)).to.be.true
      expect(unpack(result as Buffer)).to.deep.equal({ status: 'offline' })
    })

    it('throws when the payload cannot be encoded as the chosen type', () => {
      expect(() => encodePayloadByType('not json', 'MsgPack')).to.throw()
      expect(() => encodePayloadByType('not json', 'CBOR')).to.throw()
      expect(() => encodePayloadByType('not json', 'JSON')).to.throw()
    })
  })

  describe('validatePayloadByType', () => {
    it('accepts an empty payload for every type', () => {
      expect(validatePayloadByType('', 'Hex')).to.be.undefined
      expect(validatePayloadByType('', 'Base64')).to.be.undefined
      expect(validatePayloadByType('', 'MsgPack')).to.be.undefined
    })

    it('accepts well-formed payloads', () => {
      expect(validatePayloadByType('b2ZmbGluZQ==', 'Base64')).to.be.undefined
      expect(validatePayloadByType('6f66 666c 696e 65', 'Hex')).to.be.undefined
      expect(validatePayloadByType('{"status":"offline"}', 'MsgPack')).to.be.undefined
      expect(validatePayloadByType('anything at all', 'Plaintext')).to.be.undefined
    })

    // Buffer.from ignores bad characters, so these would send a broken payload.
    it('rejects Base64 that Buffer.from would silently truncate', () => {
      expect(validatePayloadByType('not base64!', 'Base64')).to.be.a('string')
      expect(validatePayloadByType('b2ZmbGluZQ=', 'Base64')).to.be.a('string')
    })

    it('rejects Hex that is not a whole number of bytes', () => {
      expect(validatePayloadByType('6f6', 'Hex')).to.be.a('string')
      expect(validatePayloadByType('zzzz', 'Hex')).to.be.a('string')
    })

    it('reports the parser error for the JSON-authored formats', () => {
      expect(validatePayloadByType('not json', 'MsgPack')).to.be.a('string')
      expect(validatePayloadByType('not json', 'CBOR')).to.be.a('string')
    })
  })
})
