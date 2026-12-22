import { expect } from 'chai'
import { ipcRenderer } from 'electron'
import { MQTTXAgent } from '@/utils/ai/agent/MQTTXAgent'
import { ApprovalGate } from '@/utils/ai/agent/approval'
import type { AgentToolDeps } from '@/utils/ai/agent/tools/types'
import { AImodelsOptions } from '@/utils/ai/models'

describe('Agent provider routing for saved models on custom hosts', () => {
  const originalFetch = globalThis.fetch
  const originalInvoke = ipcRenderer.invoke
  const host = 'https://proxy.example.test/v1'

  afterEach(() => {
    globalThis.fetch = originalFetch
    ipcRenderer.invoke = originalInvoke
  })

  for (const [model, path] of [
    ['claude-opus-4-6', '/messages'],
    ['gemini-2.5-pro', '/models/gemini-2.5-pro:generateContent'],
    ['command-r-plus', '/chat'],
    ['Qwen/Qwen3.8-27B', '/openai/chat/completions'],
    ['minimax-m2', '/messages'],
    ['openai/gpt-5.2', '/language-model'],
    ['claude-custom', '/chat/completions'],
  ]) {
    it(`routes ${model} to ${path} without listing it as a preset`, async () => {
      expect(AImodelsOptions.some((provider) => provider.children.some((child) => child.value === model))).to.equal(
        false,
      )
      ipcRenderer.invoke = async () => 'test-key'
      const agent = new MQTTXAgent({
        openAIAPIHost: host,
        openAIAPIKey: 'stored-key',
        model,
        currentLang: 'en',
        deps: {} as AgentToolDeps,
        gate: new ApprovalGate(),
        allowedTools: new Set(),
        maxSteps: 1,
        reasoning: 'provider-default',
      })
      let requestURL = ''
      globalThis.fetch = async (input) => {
        requestURL = input.toString()
        return new Response('Bad Request', { status: 400 })
      }
      // The summary uses the same provider as normal replies, without loading MQTT or MCP tools.
      await agent.summarize([{ id: '1', role: 'user', content: 'test' }]).catch(() => undefined)
      expect(requestURL.split('?')[0]).to.equal(host + path)
    })
  }
})
