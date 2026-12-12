import { expect } from 'chai'
import { Container } from 'typedi'
import Vue from 'vue'
import AgentPanel from '@/components/agent/AgentPanel.vue'
import type { OutgoingMessage } from '@/utils/ai/agent/attachments'
import { ApprovalGate } from '@/utils/ai/agent/approval'

const { methods, computed } = (AgentPanel as any).options
const message = (content: string): OutgoingMessage => ({ content, attachments: [] })

/** Use the panel's real submit, finish and callback paths without opening a database or calling a provider. */
const createPanel = () => {
  const sent: string[] = []
  const errors: string[] = []
  const composer = {
    draft: null as OutgoingMessage | null,
    snapshotDraft: () => composer.draft,
    restoreDraft: (draft: OutgoingMessage | null) => (composer.draft = draft),
  }
  const panel: any = {
    ...methods,
    $refs: { composer },
    $set: Vue.set,
    $delete: Vue.delete,
    $message: { error: (text: string) => errors.push(text) },
    $log: { info: () => undefined, error: () => undefined },
    conversationId: 'A',
    queues: {},
    drafts: new Map(),
    messages: [],
    gate: new ApprovalGate(),
    allowedTools: new Set(),
    startCancelled: false,
    updateFrame: null,
    get activeQueue() {
      return computed.activeQueue.get.call(this)
    },
    get queuedMessages() {
      return computed.queuedMessages.get.call(this)
    },
    checkAPIKey: async () => true,
    saveUserMessage: async (id: string, text: string) => sent.push(`${id}:${text}`),
    emitStatus: () => undefined,
    refreshConnections: async () => undefined,
    refreshContextUsage: async () => undefined,
    historyForModel: async () => [],
    buildDeps: () => ({}),
    initializeAgent() {
      methods.initializeAgent.call(this)
      this.aiAgent.generateResponse = () => this.aiAgent.onStreamStart()
    },
  }
  return { panel, sent, errors, composer }
}

describe('Agent conversation queue', () => {
  it('sends a single queued message per completed reply in FIFO order', async () => {
    const { panel, sent } = createPanel()
    await panel.generateAIResponse()
    panel.enqueueMessage(message('one'))
    panel.enqueueMessage(message('two'))
    await panel.aiAgent.onComplete({})
    expect(sent).to.deep.equal(['A:one'])
    expect(panel.queuedMessages).to.deep.equal([message('two')])
    await panel.aiAgent.onComplete({})
    expect(sent).to.deep.equal(['A:one', 'A:two'])
    expect(panel.activeQueue).to.equal(undefined)
  })

  it('keeps stopped work paused after a separate reply until explicitly resumed', async () => {
    const { panel, sent } = createPanel()
    await panel.generateAIResponse()
    panel.enqueueMessage(message('held'))
    panel.abortAIResponse()
    await panel.aiAgent.onAbort({})
    await panel.sendMessage('independent')
    await panel.aiAgent.onComplete({})
    expect(sent).to.deep.equal(['A:independent'])
    expect(panel.activeQueue.paused).to.equal(true)

    let resumed: Promise<void> | undefined
    panel.sendNextQueued = () => (resumed = methods.sendNextQueued.call(panel))
    panel.resumeQueue()
    await resumed
    expect(sent).to.deep.equal(['A:independent', 'A:held'])
  })

  it('isolates drafts, queued messages and late callbacks across conversations', async () => {
    const { panel, sent, composer } = createPanel()
    await panel.generateAIResponse()
    const oldAgent = panel.aiAgent
    panel.enqueueMessage(message('private'))
    composer.draft = message('draft A')
    panel.activateConversation('B')
    expect(panel.queuedMessages).to.be.empty
    expect(composer.draft).to.equal(null)

    await panel.sendMessage('new')
    panel.enqueueMessage(message('next'))
    composer.draft = message('draft B')
    await oldAgent.onComplete({})
    expect(panel.isResponseStream).to.equal(true)
    expect(sent).to.deep.equal(['B:new'])
    await panel.aiAgent.onComplete({})
    expect(sent).to.deep.equal(['B:new', 'B:next'])
    panel.activateConversation('A')
    expect(panel.queuedMessages).to.deep.equal([message('private')])
    expect(panel.activeQueue.paused).to.equal(true)
    expect(composer.draft).to.deep.equal(message('draft A'))
    panel.activateConversation('B')
    expect(composer.draft).to.deep.equal(message('draft B'))
  })

  it('pauses on a provider error and preserves the unsent item', async () => {
    const { panel, sent } = createPanel()
    await panel.generateAIResponse()
    panel.enqueueMessage(message('pending'))
    await panel.aiAgent.onError(new Error('offline'), {})
    expect(panel.activeQueue.paused).to.equal(true)
    expect(panel.queuedMessages).to.deep.equal([message('pending')])
    expect(sent).to.be.empty
  })

  it('does not drain the queue when the reply reached its step limit', async () => {
    const { panel, sent } = createPanel()
    await panel.generateAIResponse()
    panel.enqueueMessage(message('pending'))
    const originalGet = Container.get
    try {
      ;(Container as any).get = () => ({ create: async () => undefined, touch: async () => undefined })
      await panel.aiAgent.onComplete({ parts: [{ type: 'step-limit', steps: 10 }] })
    } finally {
      Container.get = originalGet
    }
    expect(sent).to.be.empty
    expect(panel.activeQueue.paused).to.equal(true)
    expect(panel.queuedMessages).to.deep.equal([message('pending')])
  })

  it('retains the entire queue when the first message cannot be saved', async () => {
    const { panel, errors } = createPanel()
    await panel.generateAIResponse()
    panel.enqueueMessage(message('one'))
    panel.enqueueMessage(message('two'))
    panel.saveUserMessage = async () => {
      throw new Error('write failed')
    }
    await panel.aiAgent.onComplete({})
    expect(errors).to.deep.equal(['write failed'])
    expect(panel.activeQueue.paused).to.equal(true)
    expect(panel.queuedMessages).to.deep.equal([message('one'), message('two')])
    expect(panel.isSending).to.equal(false)
  })
})
