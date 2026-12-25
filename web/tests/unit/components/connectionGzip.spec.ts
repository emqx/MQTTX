import '../mocks/browserStorage'
import { expect } from 'chai'
import zlib from 'zlib'
import type { IPublishPacket } from 'mqtt'
import db from '@/database'
import { deleteConnection, loadConnection } from '@/utils/api/connection'
import ConnectionsDetail from '@/views/connections/ConnectionsDetail.vue'

type Receive = (topic: string, payload: Buffer, packet: Pick<IPublishPacket, 'qos' | 'retain'>) => void

describe('Web GZIP reception', () => {
  it('skips oversized messages without storing them and continues receiving', () => {
    const id = 'gzip-test'
    let warnings = 0
    const { methods } = (
      ConnectionsDetail as typeof ConnectionsDetail & {
        options: { methods: { onMessageArrived: (id: string) => Receive } }
      }
    ).options
    const receive = methods.onMessageArrived.call(
      {
        ...methods,
        decompressGzip: true,
        receivedMsgType: 'Plaintext',
        warnGzipLimit: () => warnings++,
        $route: { params: { id: 'other' } },
        unreadMessageIncrement: () => {},
        scrollToBottomThrottle: () => {},
      },
      id,
    )
    db.insert('connections', { id, messages: [] })
    try {
      const packet = { qos: 0, retain: false } as const
      const full = zlib.gzipSync(Buffer.alloc(10 * 1024 * 1024))
      const extra = zlib.gzipSync(Buffer.from('x'))
      receive('test/gzip', Buffer.concat([full, extra]), packet)
      expect(warnings).to.equal(1)
      receive('test/gzip', zlib.gzipSync(Buffer.from('next')), packet)
      expect(loadConnection(id).messages.map((message) => message.payload)).to.deep.equal(['next'])
    } finally {
      deleteConnection(id)
    }
  })
})
