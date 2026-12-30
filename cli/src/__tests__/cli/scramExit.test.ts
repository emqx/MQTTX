import { createBatchBroker } from '../helpers/batchBroker'

describe('SCRAM exit status', () => {
  const broker = createBatchBroker()
  const method = ['-V', '5.0', '-am', 'SCRAM-SHA-256']

  it('reports missing SCRAM credentials as a command failure', async () => {
    const result = await broker.launch(1, ['conn', ...method, '-u', 'fixture']).closed
    expect(result.code).toBe(1)
    expect(result.output).toContain('SCRAM requires a username and password')
  })

  it.each(['conn', 'sub'])('%s exits with an error when the proof is missing', async (command) => {
    const port = await broker.listen(5, (packet, socket) => {
      if (packet.cmd === 'connect') broker.connack(socket, 5, { authenticationMethod: 'SCRAM-SHA-256' })
    })
    const topic = command === 'sub' ? ['-t', 'test'] : []
    const result = await broker.launch(port, [command, ...topic, ...method, '-u', 'fixture', '-P', 'pencil']).closed
    expect(result.code).toBe(1)
    expect(result.output).toContain('SCRAM server proof missing or invalid')
  })
})
