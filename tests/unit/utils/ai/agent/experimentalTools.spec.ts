import { expect } from 'chai'
import { ipcRenderer } from 'electron'
import { MQTTXAgent } from '@/utils/ai/agent/MQTTXAgent'
import { ApprovalGate } from '@/utils/ai/agent/approval'
import type { AgentToolDeps } from '@/utils/ai/agent/tools/types'

describe('Agent tools of experimental features', () => {
  const originalFetch = globalThis.fetch
  const originalInvoke = ipcRenderer.invoke

  afterEach(() => {
    globalThis.fetch = originalFetch
    ipcRenderer.invoke = originalInvoke
  })

  it('offers publish_batch in the step after the reply turned Batch publishing on', async () => {
    const getters: Record<string, unknown> = { batchPublishEnabled: false }
    const requests: any[] = []
    ipcRenderer.invoke = (async (channel: string) =>
      channel === 'mcp:list-tools' ? [] : 'test-key') as typeof ipcRenderer.invoke
    globalThis.fetch = async (_input, init) => {
      requests.push(JSON.parse(String(init?.body)))
      const input = JSON.stringify({ batchPublishEnabled: true })
      const call = { index: 0, id: 'call-1', type: 'function', function: { name: 'update_settings', arguments: input } }
      const delta = requests.length === 1 ? { tool_calls: [call] } : { content: 'Done' }
      const finish = requests.length === 1 ? 'tool_calls' : 'stop'
      const chunk = (choice: object) => `data: ${JSON.stringify({ id: '1', choices: [{ index: 0, ...choice }] })}\n\n`
      return new Response(
        chunk({ delta: { role: 'assistant', ...delta } }) +
          chunk({ delta: {}, finish_reason: finish }) +
          'data: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } },
      )
    }
    const agent = new MQTTXAgent({
      openAIAPIHost: 'https://proxy.example.test/v1',
      openAIAPIKey: 'stored-key',
      model: 'custom-model',
      currentLang: 'en',
      deps: {
        bridge: { current: () => null },
        router: { currentRoute: { path: '/', query: {}, params: {} } },
        services: { connectionService: { getAll: async () => [] } },
        store: { getters, dispatch: async (_type: string, payload: object) => Object.assign(getters, payload) },
        getPermissionMode: () => 'auto',
      } as unknown as AgentToolDeps,
      gate: new ApprovalGate(),
      allowedTools: new Set(),
      maxSteps: 3,
      reasoning: 'provider-default',
    })

    await agent.generateResponse([{ id: '1', role: 'user', content: 'Turn on Batch publishing' }])

    const offered = requests.map(({ tools }) => tools.map((tool: any) => tool.function.name))
    expect(offered).to.have.length(2)
    expect(offered[0]).to.include('publish').and.not.include('publish_batch')
    expect(offered[1]).to.have.members([...offered[0], 'publish_batch'])
  }).timeout(10000)
})
