import { expect } from 'chai'
import agentTexts from '@/lang/agent'
import { suggestFollowUp } from '@/utils/ai/agent/followUps'
import type { AgentMessage } from '@/types/agent'

const reply = (tools: Array<[string, 'done' | 'error']>, content = ''): AgentMessage[] => [
  {
    id: 'a1',
    role: 'assistant',
    content,
    parts: tools.map(([toolName, state], index) => ({
      type: 'tool',
      toolCallId: `t${index}`,
      toolName,
      input: {},
      state,
    })) as AgentMessage['parts'],
  },
]

describe('agent followUps', () => {
  it('suggests nothing before the first reply', () => {
    expect(suggestFollowUp({ messages: [], hasConnection: true, connected: true })).to.equal('')
  })

  it('picks the text that fits the latest reply', () => {
    const cases: Array<[string, AgentMessage[], boolean?, boolean?]> = [
      ['diagnoseLogs', reply([['connect', 'error']])],
      // A failure in the middle of a reply that ended well
      [
        'inspectTopics',
        reply([
          ['connect', 'done'],
          ['publish', 'error'],
          ['publish', 'done'],
        ]),
      ],
      [
        'publishTest',
        reply([
          ['create_connection', 'done'],
          ['connect', 'done'],
        ]),
      ],
      ['saveScript', reply([], '```js\nreturn value\n```')],
      ['cliCommand', reply([], '```json\n{}\n```')],
      ['diagnoseConnect', reply([]), true, false],
      ['summarize', reply([['use_skill', 'done']], '```bash\nmqttx pub\n```')],
      ['summarize', reply([]), false, false],
    ]
    cases.forEach(([expected, messages, hasConnection = true, connected = true]) => {
      const picked = suggestFollowUp({ messages, hasConnection, connected })
      expect(picked).to.equal(expected)
      expect(agentTexts.followUps).to.have.property(picked)
    })
  })
})
