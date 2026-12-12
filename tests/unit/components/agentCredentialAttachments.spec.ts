import { expect } from 'chai'
import AgentComposer from '@/components/agent/AgentComposer.vue'

const methods = (AgentComposer as any).options.methods

describe('Agent credential attachments', () => {
  it('directs credential files and pasted PEM to the private dialog', async () => {
    const warnings: string[] = []
    const ctx = {
      attachments: [],
      message: '-----BEGIN PRIVATE KEY-----',
      warn: (key: string) => warnings.push(key),
      $emit: () => undefined,
    }
    const file = (name: string, data: string) => ({
      name,
      slice: (from: number, to: number) => ({ arrayBuffer: async () => Buffer.from(data.slice(from, to)) }),
    })
    await methods.addFile.call(ctx, file('client.key', ''))
    await methods.addFile.call(ctx, file('notes.txt', 'x'.repeat(5000) + '-----BEGIN CERTIFICATE-----'))
    expect(ctx.attachments).to.be.empty
    expect(methods.send.call(ctx)).to.equal('')
    expect(warnings).to.deep.equal(Array(3).fill('agent.attachments.needsFile'))
  })
})
