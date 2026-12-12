import { expect } from 'chai'
import { buildFollowUpSuggestions } from '@/utils/ai/agent/followUps'
import { AgentMessage } from '@/types/agent'

describe('agent followUps', () => {
  it('returns nothing when there is no assistant reply yet', () => {
    expect(buildFollowUpSuggestions({ messages: [], hasConnection: true, connected: true })).to.deep.equal([])
  })

  it('suggests inspecting logs when a tool failed and testing publish after connecting', () => {
    const messages: AgentMessage[] = [
      {
        id: 'a1',
        role: 'assistant',
        content: 'Here is a script:\n```js\nconsole.log(1)\n```',
        parts: [
          { type: 'tool', toolCallId: 't1', toolName: 'connect', input: {}, state: 'error', error: 'timeout' },
          { type: 'text', text: 'Here is a script:\n```js\nconsole.log(1)\n```' },
        ],
      },
    ]

    const suggestions = buildFollowUpSuggestions({ messages, hasConnection: true, connected: false })

    expect(suggestions.length).to.be.at.most(3)
    expect(suggestions[0].id).to.equal('diagnose-logs')
    expect(suggestions.map((s) => s.id)).to.include('publish-test')
    expect(suggestions.map((s) => s.id)).to.include('save-script')
  })
})
