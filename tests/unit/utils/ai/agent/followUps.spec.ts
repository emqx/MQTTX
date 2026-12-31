import { expect } from 'chai'
import { ipcRenderer } from 'electron'
import { MQTTXAgent } from '@/utils/ai/agent/MQTTXAgent'
import { cleanFollowUp, followUpTranscript } from '@/utils/ai/agent/followUps'
import type { AgentMessage } from '@/types/agent'

const chat: AgentMessage[] = [
  { id: 'u1', role: 'user', content: 'Subscribe to factory/line1/#' },
  {
    id: 'a1',
    role: 'assistant',
    content: 'Subscribed. Shall I publish a test message to factory/line1/temp?',
    parts: [
      { type: 'tool', toolCallId: 't1', toolName: 'connect', input: { password: 'secret' }, state: 'error' },
      { type: 'tool', toolCallId: 't2', toolName: 'subscribe', input: {}, state: 'done', output: { topic: 'private' } },
    ],
  },
]

describe('agent followUps', () => {
  const originalFetch = globalThis.fetch
  const originalInvoke = ipcRenderer.invoke

  afterEach(() => {
    globalThis.fetch = originalFetch
    ipcRenderer.invoke = originalInvoke
  })

  it('describes the last turns without the data of the tools', () => {
    expect(followUpTranscript(chat)).to.equal(
      '[User]\nSubscribe to factory/line1/#\n\n' +
        '[Agent]\nTools used: connect (error), subscribe (done)\n' +
        'Subscribed. Shall I publish a test message to factory/line1/temp?',
    )
  })

  it('reads stored messages, which have null instead of missing parts', () => {
    const stored = { id: 'u1', role: 'user', content: 'Hello', reasoning: null, parts: null }
    expect(followUpTranscript([stored as unknown as AgentMessage])).to.equal('[User]\nHello')
  })

  it('leaves out old turns, compaction markers and the start of long messages', () => {
    const older = Array.from({ length: 6 }, (_, index) => ({ id: `${index}`, role: 'user', content: `Old ${index}` }))
    const marker = { id: 'm1', role: 'system', content: 'Compacted' }
    const long = { id: 'a2', role: 'assistant', content: `Start${'x'.repeat(1500)}` }
    const transcript = followUpTranscript([...older, marker, long] as AgentMessage[])
    expect(transcript).to.match(/^\[User\]\nOld 1\n/)
    expect(transcript).to.not.match(/Old 0|Compacted|Start/)
  })

  it('keeps only a usable message of the answer', () => {
    const cases: Array<[string, string]> = [
      ['Publish 25.6 to factory/line1/temp\n', 'Publish 25.6 to factory/line1/temp'],
      ['“发一条测试消息到 factory/line1/temp”', '发一条测试消息到 factory/line1/temp'],
      ['<think>The user may want a test</think>\n\nPublish a test message', 'Publish a test message'],
      ['NONE', ''],
      ['None.', ''],
      ['', ''],
      ['x'.repeat(81), ''],
    ]
    cases.forEach(([answer, expected]) => expect(cleanFollowUp(answer)).to.equal(expected))
  })

  it('asks the model once, with the conversation and without tools', async () => {
    const requests: any[] = []
    ipcRenderer.invoke = (async () => 'test-key') as typeof ipcRenderer.invoke
    globalThis.fetch = async (_input, init) => {
      requests.push(JSON.parse(String(init?.body)))
      const message = { role: 'assistant', content: 'Yes, publish a test message' }
      return new Response(JSON.stringify({ id: '1', choices: [{ index: 0, message, finish_reason: 'stop' }] }), {
        headers: { 'content-type': 'application/json' },
      })
    }
    const agent = new MQTTXAgent({
      openAIAPIHost: 'https://proxy.example.test/v1',
      openAIAPIKey: 'stored-key',
      model: 'custom-model',
      reasoning: 'provider-default',
    } as unknown as ConstructorParameters<typeof MQTTXAgent>[0])

    expect(await agent.suggestFollowUp(chat)).to.equal('Yes, publish a test message')
    expect(requests).to.have.length(1)
    expect(requests[0]).to.not.have.property('tools')
    expect(requests[0].messages[1]).to.deep.equal({ role: 'user', content: followUpTranscript(chat) })
  })
})
