import { expect } from 'chai'
import { app } from 'electron'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { Container } from 'typedi'
import Vue from 'vue'
import AgentPanel from '@/components/agent/AgentPanel.vue'
import type { OutgoingMessage } from '@/utils/ai/agent/attachments'
import { ApprovalGate } from '@/utils/ai/agent/approval'
import { getDefaultRecord } from '@/utils/mqttUtils'

const { methods, computed } = (AgentPanel as any).options
const message = (content: string): OutgoingMessage => ({ content, attachments: [] })

/** Use the panel's real submit, finish and callback paths without opening a database or calling a provider. */
const createPanel = () => {
  const sent: string[] = []
  const errors: string[] = []
  const warnings: string[] = []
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
    $tc: (key: string) => key,
    $message: { error: (text: string) => errors.push(text), warning: (text: string) => warnings.push(text) },
    $log: { info: () => undefined, error: () => undefined, warn: () => undefined },
    conversationId: 'A',
    queues: {},
    usageByConversation: {},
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
    initializeAgent(model?: string) {
      const agent = methods.initializeAgent.call(this, model)
      agent.generateResponse = async () => undefined
      return agent
    },
  }
  return { panel, sent, errors, warnings, composer }
}

describe('Agent reply in the list', () => {
  it('shows that it waits until the first part of the reply takes its place', async () => {
    const { panel } = createPanel()
    const { requestAnimationFrame } = window
    let showUpdate!: FrameRequestCallback
    window.requestAnimationFrame = (callback) => {
      showUpdate = callback
      return 1
    }
    try {
      await panel.generateAIResponse()
      panel.aiAgent.onUpdate({ parts: [{ type: 'reasoning', text: 'thinking' }] })
      expect([panel.isSending, panel.streamingMessage]).to.deep.equal([true, null])
      showUpdate(0)
      expect(panel.isSending).to.equal(false)
      expect(panel.streamingMessage.parts).to.have.length(1)
    } finally {
      window.requestAnimationFrame = requestAnimationFrame
    }
  })
  it('swaps the streamed copy for the saved reply in one step', async () => {
    const { panel } = createPanel()
    const originalGet = Container.get
    let touched!: () => void
    const touch = () => new Promise<void>((resolve) => (touched = resolve))
    const shown = () => [panel.messages.length, Boolean(panel.streamingMessage)]
    try {
      ;(Container as any).get = () => ({ create: async () => undefined, touch })
      await panel.generateAIResponse()
      panel.streamingMessage = { parts: [{ type: 'text', text: 'Done' }] }
      const finished = panel.aiAgent.onComplete({ conversationId: 'A', content: 'Done' })
      await new Promise((resolve) => setTimeout(resolve))
      expect(shown()).to.deep.equal([0, true])
      touched()
      await finished
      expect(shown()).to.deep.equal([1, false])
    } finally {
      Container.get = originalGet
    }
  })
})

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

    await panel.resumeQueue()
    expect(sent).to.deep.equal(['A:independent', 'A:held'])
  })

  describe('queued images', () => {
    const vision = 'deepseek-flash'
    const textOnly = 'deepseek-v4-pro'
    const getPath = app.getPath
    let root: string

    beforeEach(() => {
      root = fs.mkdtempSync(path.join(os.tmpdir(), 'mqttx-agent-queue-'))
      app.getPath = () => root
    })

    afterEach(() => {
      app.getPath = getPath
      fs.rmSync(root, { recursive: true, force: true })
    })

    const imageMessage = (onRead: () => void): OutgoingMessage => {
      const file = {
        async arrayBuffer() {
          onRead()
          return new Uint8Array([1]).buffer
        },
      } as Blob
      return { content: 'image', attachments: [{ kind: 'image', name: 'test.png', size: 1, file }] }
    }

    for (const mode of ['manual resume', 'automatic send']) {
      it(`pauses before reading an unsupported image on ${mode} and preserves FIFO order`, async () => {
        const { panel, sent, warnings, errors } = createPanel()
        let reads = 0
        const image = imageMessage(() => reads++)
        const next = message('next')
        panel.model = vision
        await panel.generateAIResponse()
        panel.enqueueMessage(image)
        panel.enqueueMessage(next)
        if (mode === 'manual resume') {
          panel.abortAIResponse()
          await panel.aiAgent.onAbort({})
          panel.model = textOnly
          await panel.resumeQueue()
        } else {
          panel.model = textOnly
          await panel.aiAgent.onComplete({})
        }

        expect(reads).to.equal(0)
        expect(sent).to.be.empty
        expect(warnings).to.deep.equal(['agent.attachments.noVision'])
        expect(panel.activeQueue.paused).to.equal(true)
        expect(panel.queuedMessages).to.deep.equal([image, next])
        expect(panel.isSending).to.equal(false)

        panel.model = vision
        await panel.resumeQueue()
        expect(reads).to.equal(1)
        expect(sent).to.deep.equal(['A:image'])
        expect(panel.queuedMessages).to.deep.equal([next])
        await panel.aiAgent.onComplete({})
        expect(sent).to.deep.equal(['A:image', 'A:next'])
        expect(errors).to.be.empty
      })
    }

    for (const step of ['reading the image', 'saving the message']) {
      it(`keeps the validated model if the selection changes while ${step}`, async () => {
        const { panel, sent } = createPanel()
        panel.model = vision
        await panel.generateAIResponse()
        const save = panel.saveUserMessage
        panel.saveUserMessage = async (...args: unknown[]) => {
          if (step === 'saving the message') panel.model = textOnly
          await save(...args)
        }
        panel.enqueueMessage(
          imageMessage(() => {
            if (step === 'reading the image') panel.model = textOnly
          }),
        )
        await panel.aiAgent.onComplete({})
        expect(sent).to.deep.equal(['A:image'])
        expect(panel.model).to.equal(textOnly)
        expect(panel.aiAgent.model).to.equal(vision)
        const original = panel.aiAgent
        await original.onError(new Error('prompt is too long'), {})
        expect(panel.aiAgent).not.to.equal(original)
        expect(panel.aiAgent.model).to.equal(vision)
      })
    }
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
    const prompt = panel.requestCredentials(panel.gate, getDefaultRecord(), false, {
      toolCallId: 'login',
      focus: 'default',
    })
    panel.aiAgent.onUsage({ totalTokens: 12, inputTokens: 10, outputTokens: 2 })
    oldAgent.onUsage({ totalTokens: 99 })
    await oldAgent.onComplete({})
    expect(panel.usageByConversation).to.deep.equal({ B: { totalTokens: 12, inputTokens: 10, outputTokens: 2 } })
    expect(panel.credentialQueue).to.have.length(1)
    expect(panel.credentialQueue[0].toolCallId).to.equal('login')
    expect(panel.isResponseStream).to.equal(true)
    expect(sent).to.deep.equal(['B:new'])
    panel.gate.decide('login', 'deny')
    expect(await prompt).to.equal(false)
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
