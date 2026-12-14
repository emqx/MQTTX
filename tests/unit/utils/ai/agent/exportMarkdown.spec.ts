import { expect } from 'chai'
import { conversationToMarkdown, sanitizeExportFilename } from '@/utils/ai/agent/exportMarkdown'
import { AgentMessage } from '@/types/agent'

describe('agent exportMarkdown', () => {
  it('sanitizes conversation titles into safe markdown filenames', () => {
    expect(sanitizeExportFilename('Debug: broker/tls? *fail*')).to.equal('Debug-broker-tls-fail.md')
    expect(sanitizeExportFilename('   ')).to.equal('mqttx-agent-conversation.md')
  })

  it('formats user chips, reasoning, tool summaries, compaction markers and assistant text', () => {
    const messages: AgentMessage[] = [
      {
        id: 'm0',
        role: 'system',
        content: '',
        parts: [
          {
            type: 'compaction',
            summary: 'Earlier diagnosis summary',
            untilMessageId: 'old',
            messageCount: 4,
            createdAt: 1,
          },
        ],
      },
      {
        id: 'm1',
        role: 'user',
        content: 'Check my broker',
        parts: [
          { type: 'skill', skill: 'mqttx_diagnostics' },
          { type: 'connection', connectionId: 'c1', name: 'Prod Broker' },
        ],
      },
      {
        id: 'm2',
        role: 'assistant',
        content: 'All good.',
        parts: [
          { type: 'reasoning', text: 'Inspecting logs first.', startedAt: 1, finishedAt: 2 },
          { type: 'tool', toolCallId: 't1', toolName: 'read_logs', input: {}, state: 'done', output: {} },
          { type: 'text', text: 'All good.' },
        ],
      },
    ]

    const md = conversationToMarkdown('Broker Check', messages)

    expect(md).to.contain('# Broker Check')
    expect(md).to.contain('Earlier diagnosis summary')
    expect(md).to.contain('`/mqttx_diagnostics` `@Prod Broker`')
    expect(md).to.contain('Check my broker')
    expect(md).to.contain('<details>')
    expect(md).to.contain('Inspecting logs first.')
    expect(md).to.contain('- `read_logs` (done)')
    expect(md).to.contain('All good.')
  })
})
