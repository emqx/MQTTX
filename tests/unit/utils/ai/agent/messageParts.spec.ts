import { expect } from 'chai'
import {
  applyStreamPart,
  approveToolPart,
  findLastCompaction,
  getPartsText,
  publicToolData,
  setToolState,
  stopParts,
  toHistoryMessages,
  toModelMessages,
} from '@/utils/ai/agent/messageParts'
import { AgentMessage, AgentMessagePart } from '@/types/agent'

describe('messageParts', () => {
  describe('applyStreamPart', () => {
    it('should merge consecutive text deltas into one text part', () => {
      let parts: AgentMessagePart[] = []
      parts = applyStreamPart(parts, { type: 'text-delta', id: '1', text: 'Hello' })
      parts = applyStreamPart(parts, { type: 'text-delta', id: '1', text: ' world' })

      expect(parts).to.deep.equal([{ type: 'text', text: 'Hello world' }])
    })

    it('should track a tool call from running to done', () => {
      let parts: AgentMessagePart[] = [{ type: 'text', text: 'Checking' }]
      parts = applyStreamPart(parts, {
        type: 'tool-call',
        toolCallId: 'call-1',
        toolName: 'weather__get',
        title: 'weather - get',
        input: { city: 'LA' },
        dynamic: true,
      })
      expect(parts[1]).to.include({ type: 'tool', state: 'running', toolName: 'weather__get', title: 'weather - get' })

      parts = applyStreamPart(parts, {
        type: 'tool-result',
        toolCallId: 'call-1',
        toolName: 'weather__get',
        input: { city: 'LA' },
        output: 'Sunny',
        dynamic: true,
      })
      expect(parts[1]).to.include({ state: 'done', output: 'Sunny' })

      parts = applyStreamPart(parts, { type: 'text-delta', id: '2', text: 'It is sunny' })
      expect(parts).to.have.length(3)
      expect(parts[2]).to.deep.equal({ type: 'text', text: 'It is sunny' })
    })

    it('should record the message of a failed tool call', () => {
      let parts: AgentMessagePart[] = []
      parts = applyStreamPart(parts, {
        type: 'tool-call',
        toolCallId: 'call-1',
        toolName: 'broken',
        input: {},
        dynamic: true,
      })
      parts = applyStreamPart(parts, {
        type: 'tool-error',
        toolCallId: 'call-1',
        toolName: 'broken',
        input: {},
        error: new Error('Server offline'),
        dynamic: true,
      })

      expect(parts[0]).to.include({ state: 'error', error: 'Server offline' })
    })

    it('should ignore events that do not change the reply', () => {
      const parts: AgentMessagePart[] = [{ type: 'text', text: 'Hi' }]

      expect(applyStreamPart(parts, { type: 'start' })).to.equal(parts)
    })

    it('should mark a denied tool result as denied', () => {
      let parts: AgentMessagePart[] = []
      parts = applyStreamPart(parts, {
        type: 'tool-call',
        toolCallId: 'call-1',
        toolName: 'publish',
        input: {},
        dynamic: true,
      })
      parts = applyStreamPart(parts, {
        type: 'tool-result',
        toolCallId: 'call-1',
        toolName: 'publish',
        input: {},
        output: { denied: true, message: 'no' },
        dynamic: true,
      })

      expect(parts[0]).to.include({ state: 'denied' })
    })

    it('should collect each reasoning block into its own part, in order', () => {
      let parts: AgentMessagePart[] = []
      parts = applyStreamPart(parts, { type: 'reasoning-start', id: 'r1' })
      parts = applyStreamPart(parts, { type: 'reasoning-delta', id: 'r1', text: 'First ' })
      parts = applyStreamPart(parts, { type: 'reasoning-delta', id: 'r1', text: 'thought' })
      parts = applyStreamPart(parts, { type: 'reasoning-end', id: 'r1' })
      parts = applyStreamPart(parts, { type: 'reasoning-start', id: 'r2' })
      parts = applyStreamPart(parts, { type: 'reasoning-delta', id: 'r2', text: 'Second thought' })

      expect(parts).to.have.length(2)
      expect(parts[0]).to.include({ type: 'reasoning', text: 'First thought' })
      expect((parts[0] as { finishedAt?: number }).finishedAt).to.be.a('number')
      expect(parts[1]).to.include({ type: 'reasoning', text: 'Second thought' })
      expect((parts[1] as { finishedAt?: number }).finishedAt).to.equal(undefined)
    })

    it('should keep only metadata of a save_files tool call', () => {
      let parts: AgentMessagePart[] = []
      parts = applyStreamPart(parts, {
        type: 'tool-call',
        toolCallId: 'call-1',
        toolName: 'save_files',
        input: { name: 'proj', files: [{ path: 'src/main.py', content: 'print(1)' }] },
        dynamic: true,
      })

      expect((parts[0] as { input: unknown }).input).to.deep.equal({
        name: 'proj',
        files: [{ path: 'src/main.py', size: 8 }],
      })
      expect(JSON.stringify((parts[0] as { input: unknown }).input)).to.not.contain('print(1)')
    })

    it('omits private fields from connection steps before storage', () => {
      const parts = applyStreamPart([], {
        type: 'tool-call',
        toolCallId: 'c1',
        toolName: 'update_connection',
        input: { connectionId: 'c', changes: { username: 'private', key: '/local/key', askUser: ['password'] } },
        dynamic: true,
      })
      expect((parts[0] as any).input).to.deep.equal({ connectionId: 'c', changes: { askUser: ['password'] } })
    })

    it('shows every changed user property but no value of one with a private name', () => {
      const userProperties = { key: null, username: null, password: 'private', path: '/a?b', source: 'app' }
      const input = { connectionId: 'c', changes: { userProperties, password: 'private' } }
      expect(publicToolData('update_connection', input)).to.deep.equal({
        connectionId: 'c',
        changes: { userProperties: { ...userProperties, password: '***' } },
      })
    })

    it('should keep the full input of other tools', () => {
      const parts = applyStreamPart([], {
        type: 'tool-call',
        toolCallId: 'call-1',
        toolName: 'publish',
        input: { topic: 'a/b', payload: 'hi' },
        dynamic: true,
      })

      expect((parts[0] as { input: unknown }).input).to.deep.equal({ topic: 'a/b', payload: 'hi' })
    })
  })

  describe('setToolState', () => {
    it('should update only the matching tool part', () => {
      const parts: AgentMessagePart[] = [
        { type: 'tool', toolCallId: 'c1', toolName: 'a', input: {}, state: 'running' },
        { type: 'tool', toolCallId: 'c2', toolName: 'b', input: {}, state: 'running' },
      ]

      const result = setToolState(parts, 'c2', 'awaiting-approval')

      expect(result[0]).to.include({ toolCallId: 'c1', state: 'running' })
      expect(result[1]).to.include({ toolCallId: 'c2', state: 'awaiting-approval' })
    })
  })

  describe('approveToolPart', () => {
    it('should run the approved part again and restart its timer', () => {
      const parts: AgentMessagePart[] = [
        { type: 'tool', toolCallId: 'c1', toolName: 'a', input: {}, state: 'awaiting-approval', startedAt: 1 },
        { type: 'tool', toolCallId: 'c2', toolName: 'b', input: {}, state: 'awaiting-approval', startedAt: 1 },
      ]

      const result = approveToolPart(parts, 'c1')

      expect(result[0]).to.include({ state: 'running' })
      expect((result[0] as { startedAt: number }).startedAt).to.be.greaterThan(1)
      expect(result[1]).to.include({ state: 'awaiting-approval', startedAt: 1 })
    })
  })

  describe('stopParts', () => {
    it('should turn unfinished tool calls into stopped errors', () => {
      const parts: AgentMessagePart[] = [
        { type: 'tool', toolCallId: 'c1', toolName: 'a', input: {}, state: 'running' },
        { type: 'tool', toolCallId: 'c2', toolName: 'b', input: {}, state: 'awaiting-approval' },
        { type: 'tool', toolCallId: 'c3', toolName: 'c', input: {}, state: 'done', output: 1 },
      ]

      const result = stopParts(parts)

      expect(result[0]).to.include({ state: 'error', error: 'Stopped by user' })
      expect(result[1]).to.include({ state: 'error', error: 'Stopped by user' })
      expect(result[2]).to.include({ state: 'done' })
    })

    it('should use the given reason', () => {
      const parts: AgentMessagePart[] = [{ type: 'tool', toolCallId: 'c1', toolName: 'a', input: {}, state: 'running' }]

      const result = stopParts(parts, 'Interrupted by an error')

      expect(result[0]).to.include({ state: 'error', error: 'Interrupted by an error' })
    })

    it('should close an unfinished thinking block', () => {
      const parts: AgentMessagePart[] = [{ type: 'reasoning', text: 'thinking', startedAt: 1 }]

      const result = stopParts(parts)

      expect((result[0] as { finishedAt?: number }).finishedAt).to.be.a('number')
    })
  })

  describe('getPartsText', () => {
    it('should join only the text parts', () => {
      const text = getPartsText([
        { type: 'text', text: 'Before' },
        { type: 'tool', toolCallId: '1', toolName: 'a', input: {}, state: 'done', output: 'x' },
        { type: 'text', text: 'After' },
      ])

      expect(text).to.equal('Before\n\nAfter')
    })
  })

  describe('toModelMessages', () => {
    it('should keep plain messages as they are', () => {
      const messages = toModelMessages([
        { id: '1', role: 'user', content: 'Hi' },
        { id: '2', role: 'assistant', content: 'Hello' },
      ])

      expect(messages).to.deep.equal([
        { role: 'user', content: 'Hi' },
        { role: 'assistant', content: 'Hello' },
      ])
    })

    it('should replay each tool step as an assistant call followed by its result', () => {
      const messages = toModelMessages([
        {
          id: '1',
          role: 'assistant',
          content: 'Checking\n\nIt is sunny',
          parts: [
            { type: 'text', text: 'Checking' },
            {
              type: 'tool',
              toolCallId: 'c1',
              toolName: 'weather',
              input: { city: 'LA' },
              state: 'done',
              output: 'Sunny',
            },
            { type: 'tool', toolCallId: 'c2', toolName: 'alerts', input: {}, state: 'error', error: 'Timeout' },
            { type: 'text', text: 'It is sunny' },
          ],
        },
      ])

      expect(messages).to.deep.equal([
        {
          role: 'assistant',
          content: [
            { type: 'text', text: 'Checking' },
            { type: 'tool-call', toolCallId: 'c1', toolName: 'weather', input: { city: 'LA' } },
            { type: 'tool-call', toolCallId: 'c2', toolName: 'alerts', input: {} },
          ],
        },
        {
          role: 'tool',
          content: [
            { type: 'tool-result', toolCallId: 'c1', toolName: 'weather', output: { type: 'text', value: 'Sunny' } },
            {
              type: 'tool-result',
              toolCallId: 'c2',
              toolName: 'alerts',
              output: { type: 'error-text', value: 'Timeout' },
            },
          ],
        },
        { role: 'assistant', content: [{ type: 'text', text: 'It is sunny' }] },
      ])
    })

    it('should replay structured tool output as JSON', () => {
      const [, toolMessage] = toModelMessages([
        {
          id: '1',
          role: 'assistant',
          content: '',
          parts: [{ type: 'tool', toolCallId: 'c1', toolName: 'list', input: {}, state: 'done', output: { count: 2 } }],
        },
      ])

      expect(toolMessage).to.deep.equal({
        role: 'tool',
        content: [
          { type: 'tool-result', toolCallId: 'c1', toolName: 'list', output: { type: 'json', value: { count: 2 } } },
        ],
      })
    })

    it('should answer a tool call that never finished', () => {
      const [, toolMessage] = toModelMessages([
        {
          id: '1',
          role: 'assistant',
          content: '',
          parts: [{ type: 'tool', toolCallId: 'c1', toolName: 'slow', input: {}, state: 'running' }],
        },
      ])

      expect(toolMessage).to.deep.equal({
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolCallId: 'c1',
            toolName: 'slow',
            output: { type: 'error-text', value: 'The tool call was interrupted' },
          },
        ],
      })
    })

    it('should skip the step-limit marker', () => {
      const messages = toModelMessages([
        {
          id: '1',
          role: 'assistant',
          content: 'Done',
          parts: [
            { type: 'text', text: 'Done' },
            { type: 'step-limit', steps: 10 },
          ],
        },
      ])

      expect(messages).to.deep.equal([{ role: 'assistant', content: [{ type: 'text', text: 'Done' }] }])
    })

    it('should not send thinking back to the model', () => {
      const messages = toModelMessages([
        {
          id: '1',
          role: 'assistant',
          content: 'Answer',
          parts: [
            { type: 'reasoning', text: 'Let me think', startedAt: 1, finishedAt: 2 },
            { type: 'text', text: 'Answer' },
          ],
        },
      ])

      expect(messages).to.deep.equal([{ role: 'assistant', content: [{ type: 'text', text: 'Answer' }] }])
    })

    it('should replay a denied tool call as a JSON refusal', () => {
      const [, toolMessage] = toModelMessages([
        {
          id: '1',
          role: 'assistant',
          content: '',
          parts: [
            {
              type: 'tool',
              toolCallId: 'c1',
              toolName: 'publish',
              input: {},
              state: 'denied',
              output: { denied: true, message: 'no' },
            },
          ],
        },
      ])

      expect(toolMessage).to.deep.equal({
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolCallId: 'c1',
            toolName: 'publish',
            output: { type: 'json', value: { denied: true, message: 'no' } },
          },
        ],
      })
    })

    it('removes private fields and paths when replaying legacy tools', () => {
      const parts: AgentMessagePart[] = [
        {
          type: 'tool',
          toolCallId: 'c1',
          toolName: 'create_connection',
          input: { host: 'example.com', password: 'private', ALPNProtocols: ['private'], ca: '/private/ca' },
          state: 'done',
          output: { connectionId: 'c' },
        },
        {
          type: 'tool',
          toolCallId: 'c2',
          toolName: 'get_connection',
          input: { connectionId: 'c' },
          state: 'done',
          output: {
            path: '/mqtt?token=private',
            username: 'private',
            cert: '/private/cert',
            key: '/private/key',
            hasCredentials: true,
          },
        },
        {
          type: 'tool',
          toolCallId: 'c3',
          toolName: 'inspect_certificate',
          input: { path: '/private/cert', keyPath: '/private/key' },
          state: 'done',
          output: { certificates: [{ subject: 'private', daysLeft: 5 }], key: { matchesCertificate: true } },
        },
        {
          type: 'tool',
          toolCallId: 'c4',
          toolName: 'read_logs',
          input: {},
          state: 'done',
          output: { lines: ['[INFO] username=private'] },
        },
      ]
      const history = JSON.stringify(toHistoryMessages([{ id: '1', role: 'assistant', content: '', parts }]))
      expect(history).not.to.contain('private')
      expect(history).to.contain('example.com')
      expect(history).to.contain('hasCredentials')
      expect(history).to.contain('matchesCertificate')
      expect(history).to.contain('daysLeft')
    })

    it('should build multimodal content for a user message with attachments', () => {
      const messages = toModelMessages(
        [
          {
            id: '1',
            role: 'user',
            content: 'connect with these',
            parts: [
              { type: 'attachment', kind: 'text', name: 'notes.txt', size: 5, text: 'hello' },
              { type: 'attachment', kind: 'certificate', name: 'ca.crt', size: 10, path: '/abs/ca.crt' },
              { type: 'attachment', kind: 'private-key', name: 'client.key', size: 20, path: '/abs/client.key' },
              {
                type: 'attachment',
                kind: 'image',
                name: 'shot.png',
                size: 4,
                mediaType: 'image/png',
                relativePath: 'conv/attachments/x.png',
              },
            ],
          },
        ],
        () => Buffer.from('image-bytes'),
      )

      const content = (messages[0] as { content: any[] }).content
      expect(content[0]).to.deep.equal({ type: 'text', text: 'connect with these' })
      expect(content[1].text).to.include('File: notes.txt')
      expect(content[1].text).to.include('hello')
      expect(content[2]).to.include({ type: 'image', mediaType: 'image/png' })
      expect(Buffer.from(content[2].image).toString()).to.equal('image-bytes')
      expect(JSON.stringify(content)).not.to.match(/ca\.crt|client\.key|\/abs\//)
    })

    it('should replace an image that is no longer on disk', () => {
      const messages = toModelMessages(
        [
          {
            id: '1',
            role: 'user',
            content: '',
            parts: [
              {
                type: 'attachment',
                kind: 'image',
                name: 'gone.png',
                size: 1,
                mediaType: 'image/png',
                relativePath: 'conv/gone.png',
              },
            ],
          },
        ],
        () => null,
      )

      expect((messages[0] as { content: any[] }).content).to.deep.equal([
        { type: 'text', text: '\n\n[image gone.png is no longer available]' },
      ])
    })

    it('should separate an attached text from the text before it', () => {
      const messages = toModelMessages([
        {
          id: '1',
          role: 'user',
          content: 'publish to e2e/f03/data',
          parts: [{ type: 'attachment', kind: 'text', name: 'sample.json', size: 20, text: '{"a":1}' }],
        },
      ])

      const content = (messages[0] as { content: { type: string; text: string }[] }).content
      const joined = content.map((part) => part.text).join('')
      expect(joined).to.contain('e2e/f03/data\n\nFile: sample.json')
      expect(joined).to.not.contain('dataFile:')
    })

    it('should note a truncated text attachment', () => {
      const messages = toModelMessages([
        {
          id: '1',
          role: 'user',
          content: '',
          parts: [
            { type: 'attachment', kind: 'text', name: 'big.log', size: 200 * 1024, text: 'first', truncated: true },
          ],
        },
      ])

      expect((messages[0] as { content: any[] }).content[0].text).to.include(
        '[truncated: showing the first 64 KB of 200 KB]',
      )
    })

    it('should prepend the selected Skill line for a user message', () => {
      const messages = toModelMessages([
        {
          id: '1',
          role: 'user',
          content: 'make a payload',
          parts: [{ type: 'skill', skill: 'payload' }],
        },
      ])

      expect((messages[0] as { content: any[] }).content).to.deep.equal([
        {
          type: 'text',
          text:
            '[Skill selected by the user: payload] Call use_skill with that skill first, then follow it.\n' +
            'make a payload',
        },
      ])
    })

    it('should tell the model which connections were mentioned, name and id only', () => {
      const messages = toModelMessages([
        {
          id: '1',
          role: 'user',
          content: 'connect to it',
          parts: [
            { type: 'connection', connectionId: 'c1', name: 'Local broker' },
            { type: 'connection', connectionId: 'c2', name: 'Prod' },
          ],
        },
      ])

      const text = (messages[0] as { content: any[] }).content[0].text
      expect(text).to.equal(
        '[Connections attached to this message: "Local broker" (id: c1), "Prod" (id: c2)] ' +
          'Read them with get_connection before using them.\n' +
          'connect to it',
      )
      expect(text).to.not.contain('password')
    })

    it('should put the Skill line before the mentioned connections', () => {
      const messages = toModelMessages([
        {
          id: '1',
          role: 'user',
          content: 'check it',
          parts: [
            { type: 'connection', connectionId: 'c1', name: 'Local broker' },
            { type: 'skill', skill: 'mqttx_diagnostics' },
          ],
        },
      ])

      const text = (messages[0] as { content: any[] }).content[0].text
      expect(text.indexOf('[Skill selected by the user')).to.equal(0)
      expect(text.indexOf('[Connections attached to this message')).to.be.greaterThan(0)
      expect(text.indexOf('[Connections attached to this message')).to.be.lessThan(text.indexOf('check it'))
    })

    it('should send a user message that only mentions a connection', () => {
      const messages = toModelMessages([
        {
          id: '1',
          role: 'user',
          content: '',
          parts: [{ type: 'connection', connectionId: 'c1', name: 'Local broker' }],
        },
      ])

      expect((messages[0] as { content: any[] }).content).to.deep.equal([
        {
          type: 'text',
          text:
            '[Connections attached to this message: "Local broker" (id: c1)] ' +
            'Read them with get_connection before using them.',
        },
      ])
    })

    it('should keep a literal @connection in old messages as text', () => {
      const messages = toModelMessages([
        {
          id: '1',
          role: 'user',
          content: 'have a look at @connection',
          parts: [],
        },
      ])

      expect(messages).to.deep.equal([{ role: 'user', content: 'have a look at @connection' }])
    })
  })

  describe('toHistoryMessages', () => {
    const marker = (id: string, summary: string, untilMessageId: string): AgentMessage => ({
      id,
      role: 'system',
      content: summary,
      parts: [{ type: 'compaction', summary, untilMessageId, messageCount: 2, createdAt: 1 }],
    })

    it('should send the whole conversation when nothing was compacted', () => {
      const messages: AgentMessage[] = [
        { id: '1', role: 'user', content: 'Hello' },
        { id: '2', role: 'assistant', content: 'Hi' },
      ]

      expect(toHistoryMessages(messages)).to.deep.equal([
        { role: 'user', content: 'Hello' },
        { role: 'assistant', content: 'Hi' },
      ])
    })

    it('should send the summary in front of the messages it does not cover', () => {
      const messages: AgentMessage[] = [
        { id: '1', role: 'user', content: 'old question' },
        { id: '2', role: 'assistant', content: 'old answer' },
        marker('3', 'they talked about sensors', '2'),
        { id: '4', role: 'user', content: 'new question' },
      ]

      expect(toHistoryMessages(messages)).to.deep.equal([
        { role: 'user', content: '[Summary of the earlier conversation]\nthey talked about sensors' },
        { role: 'user', content: 'new question' },
      ])
    })

    it('should use only the newest marker', () => {
      const messages: AgentMessage[] = [
        marker('1', 'first summary', '0'),
        { id: '2', role: 'user', content: 'question' },
        marker('3', 'second summary', '2'),
        { id: '4', role: 'assistant', content: 'answer' },
      ]

      const result = toHistoryMessages(messages)
      expect(result).to.have.length(2)
      expect((result[0] as { content: string }).content).to.contain('second summary')
      expect((result[0] as { content: string }).content).to.not.contain('first summary')
      expect(result[1]).to.deep.equal({ role: 'assistant', content: 'answer' })
    })

    it('should never send a compaction marker as a system message', () => {
      const messages: AgentMessage[] = [marker('1', 'summary', '0')]

      expect(toModelMessages(messages)).to.deep.equal([])
      expect(toHistoryMessages(messages)).to.deep.equal([
        { role: 'user', content: '[Summary of the earlier conversation]\nsummary' },
      ])
    })

    it('should keep the summary when the covered message is no longer in the list', () => {
      const messages: AgentMessage[] = [marker('1', 'summary', 'gone'), { id: '2', role: 'user', content: 'question' }]

      expect(toHistoryMessages(messages)).to.deep.equal([
        { role: 'user', content: '[Summary of the earlier conversation]\nsummary' },
        { role: 'user', content: 'question' },
      ])
    })

    it('should find the newest marker of a conversation', () => {
      const messages: AgentMessage[] = [{ id: '1', role: 'user', content: 'Hello' }, marker('2', 'summary', '1')]

      expect(findLastCompaction(messages)?.part.summary).to.equal('summary')
      expect(findLastCompaction([{ id: '1', role: 'user', content: 'Hello' }])).to.equal(null)
    })
  })
})
