import { expect } from 'chai'
import protobuf from 'protobufjs'
import * as avro from 'avsc'
import * as protobufUtils from '@/utils/protobuf'
import * as avroUtils from '@/utils/avro'
import validFormatJson from '@/utils/validFormatJson'
import { decodePayloadByType, encodePayloadByType } from '@/utils/payloadEncoder'
import expected from '../fixtures/payloadEncodingExpected'

const nativeParseError = (input: string) => {
  try {
    JSON.parse(input)
  } catch (error) {
    return (error as Error).message
  }
  throw new Error('Expected invalid JSON')
}

describe('Payload encoding compatibility and caches', () => {
  for (const fixture of expected.json) {
    it(`preserves original JSON formatting: ${fixture.input.slice(0, 60)}`, () => {
      if (fixture.error) {
        expect(() => validFormatJson(fixture.input)).to.throw(nativeParseError(fixture.input))
      } else {
        expect(validFormatJson(fixture.input)).to.equal(fixture.output === null ? undefined : fixture.output)
        expect(decodePayloadByType(Buffer.from(fixture.input), 'JSON')).to.equal(fixture.output ?? fixture.input)
        expect(encodePayloadByType(fixture.input, 'JSON')).to.equal(fixture.input)
      }
    })
  }

  for (const fixture of expected.schemas) {
    for (const message of fixture.messages) {
      it(`preserves ${fixture.name} bytes and decoded output: ${message.input}`, () => {
        const buffer =
          fixture.name === 'protobuf'
            ? protobufUtils.serializeProtobufToBuffer(message.input, fixture.schema, 'Reading')
            : avroUtils.serializeAvroToBuffer(message.input, fixture.schema)
        expect(buffer.toString('hex')).to.equal(message.hex)
        const decode = (format?: PayloadType) =>
          fixture.name === 'protobuf'
            ? protobufUtils.deserializeBufferToProtobuf(buffer, fixture.schema, 'Reading', format)
            : avroUtils.deserializeBufferToAvro(buffer, fixture.schema, format)
        expect(decode().toString()).to.equal(message.text)
        expect(decode('JSON').toString()).to.equal(message.json)
      })
    }
  }

  for (const fixture of expected.failures) {
    it(`preserves ${fixture.module}.${fixture.method} errors: ${fixture.args[0]}`, () => {
      const utils: any = fixture.module === 'protobuf' ? protobufUtils : avroUtils
      const args: any[] = [...fixture.args]
      if (fixture.binary) args[0] = Buffer.from(args[0], 'hex')
      let caught: any
      try {
        utils[fixture.method](...args)
      } catch (error) {
        caught = error
      }
      expect(caught).to.be.instanceOf(Error)
      expect(caught.name).to.equal(fixture.errorType)
      const message =
        fixture.module === 'avro' && fixture.method === 'parseSchema' && fixture.args[0] === 'not JSON'
          ? `Schema not following JSON format: ${nativeParseError(fixture.args[0])}`
          : fixture.error
      expect(caught.message).to.equal(message)
    })
  }

  for (const fixture of [
    {
      description: 'uses native JSON parsing and stringifying for ordinary payloads',
      input: '{"value":1.25,"text":"你好"}',
      output: '{\n  "value": 1.25,\n  "text": "你好"\n}',
      nativeCalls: 1,
    },
    {
      description: 'skips native JSON formatting for raw emoji',
      input: '{"text":"😀"}',
      output: '{\n  "text": "😀"\n}',
      nativeCalls: 0,
    },
    {
      description: 'preserves a written Unicode escape after native JSON formatting',
      input: '{"text":"\\u200c"}',
      output: '{\n  "text": "\\u200c"\n}',
      nativeCalls: 1,
    },
  ]) {
    it(fixture.description, () => {
      const parse = JSON.parse
      const stringify = JSON.stringify
      let parses = 0
      let stringifies = 0
      JSON.parse = ((...args: any[]) => {
        parses++
        return (parse as any)(...args)
      }) as typeof JSON.parse
      JSON.stringify = ((...args: any[]) => {
        stringifies++
        return (stringify as any)(...args)
      }) as typeof JSON.stringify
      let output: string | undefined
      try {
        output = validFormatJson(fixture.input)
      } finally {
        JSON.parse = parse
        JSON.stringify = stringify
      }
      expect(output).to.equal(fixture.output)
      expect(parses).to.equal(fixture.nativeCalls)
      expect(stringifies).to.equal(fixture.nativeCalls)
    })
  }

  it('formats a deeply nested value after a duplicate key discards the emoji', () => {
    const input = '{"x":"😀","x":' + '{"a":'.repeat(2000) + '0' + '}'.repeat(2001)
    expect(validFormatJson(input)).to.equal(JSON.stringify(JSON.parse(input), null, 2))
  })

  describe('Protobuf message type cache', () => {
    const schema = 'syntax="proto3"; message Reading { int32 value=1; } message Counter { int32 count=1; } //'
    const buffer = Buffer.from([8, 42])
    const decode = (source: string, name = 'Reading') =>
      protobufUtils.deserializeBufferToProtobuf(buffer, source, name, 'JSON').toString()
    const loadOtherSchemas = (source: string, count: number) => {
      for (let i = 0; i < count; i++) decode(`${source} ${i}`)
    }
    const parse = protobuf.parse
    let calls: number
    beforeEach(() => {
      calls = 0
      ;(protobuf as any).parse = (...args: any[]) => {
        calls++
        return (parse as any)(...args)
      }
    })
    afterEach(() => {
      ;(protobuf as any).parse = parse
    })

    it('reuses each message type by name when encoding and decoding', () => {
      expect(protobufUtils.serializeProtobufToBuffer('{"value":42}', schema, 'Reading')).to.deep.equal(buffer)
      expect(decode(schema, 'Counter')).to.equal('{"count":42}')
      expect(decode(schema)).to.equal('{"value":42}')
      expect(decode(schema, 'Counter')).to.equal('{"count":42}')
      expect(calls).to.equal(2)
    })

    it('keeps 20 schemas even when a schema has multiple message types', () => {
      const source = schema + ' capacity'
      decode(source)
      decode(source, 'Counter')
      loadOtherSchemas(source, 19)
      const before = calls
      decode(source)
      decode(source, 'Counter')
      expect(calls).to.equal(before)
    })

    it('refreshes all types in a schema when one type is used', () => {
      const source = schema + ' refresh'
      decode(source)
      decode(source, 'Counter')
      loadOtherSchemas(source, 19)
      decode(source)
      decode(source + ' newest')
      const before = calls
      decode(source, 'Counter')
      expect(calls).to.equal(before)
    })

    it('evicts every type in the least recently used schema', () => {
      const source = schema + ' eviction'
      decode(source)
      decode(source, 'Counter')
      loadOtherSchemas(source, 20)
      const before = calls
      decode(source)
      decode(source, 'Counter')
      expect(calls).to.equal(before + 2)
    })
  })

  it('compiles an Avro schema once and bounds the cache to 20 entries', () => {
    const forSchema = avro.Type.forSchema
    let calls = 0
    let rootCalls = 0
    ;(avro.Type as any).forSchema = (...args: any[]) => {
      calls++
      if (args[0]?.name === 'CacheReading') rootCalls++
      return (forSchema as any)(...args)
    }
    const schema = '{"type":"record","name":"CacheReading","fields":[{"name":"value","type":"int"}]}'
    try {
      const buffer = avroUtils.serializeAvroToBuffer('{"value":42}', schema)
      const initialCalls = calls
      avroUtils.deserializeBufferToAvro(buffer, schema)
      expect(calls).to.equal(initialCalls)
      expect(rootCalls).to.equal(1)
      for (let i = 0; i < 21; i++) avroUtils.parseSchema(schema + ' '.repeat(i + 1))
      avroUtils.parseSchema(schema)
      expect(rootCalls).to.equal(23)
    } finally {
      ;(avro.Type as any).forSchema = forSchema
    }
  })
})
