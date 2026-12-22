import { expect } from 'chai'
import { getContextWindow } from '@/utils/ai/agent/contextBudget'
import { buildReasoningCallOptions } from '@/utils/ai/reasoning'
import {
  AImodelsOptions,
  loadSystemPrompt,
  getModelProvider,
  getModelLabel,
  getReasoningEfforts,
  supportsImages,
  supportsReasoning,
  withPerplexityIntegrationHeader,
} from '@/utils/ai/models'

describe('agent', () => {
  describe('loadSystemPrompt', () => {
    it('should load base prompt with language', () => {
      const result = loadSystemPrompt('en')

      // Check if it includes the base prompt
      expect(result).to.include('You are MQTTX Agent')

      // Check if it includes language setting
      expect(result).to.include('Please answer in English')
    })

    it('should include different content based on language', () => {
      const zhResult = loadSystemPrompt('zh')
      const enResult = loadSystemPrompt('en')
      const jaResult = loadSystemPrompt('ja')

      expect(zhResult).to.include('请使用中文回答')
      expect(enResult).to.include('Please answer in English')
      expect(jaResult).to.include('日本語で回答してください')
    })

    it('should include the skills list', () => {
      const result = loadSystemPrompt('en')

      expect(result).to.include('## Skills')
      expect(result).to.include('use_skill')
    })
  })

  describe('AImodelsOptions', () => {
    it('should have a non-empty label for every model', () => {
      AImodelsOptions.forEach((provider) => {
        provider.children.forEach((child) => {
          expect(child.label, `${provider.value} / ${child.value}`).to.be.a('string').that.is.not.empty
        })
      })
    })

    it('should keep model ids unique across providers', () => {
      // MQTTX derives the provider from the model id, so two providers must not share one
      const seen = new Map<string, string>()

      AImodelsOptions.forEach((provider) => {
        for (const { value: id } of [...provider.children, ...(provider.legacyModels ?? [])]) {
          expect(seen.has(id), `${id} is in ${seen.get(id)} and ${provider.value}`).to.equal(false)
          seen.set(id, provider.value)
        }
      })
    })

    it('keeps the original capabilities of saved models removed from the picker', () => {
      expect(getContextWindow('claude-opus-4-6')).to.equal(1000000)
      expect(getModelLabel('claude-opus-4-6')).to.equal('Claude Opus 4.6')
      expect(supportsImages('qwen3-coder-plus')).to.equal(false)
      expect(supportsReasoning('gpt-4o')).to.equal(false)
      expect(supportsReasoning('deployment-gpt-4o')).to.equal(false)
      expect(getReasoningEfforts('deployment-gpt-5')).to.deep.equal(['minimal', 'low', 'medium', 'high'])
    })

    it('should not list the retired -thinking model ids any more', () => {
      AImodelsOptions.forEach((provider) => {
        provider.children.forEach((child) => {
          expect(child.value.endsWith('-thinking'), `${provider.value} / ${child.value}`).to.equal(false)
        })
      })
    })
  })

  describe('getModelLabel', () => {
    it('should return the display name of a known model', () => {
      expect(getModelLabel('deepseek-flash')).to.equal('DeepSeek V4.1 Flash')
    })

    it('should return the raw id for a custom model', () => {
      expect(getModelLabel('my-custom-model')).to.equal('my-custom-model')
    })
  })

  describe('supportsImages', () => {
    it('should reject the models known to be text only', () => {
      const textOnly = ['deepseek-v4-pro', 'glm-5.3', 'minimax-m3', 'command-a-03-2025', 'qwen3.7-max']
      for (const model of textOnly) {
        expect(supportsImages(model), model).to.equal(false)
      }
    })

    it('should accept vision models', () => {
      expect(supportsImages('deepseek-flash')).to.equal(true)
      expect(supportsImages('gpt-6.1-terra')).to.equal(true)
      expect(supportsImages('gemini-helium')).to.equal(true)
      expect(supportsImages('claude-sonnet-4-6')).to.equal(true)
      expect(supportsImages('command-a-plus-05-2026')).to.equal(true)
      expect(supportsImages('glm-4.6v')).to.equal(true)
      expect(supportsImages('qwen-3.8-27b')).to.equal(true)
      expect(supportsImages('kimi-k3')).to.equal(true)
    })

    it('should accept a model id the user typed', () => {
      expect(supportsImages('my-custom-vision-model')).to.equal(true)
    })
  })

  describe('supportsReasoning', () => {
    it('should reject the models that cannot control their reasoning', () => {
      const fixed = [
        'grok-4.20-reasoning',
        'grok-4.20-non-reasoning',
        'mistral-large-latest',
        'llama-3.3-70b-versatile',
        'llama-3.1-8b-instant',
        'command-a-03-2025',
        'command-r7b-12-2024',
        'deepseek-ai/DeepSeek-V3',
      ]
      for (const model of fixed) {
        expect(supportsReasoning(model), model).to.equal(false)
      }
    })

    it('should accept the models that can be asked for a strength', () => {
      const adjustable = [
        'gpt-5.2',
        'deepseek-flash',
        'claude-sonnet-4-6',
        'grok-4.7',
        'gemini-3.8-flash',
        'mistral-5-flash',
        'openai/gpt-oss-120b',
        'command-a-reasoning-08-2025',
        'deepseek-ai/DeepSeek-V4.1-Flash',
        'accounts/fireworks/models/minimax-m4',
        'qwen-3.8-27b',
        'kimi-k3',
        'minimax-m3',
        'glm-5.3',
        'perplexity/sonar',
        'openai/gpt-6.3-astra',
      ]
      for (const model of adjustable) {
        expect(supportsReasoning(model), model).to.equal(true)
      }
    })

    it('should accept a model id the user typed', () => {
      expect(supportsReasoning('my-custom-reasoning-model')).to.equal(true)
    })
  })

  describe('getModelProvider', () => {
    for (const { value: providerType, children } of AImodelsOptions) {
      it(`should preserve the model id with default and custom endpoints for ${providerType}`, () => {
        const model = children[0].value.replace(/^deployment-/, '')
        for (const baseURL of ['', 'https://proxy.example.test/v1']) {
          const instance = getModelProvider({ model, baseURL, apiKey: 'test-key', providerType })
          expect(instance.modelId).to.equal(model)
        }
      })
    }

    describe('streaming requests with Agent tools', () => {
      const originalFetch = globalThis.fetch

      afterEach(() => {
        globalThis.fetch = originalFetch
      })

      const captureToolRequest = async (opts: Parameters<typeof getModelProvider>[0]) => {
        let url = ''
        let reasoningEffort: string | undefined
        globalThis.fetch = async (input, init) => {
          url = input.toString()
          const body = JSON.parse(String(init?.body))
          reasoningEffort = body.reasoning_effort
          expect(body.stream).to.equal(true)
          expect(body.tools[0].function.name).to.equal('list_connections')
          return new Response('data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } })
        }
        await getModelProvider(opts).doStream({
          ...buildReasoningCallOptions({
            provider: opts.providerType,
            reasoning: 'high',
            modelSupportsReasoning: supportsReasoning(opts.model),
            efforts: getReasoningEfforts(opts.model),
          }),
          prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
          tools: [{ type: 'function', name: 'list_connections', inputSchema: { type: 'object', properties: {} } }],
        })
        return { url, reasoningEffort }
      }

      for (const { value: providerType, children } of AImodelsOptions) {
        if (providerType !== 'OpenAI' && providerType !== 'Azure OpenAI') continue
        for (const { value } of children) {
          it(`matches the reasoning control to the tool request for ${providerType} preset ${value}`, async () => {
            const { url, reasoningEffort } = await captureToolRequest({
              model: value.replace(/^deployment-/, ''),
              baseURL: providerType === 'Azure OpenAI' ? 'my-azure-resource' : 'https://api.openai.com/v1',
              apiKey: 'test-key',
              providerType,
            })
            expect(url).to.include('/chat/completions')
            expect(reasoningEffort).to.equal(supportsReasoning(value) ? 'high' : 'none')
          })
        }
      }

      it('should use Chat Completions for OpenAI-compatible hosts', async () => {
        const { url } = await captureToolRequest({
          model: 'deepseek-ai/DeepSeek-V3',
          baseURL: 'https://api.siliconflow.cn/v1',
          apiKey: 'test-key-siliconflow',
          providerType: 'SiliconFlow',
        })
        expect(url).to.equal('https://api.siliconflow.cn/v1/chat/completions')
      })

      for (const baseURL of [
        'https://my-azure-resource.openai.azure.com/?api-version=2025-01-01-preview',
        'my-azure-resource?api-version=2025-01-01-preview',
      ]) {
        it(`should use a deployment-based Azure URL for ${baseURL}`, async () => {
          const { url } = await captureToolRequest({
            model: 'gpt-6.1-terra',
            baseURL,
            apiKey: 'test-key-azure',
            providerType: 'Azure OpenAI',
          })
          expect(url).to.equal(
            'https://my-azure-resource.openai.azure.com/openai/deployments/gpt-6.1-terra/chat/completions?api-version=2025-01-01-preview',
          )
        })
      }
    })
  })

  describe('withPerplexityIntegrationHeader', () => {
    it('should add X-Pplx-Integration for the default and official Perplexity hosts', () => {
      expect(withPerplexityIntegrationHeader().headers).to.deep.equal({
        'X-Pplx-Integration': 'mqttx',
      })
      expect(withPerplexityIntegrationHeader({ baseURL: undefined }).headers).to.deep.equal({
        'X-Pplx-Integration': 'mqttx',
      })
      expect(withPerplexityIntegrationHeader({ baseURL: null as unknown as string }).headers).to.deep.equal({
        'X-Pplx-Integration': 'mqttx',
      })
      expect(withPerplexityIntegrationHeader({ baseURL: 'https://api.perplexity.ai' }).headers).to.deep.equal({
        'X-Pplx-Integration': 'mqttx',
      })
    })

    it('should not add X-Pplx-Integration for an empty baseURL or custom endpoints', () => {
      expect(withPerplexityIntegrationHeader({ baseURL: '' }).headers).to.equal(undefined)
      expect(withPerplexityIntegrationHeader({ baseURL: 'https://proxy.example.com/v1' }).headers).to.equal(undefined)
    })

    it('should preserve caller-supplied X-Pplx-Integration headers case-insensitively', () => {
      const result = withPerplexityIntegrationHeader({
        baseURL: 'https://api.perplexity.ai',
        headers: {
          'x-Pplx-Integration': 'custom-client',
          'X-Other': 'keep',
        },
      })
      expect(result.headers).to.deep.equal({
        'x-Pplx-Integration': 'custom-client',
        'X-Other': 'keep',
      })
    })
  })
})
