import { readFileSync, writeFileSync } from 'fs'
import { join, sep } from 'path'
import { createBatchBroker } from '../helpers/batchBroker'

jest.setTimeout(20000)

describe('pub payload codec loading', () => {
  const broker = createBatchBroker()
  const fixtures = join(__dirname, '../utils/mockData')
  const codecs = ['cbor', 'msgpackr', 'protobufjs', 'avsc']

  it.each([
    { name: 'plain', args: [], message: 'hi', hex: '6869' },
    { name: 'cbor', args: ['--format', 'cbor'], message: '"hi"', hex: '626869' },
    { name: 'msgpackr', args: ['--format', 'msgpack'], message: '"hi"', hex: 'a26869' },
    {
      name: 'protobufjs',
      args: ['--protobuf-path', join(fixtures, 'mockProto.proto'), '--protobuf-message-name', 'SensorData'],
      message: '{"deviceId":"hi"}',
      hex: '0a026869',
    },
    {
      name: 'avsc',
      args: ['--avsc-path', join(fixtures, 'mockAvroSchema.avsc')],
      message: '{"deviceId":"hi","sensorType":"","value":0,"timestamp":0}',
      hex: '04686900000000000000000000',
    },
  ])('loads only the required codec for $name and sends its wire bytes', async ({ name, args, message, hex }) => {
    const hook = join(broker.directory, 'dump-cache.cjs')
    const cacheFile = join(broker.directory, 'require-cache.json')
    writeFileSync(
      hook,
      `const fs = require('fs')
process.on('exit', () => fs.writeFileSync(${JSON.stringify(cacheFile)}, JSON.stringify(Object.keys(require.cache))))`,
    )
    const { code, packets } = await broker.publish(['-m', message, ...args], {
      env: { NODE_OPTIONS: `--require ${JSON.stringify(hook)}` },
    })
    expect(code).toBe(0)
    expect(packets.map((packet) => packet.payload)).toEqual([Buffer.from(hex, 'hex')])

    const paths: string[] = JSON.parse(readFileSync(cacheFile, 'utf8'))
    const loaded = codecs.filter((codec) =>
      paths.some((file) => file.includes(`${sep}node_modules${sep}${codec}${sep}`)),
    )
    expect(loaded).toEqual(name === 'plain' ? [] : [name])
  })
})
