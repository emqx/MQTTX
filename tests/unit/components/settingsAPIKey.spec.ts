import { expect } from 'chai'
import { ipcRenderer } from 'electron'
import { DEFAULT_AI_API_HOST, DEFAULT_AI_MODEL } from '@/utils/data'

// jsdom lacks an API Monaco calls while registering its clipboard contribution
;(document as any).queryCommandSupported = () => false
// Required lazily so the Monaco polyfill above runs first
const Settings = require('@/views/settings/index.vue').default

const context = (openAIAPIKey: string, model = DEFAULT_AI_MODEL, openAIAPIHost = DEFAULT_AI_API_HOST) => {
  const saved: Array<Partial<App>> = []
  return {
    ...Settings.options.methods,
    saved,
    model,
    openAIAPIHost,
    openAIAPIKey,
    aiConfig: { model, openAIAPIHost, openAIAPIKey: '' },
    actionSetOpenAIAPIKey: ({ openAIAPIKey }: App) => saved.push({ openAIAPIKey }),
    actionSetModel: ({ model }: App) => saved.push({ model }),
    actionSetOpenAIAPIHost: ({ openAIAPIHost }: App) => saved.push({ openAIAPIHost }),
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
    const ctx = context('stored-key')
    await ctx.getAIConfigs()
    expect(ctx.aiConfig.openAIAPIKey).to.equal('sk-old')
    await ctx.handleAIConfigChanged('apiKey')
    expect(ctx.saved).to.deep.equal([])
    expect(requests).to.deep.equal([['apiKey:decrypt', 'stored-key']])
  })

  it('saves the encrypted result for a changed key', async () => {
    const ctx = context('stored-key')
    await ctx.getAIConfigs()
    ctx.aiConfig.openAIAPIKey = 'sk-new'
    await ctx.handleAIConfigChanged('apiKey')
    expect(ctx.saved).to.deep.equal([{ openAIAPIKey: 'encrypted-key' }])
    expect(requests).to.deep.equal([
      ['apiKey:decrypt', 'stored-key'],
      ['apiKey:encrypt', 'sk-new'],
    ])
  })

  it('clears the stored key when the input is emptied', async () => {
    const ctx = context('stored-key')
    await ctx.getAIConfigs()
    ctx.aiConfig.openAIAPIKey = ''
    await ctx.handleAIConfigChanged('apiKey')
    expect(ctx.saved).to.deep.equal([{ openAIAPIKey: '' }])
    expect(requests).to.deep.equal([
      ['apiKey:decrypt', 'stored-key'],
      ['apiKey:encrypt', ''],
    ])
  })

  it('falls back to the default DeepSeek model and host when cleared without a key', async () => {
    const ctx = context('', 'gpt-4o', 'https://api.openai.com/v1')
    ctx.aiConfig.model = ''
    ctx.aiConfig.openAIAPIHost = ''
    await ctx.handleAIConfigChanged('model')
    await ctx.handleAIConfigChanged('host')
    expect(ctx.saved).to.deep.equal([{ model: DEFAULT_AI_MODEL }, { openAIAPIHost: DEFAULT_AI_API_HOST }])
  })

  for (const [host, model] of [
    ['https://api.openai.com/v1', 'gpt-4o'],
    ['http://localhost:11434/v1', 'custom-model'],
  ]) {
    it(`restores the model and host on ${host} when cleared with a saved key`, async () => {
      const ctx = context('stored-key', model, host)
      await ctx.getAIConfigs()
      ctx.handleModelInput('')
      await ctx.handleAIConfigChanged('model')
      expect(ctx.aiConfig.model).to.equal(model)
      ctx.aiConfig.openAIAPIHost = ''
      await ctx.handleAIConfigChanged('host')
      expect(ctx.aiConfig.openAIAPIHost).to.equal(host)
      expect(ctx.saved).to.deep.equal([])
    })
  }

  it('still saves an explicitly entered host and model with a configured key', async () => {
    const ctx = context('stored-key')
    ctx.aiConfig.openAIAPIHost = 'https://api.openai.com/v1'
    await ctx.handleAIConfigChanged('host')
    ctx.handleModelInput('gpt-5.2')
    await ctx.handleAIConfigChanged('model')
    expect(ctx.saved).to.deep.equal([{ openAIAPIHost: 'https://api.openai.com/v1' }, { model: 'gpt-5.2' }])
  })
})
