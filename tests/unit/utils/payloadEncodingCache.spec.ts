import { expect } from 'chai'
import protobuf from 'protobufjs'
import * as avro from 'avsc'
import * as protobufUtils from '@/utils/protobuf'
import * as avroUtils from '@/utils/avro'
import sandbox from '@/utils/sandbox'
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

  for (const fixture of expected.scripts) {
    it(`preserves Function output: ${fixture.script}`, () => {
      expect(
        sandbox.executeScript(
          fixture.script,
          fixture.payloadType as PayloadType,
          fixture.input,
          fixture.msgType as MessageType,
          fixture.index,
        ),
      ).to.equal(fixture.output)
    })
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

  it('uses native JSON parsing and stringifying for ordinary payloads', () => {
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
      output = validFormatJson('{"value":1.25,"text":"你好"}')
    } finally {
      JSON.parse = parse
      JSON.stringify = stringify
    }
    expect(output).to.equal('{\n  "value": 1.25,\n  "text": "你好"\n}')
    expect(parses).to.equal(1)
    expect(stringifies).to.equal(1)
  })

  it('parses a Protobuf schema once per schema/name pair and bounds the cache to 20 entries', () => {
    const parse = protobuf.parse
    let calls = 0
    ;(protobuf as any).parse = (...args: any[]) => {
      calls++
      return (parse as any)(...args)
    }
    const schema = 'syntax="proto3"; message CacheReading { int32 value = 1; } // cache fixture'
    try {
      const buffer = protobufUtils.serializeProtobufToBuffer('{"value":42}', schema, 'CacheReading')
      protobufUtils.deserializeBufferToProtobuf(buffer, schema, 'CacheReading')
      expect(calls).to.equal(1)
      for (let i = 0; i < 21; i++) {
        protobufUtils.deserializeBufferToProtobuf(buffer, `${schema} ${i}`, 'CacheReading')
      }
      protobufUtils.deserializeBufferToProtobuf(buffer, schema, 'CacheReading')
      expect(calls).to.equal(23)
      const names = 'syntax="proto3"; message CacheOne { int32 value=1; } message CacheTwo { int32 value=1; }'
      for (const name of ['CacheOne', 'CacheTwo', 'CacheOne']) {
        protobufUtils.deserializeBufferToProtobuf(buffer, names, name)
      }
      expect(calls).to.equal(25)
    } finally {
      ;(protobuf as any).parse = parse
    }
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

  it('keeps Function globals, lexical declarations and built-in prototypes isolated between messages', () => {
    const script = `
      let perMessage = 1;
      globalThis.counter = (globalThis.counter || 0) + 1;
      Object.defineProperty(globalThis, 'locked', { value: 1, configurable: false });
      Array.prototype.counter = (Array.prototype.counter || 0) + 1;
      execute(() => [perMessage, globalThis.counter, Array.prototype.counter, locked].join(','));
    `
    for (let i = 0; i < 2; i++) expect(sandbox.executeScript(script, 'Plaintext', '', 'received')).to.equal('1,1,1,1')
  })
})
