import { writeFileSync } from 'fs'
import { join } from 'path'
import { createBatchBroker } from '../helpers/batchBroker'

describe('simulate interrupt', () => {
  const broker = createBatchBroker()

  it('yields to SIGINT during catch-up when a scenario publishes slowly', async () => {
    let publications = 0
    const port = await broker.listen(5, (packet, socket) => {
      if (packet.cmd === 'connect') broker.connack(socket)
      if (packet.cmd === 'publish') publications++
    })
    const scenario = join(broker.directory, 'slow.js')
    writeFileSync(
      scenario,
      `
        let calls = 0
        exports.name = 'slow'
        exports.generator = () => {
          calls++
          if (calls === 2) console.log('second generator call')
          const end = performance.now() + (calls === 1 ? 220 : 25)
          while (performance.now() < end) {}
          return { message: 'sample' }
        }
      `,
    )
    const args = ['simulate', '-f', scenario, '-c', '1', '-im', '10', '-q', '0', '--max-inflight', '1']
    const cli = broker.launch(port, args)
    await cli.until('second generator call')
    const start = performance.now()
    const { code } = await broker.stop(cli, 'SIGINT')
    const elapsedMs = performance.now() - start
    expect(code).toBe(130)
    expect(elapsedMs).toBeLessThan(250)
    expect(publications).toBeGreaterThan(0)
    expect(publications).toBeLessThanOrEqual(5)
  }, 15000)
})
