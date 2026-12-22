import { expect } from 'chai'
import {
  AImodelsOptions,
  loadSystemPrompt,
  getModelProvider,
  getModelLabel,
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
        const ids = provider.children.map((child) => child.value)
        for (const id of [...ids, ...(provider.legacyModelIds ?? [])]) {
          expect(seen.has(id), `${id} is in ${seen.get(id)} and ${provider.value}`).to.equal(false)
          seen.set(id, provider.value)
        }
      })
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
    const providers: Array<[string, string, string, string]> = [
      ['deepseek-flash', 'https://api.deepseek.com/v1', 'test-key-deepseek', 'DeepSeek'],
      ['gpt-6.1-terra', 'https://api.openai.com/v1', 'test-key-openai', 'OpenAI'],
      ['claude-sonnet-4-6', 'https://api.anthropic.com/v1', 'test-key-anthropic', 'Anthropic'],
      ['grok-4.7', 'https://api.x.ai/v1', 'test-key-xai', 'xAI'],
      ['gemini-helium', 'https://generativelanguage.googleapis.com/v1beta', 'test-key-google', 'Google'],
      ['deepseek-ai/DeepSeek-V3', 'https://api.siliconflow.cn/v1', 'test-key-siliconflow', 'SiliconFlow'],
      ['qwen3.7-max', 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', 'test-key-alibaba', 'Alibaba'],
      ['mistral-large-latest', 'https://api.mistral.ai/v1', 'test-key-mistral', 'Mistral'],
      ['llama-3.3-70b-versatile', 'https://api.groq.com/openai/v1', 'test-key-groq', 'Groq'],
      ['command-a-03-2025', 'https://api.cohere.com/v2', 'test-key-cohere', 'Cohere'],
      ['deepseek-ai/DeepSeek-V4.1-Flash', 'https://api.together.xyz/v1', 'test-key-together', 'Together AI'],
      ['accounts/fireworks/models/glm-5p3', 'https://api.fireworks.ai/inference/v1', 'test-key-fireworks', 'Fireworks'],
      ['deepseek-ai/DeepSeek-V4.1-Flash-1214', 'https://api.deepinfra.com/v1', 'test-key-deepinfra', 'DeepInfra'],
      ['gpt-oss-120b', 'https://api.cerebras.ai/v1', 'test-key-cerebras', 'Cerebras'],
      ['kimi-k3', 'https://api.moonshot.ai/v1', 'test-key-moonshot', 'Moonshot AI'],
      ['minimax-m3', 'https://api.minimax.io/anthropic/v1', 'test-key-minimax', 'MiniMax'],
      ['glm-5.3', 'https://api.z.ai/api/paas/v4', 'test-key-zai', 'Z.AI'],
      ['perplexity/sonar', 'https://api.perplexity.ai', 'test-key-perplexity', 'Perplexity'],
      ['openai/gpt-6.3-astra', 'https://ai-gateway.vercel.sh/v4/ai', 'test-key-gateway', 'Vercel AI Gateway'],
    ]

    for (const [model, baseURL, apiKey, providerType] of providers) {
      it(`should return a provider instance for ${providerType}`, () => {
        expect(() => getModelProvider({ model, baseURL, apiKey, providerType } as any)).not.to.throw()
      })
    }

    it('should create a model for every provider in AImodelsOptions', () => {
      AImodelsOptions.forEach((provider) => {
        expect(
          () =>
            getModelProvider({
              model: provider.children[0].value,
              baseURL: '',
              apiKey: 'test-key',
              providerType: provider.value,
            } as any),
          provider.value,
        ).not.to.throw()
      })
    })

    it('should return a provider instance for Azure OpenAI using baseURL with api-version', () => {
      expect(() => {
        getModelProvider({
          model: 'gpt-6.1-terra',
          baseURL: 'https://my-azure-resource.openai.azure.com/?api-version=2025-01-01-preview',
          apiKey: 'test-key-azure',
          providerType: 'Azure OpenAI',
        })
      }).not.to.throw()
    })

    it('should return a provider instance for Azure OpenAI using resource name with api-version', () => {
      expect(() => {
        getModelProvider({
          model: 'gpt-6.1-terra',
          baseURL: 'my-azure-resource?api-version=2025-01-01-preview',
          apiKey: 'test-key-azure',
          providerType: 'Azure OpenAI',
        })
      }).not.to.throw()
    })

    it('should fallback to OpenAI if provider is misconfigured', () => {
      expect(() => {
        getModelProvider({
          model: 'gpt-6.1-terra',
          baseURL: '',
          apiKey: 'test-key-azure',
          providerType: 'Azure OpenAI',
        })
      }).not.to.throw()
    })

    describe('streaming requests with Agent tools', () => {
      const originalFetch = globalThis.fetch

      afterEach(() => {
        globalThis.fetch = originalFetch
      })

      const getRequestURL = async (opts: Parameters<typeof getModelProvider>[0]) => {
        let requestURL = ''
        globalThis.fetch = async (input, init) => {
          requestURL = input.toString()
          const body = JSON.parse(String(init?.body))
          expect(body.stream).to.equal(true)
          expect(body.tools[0].function.name).to.equal('list_connections')
          return new Response('data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } })
        }
        await getModelProvider(opts).doStream({
          prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
          tools: [{ type: 'function', name: 'list_connections', inputSchema: { type: 'object', properties: {} } }],
        })
        return requestURL
      }

      for (const { value: providerType, children } of AImodelsOptions) {
        if (providerType !== 'OpenAI' && providerType !== 'Azure OpenAI') continue
        for (const { value } of children) {
          it(`should support function tools with ${providerType} preset ${value}`, async () => {
            const url = await getRequestURL({
              model: value.replace(/^deployment-/, ''),
              baseURL: providerType === 'Azure OpenAI' ? 'my-azure-resource' : 'https://api.openai.com/v1',
              apiKey: 'test-key',
              providerType,
            })
            expect(url).to.include('/chat/completions')
          })
        }
      }

      it('should use Chat Completions for OpenAI-compatible hosts', async () => {
        const url = await getRequestURL({
          model: 'deepseek-ai/DeepSeek-V3',
          baseURL: 'https://api.siliconflow.cn/v1',
          apiKey: 'test-key-siliconflow',
          providerType: 'SiliconFlow',
        })
        expect(url).to.equal('https://api.siliconflow.cn/v1/chat/completions')
      })

      it('should use deployment-based Azure URLs for an endpoint baseURL', async () => {
        const url = await getRequestURL({
          model: 'gpt-6.1-terra',
          baseURL: 'https://my-azure-resource.openai.azure.com/?api-version=2025-01-01-preview',
          apiKey: 'test-key-azure',
          providerType: 'Azure OpenAI',
        })
        expect(url).to.equal(
          'https://my-azure-resource.openai.azure.com/openai/deployments/gpt-6.1-terra/chat/completions?api-version=2025-01-01-preview',
        )
      })

      it('should use deployment-based Azure URLs for a resource name', async () => {
        const url = await getRequestURL({
          model: 'gpt-6.1-terra',
          baseURL: 'my-azure-resource?api-version=2025-01-01-preview',
          apiKey: 'test-key-azure',
          providerType: 'Azure OpenAI',
        })
        expect(url).to.equal(
          'https://my-azure-resource.openai.azure.com/openai/deployments/gpt-6.1-terra/chat/completions?api-version=2025-01-01-preview',
        )
      })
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
