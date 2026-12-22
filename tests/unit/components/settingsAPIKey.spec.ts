import { expect } from 'chai'
import { ipcRenderer } from 'electron'
import { DEFAULT_AI_API_HOST, DEFAULT_AI_MODEL } from '@/utils/data'

// jsdom lacks an API Monaco calls while registering its clipboard contribution
;(document as any).queryCommandSupported = () => false
// Required lazily so the Monaco polyfill above runs first
const Settings = require('@/views/settings/index.vue').default

const methods = (Settings as any).options.methods

const context = (storedKey: string) => {
  const saved: Array<{ openAIAPIKey: string }> = []
  const savedModels: Array<{ model: string }> = []
  const savedHosts: Array<{ openAIAPIHost: string }> = []
  return {
    saved,
    savedModels,
    savedHosts,
    ctx: {
      aiConfig: {
        model: DEFAULT_AI_MODEL,
        openAIAPIKey: '',
        openAIAPIHost: DEFAULT_AI_API_HOST,
      },
      openAIAPIKey: storedKey,
      model: DEFAULT_AI_MODEL,
      openAIAPIHost: DEFAULT_AI_API_HOST,
      actionSetOpenAIAPIKey: (payload: { openAIAPIKey: string }) => saved.push(payload),
      actionSetModel: (payload: { model: string }) => savedModels.push(payload),
      actionSetOpenAIAPIHost: (payload: { openAIAPIHost: string }) => savedHosts.push(payload),
    },
  }
}

describe('Settings AI API key', () => {
  const originalInvoke = ipcRenderer.invoke
  const requests: Array<[string, string]> = []

  beforeEach(() => {
    requests.length = 0
    ;(ipcRenderer as any).invoke = async (channel: string, value: string) => {
      requests.push([channel, value])
      if (channel === 'apiKey:decrypt') return 'sk-old'
      if (channel === 'apiKey:encrypt') return value ? 'encrypted-key' : ''
      throw new Error(`Unexpected IPC channel: ${channel}`)
    }
  })

  afterEach(() => {
    ;(ipcRenderer as any).invoke = originalInvoke
  })

  it('shows plaintext without saving or decrypting again on an unchanged blur', async () => {
    const { ctx, saved } = context('stored-key')
    await methods.getAIConfigs.call(ctx)
    expect(ctx.aiConfig.openAIAPIKey).to.equal('sk-old')
    await methods.handleAIConfigChanged.call(ctx, 'apiKey')
    expect(saved).to.deep.equal([])
    expect(requests).to.deep.equal([['apiKey:decrypt', 'stored-key']])
  })

  it('saves the encrypted result for a changed key', async () => {
    const { ctx, saved } = context('stored-key')
    await methods.getAIConfigs.call(ctx)
    ctx.aiConfig.openAIAPIKey = 'sk-new'
    await methods.handleAIConfigChanged.call(ctx, 'apiKey')
    expect(saved).to.deep.equal([{ openAIAPIKey: 'encrypted-key' }])
    expect(requests).to.deep.equal([
      ['apiKey:decrypt', 'stored-key'],
      ['apiKey:encrypt', 'sk-new'],
    ])
  })

  it('clears the stored key when the input is emptied', async () => {
    const { ctx, saved } = context('stored-key')
    await methods.getAIConfigs.call(ctx)
    ctx.aiConfig.openAIAPIKey = ''
    await methods.handleAIConfigChanged.call(ctx, 'apiKey')
    expect(saved).to.deep.equal([{ openAIAPIKey: '' }])
    expect(requests).to.deep.equal([
      ['apiKey:decrypt', 'stored-key'],
      ['apiKey:encrypt', ''],
    ])
  })

  it('falls back to the default DeepSeek model and host when cleared without a key', async () => {
    const { ctx, savedModels, savedHosts } = context('')
    ctx.openAIAPIHost = 'https://api.openai.com/v1'
    ctx.model = 'gpt-4o'
    ctx.aiConfig.model = ''
    ctx.aiConfig.openAIAPIHost = ''
    await methods.handleAIConfigChanged.call(ctx, 'model')
    await methods.handleAIConfigChanged.call(ctx, 'host')
    expect(savedModels).to.deep.equal([{ model: DEFAULT_AI_MODEL }])
    expect(savedHosts).to.deep.equal([{ openAIAPIHost: DEFAULT_AI_API_HOST }])
  })

  for (const [host, model] of [
    ['https://api.openai.com/v1', 'gpt-4o'],
    ['http://localhost:11434/v1', 'custom-model'],
  ]) {
    it(`restores the model and host on ${host} when cleared with a saved key`, async () => {
      const { ctx, saved, savedHosts, savedModels } = context('stored-key')
      ctx.openAIAPIHost = host
      ctx.model = model
      await methods.getAIConfigs.call(ctx)
      methods.handleModelInput.call(ctx, '')
      await methods.handleAIConfigChanged.call(ctx, 'model')
      expect(savedModels).to.deep.equal([])
      expect(ctx.aiConfig.model).to.equal(model)
      ctx.aiConfig.openAIAPIHost = ''
      await methods.handleAIConfigChanged.call(ctx, 'host')
      expect(ctx.aiConfig.openAIAPIHost).to.equal(host)
      expect(savedHosts).to.deep.equal([])
      expect(saved).to.deep.equal([])
    })
  }

  it('still saves an explicitly entered host and model with a configured key', async () => {
    const { ctx, savedHosts, savedModels } = context('stored-key')
    ctx.aiConfig.openAIAPIHost = 'https://api.openai.com/v1'
    await methods.handleAIConfigChanged.call(ctx, 'host')
    methods.handleModelInput.call(ctx, 'gpt-5.2')
    await methods.handleAIConfigChanged.call(ctx, 'model')
    expect(savedHosts).to.deep.equal([{ openAIAPIHost: 'https://api.openai.com/v1' }])
    expect(savedModels).to.deep.equal([{ model: 'gpt-5.2' }])
  })
})
