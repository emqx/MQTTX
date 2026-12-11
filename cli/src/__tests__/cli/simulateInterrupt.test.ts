import { writeFileSync } from 'fs'
import { Socket } from 'net'
import { join } from 'path'
import { createBatchBroker } from '../helpers/batchBroker'

describe('simulate interrupt', () => {
  const broker = createBatchBroker()

  it.each([
    { connections: 1, callMs: 25, maxPublications: 5 },
    { connections: 20, callMs: 3, maxPublications: 50 },
  ])(
    'yields to SIGINT during catch-up (clients: $connections)',
    async ({ connections, callMs, maxPublications }) => {
      const publishers = new Set<Socket>()
      let publications = 0
      const port = await broker.listen(5, (packet, socket) => {
        if (packet.cmd === 'connect') broker.connack(socket)
        if (packet.cmd === 'publish') {
          publishers.add(socket)
          publications++
        }
      })
      const scenario = join(broker.directory, 'slow.js')
      writeFileSync(
        scenario,
        `
        let calls = 0
        let nextRound = false
        exports.name = 'slow'
        exports.generator = () => {
          calls++
          // The second call can still be in the same timers phase as the stall.
          if (calls === 1) setImmediate(() => { nextRound = true })
          if (nextRound) {
            nextRound = false
            console.log('next generator round')
          }
          const end = performance.now() + (calls === 1 ? 220 : ${callMs})
          while (performance.now() < end) {}
          return { message: 'sample' }
        }
      `,
      )
      const args = ['-c', String(connections), '-i', '0', '-im', '10', '-q', '0', '--max-inflight', '1']
      const cli = broker.launch(port, ['simulate', '-f', scenario, ...args])
      await cli.until('next generator round')
      const start = performance.now()
      const { code } = await broker.stop(cli, 'SIGINT')
      const elapsedMs = performance.now() - start
      expect(code).toBe(130)
      expect(publishers.size).toBe(connections)
      expect(publications).toBeLessThanOrEqual(maxPublications)
      expect(elapsedMs).toBeLessThan(250)
    },
    15000,
  )
})
