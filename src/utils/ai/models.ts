import type { AIModel, AImodelsOptionsModel, ReasoningEffort } from '@/types/agent'

import basePrompt from './prompts/base.txt'
import { renderSkillList } from './agent/skills'
import type { PerplexityProviderSettings } from '@ai-sdk/perplexity'
import type { LanguageModelV4 } from '@ai-sdk/provider'

export const LANGUAGE_MAP = {
  zh: '请使用中文回答（简体中文）',
  en: 'Please answer in English（English）',
  tr: 'Lütfen Türkçe cevap verin（Turkish）',
  ja: '日本語で回答してください（Japanese）',
  hu: 'Kérjük, magyarul válaszoljon（Hungarian）',
  ko: '한국어로 답변해 주세요（Korean）',
}

export const loadSystemPrompt = (lang: Language): string =>
  `${basePrompt}\n\n${renderSkillList()}\n\n${LANGUAGE_MAP[lang]}`

// Reasoning values a model honours, for `reasoningEfforts`. A model without the list takes every level,
// because its provider package maps each one itself.
/** Supports Off through xhigh (Max maps to xhigh) */
const NONE_TO_XHIGH_EFFORTS: ReasoningEffort[] = ['none', 'low', 'medium', 'high', 'xhigh']
/** Cannot turn reasoning off; supports Low through Max */
const LOW_TO_MAX_EFFORTS: ReasoningEffort[] = ['low', 'medium', 'high', 'max']
/** Cannot turn reasoning off; supports Low through xhigh (Max maps to xhigh) */
const LOW_TO_XHIGH_EFFORTS: ReasoningEffort[] = ['low', 'medium', 'high', 'xhigh']
/** Cannot turn reasoning off; supports Low through High */
const LOW_TO_HIGH_EFFORTS: ReasoningEffort[] = ['low', 'medium', 'high']
/** Cannot turn reasoning off and has no Medium level */
const LOW_HIGH_MAX_EFFORTS: ReasoningEffort[] = ['low', 'high', 'max']
/** DeepSeek V4 maps Medium to High */
const DEEPSEEK_EFFORTS: ReasoningEffort[] = ['none', 'low', 'high', 'max']
/** Models that can only turn thinking on or off */
const ON_OFF_EFFORTS: ReasoningEffort[] = ['none', 'high']

/** The OpenAI models; Azure OpenAI serves the same ones under a `deployment-` id (see below) */
const OPENAI_MODELS = [
  // The Agent sends function tools on every request, so presets must support them on Chat Completions.
  { value: 'gpt-6.1-terra', label: 'GPT-6.1 Terra', contextWindow: 1050000 },
  { value: 'gpt-6-luna', label: 'GPT-6 Luna', contextWindow: 1050000 },
  { value: 'gpt-5.6', label: 'GPT-5.6', contextWindow: 1050000 },
  { value: 'gpt-5.4', label: 'GPT-5.4', reasoningEfforts: NONE_TO_XHIGH_EFFORTS, contextWindow: 1050000 },
  { value: 'gpt-5.4-mini', label: 'GPT-5.4 mini', reasoningEfforts: NONE_TO_XHIGH_EFFORTS, contextWindow: 400000 },
  { value: 'gpt-5.2', label: 'GPT-5.2', reasoningEfforts: NONE_TO_XHIGH_EFFORTS, contextWindow: 400000 },
]
const LEGACY_OPENAI_MODEL_IDS = [
  'gpt-5.1',
  'gpt-5',
  'gpt-5-mini',
  'gpt-5-nano',
  'gpt-4o',
  'gpt-4o-mini',
  'gpt-4.1',
  'gpt-4.1-mini',
]

// Resolve SDK factories on first use so importing the model list does not evaluate every provider.
const lazy =
  (load: () => (...args: any[]) => any) =>
  (...args: any[]): any =>
    load()(...args)

const createOpenAI = lazy(() => require('@ai-sdk/openai').createOpenAI)

export const withPerplexityIntegrationHeader = (
  options: PerplexityProviderSettings = {},
): PerplexityProviderSettings => {
  const { baseURL } = options
  let isPerplexityHost = baseURL == null
  if (baseURL != null) {
    try {
      isPerplexityHost = new URL(baseURL).hostname.toLowerCase() === 'api.perplexity.ai'
    } catch {
      isPerplexityHost = false
    }
  }
  const existingHeaders = options.headers ?? {}
  const hasIntegrationHeader = Object.keys(existingHeaders).some((key) => key.toLowerCase() === 'x-pplx-integration')
  return isPerplexityHost && !hasIntegrationHeader
    ? {
        ...options,
        headers: {
          ...existingHeaders,
          'X-Pplx-Integration': 'mqttx',
        },
      }
    : options
}

/**
 * Configuration for available AI models across different providers.
 *
 * This array defines the supported AI models for MQTTX Agent, organized by provider.
 * Each provider entry includes:
 * - value: The provider name identifier
 * - children: Array of available models for that provider
 * - providerCreator: Function to create the appropriate provider instance
 *
 * The structure follows the AImodelsOptionsModel type defined in types/agent.ts
 */
export const AImodelsOptions: AImodelsOptionsModel = [
  {
    value: 'DeepSeek' as const,
    children: [
      {
        value: 'deepseek-flash',
        label: 'DeepSeek V4.1 Flash',
        reasoningEfforts: DEEPSEEK_EFFORTS,
        contextWindow: 1048576,
      },
      {
        value: 'deepseek-v4-pro',
        label: 'DeepSeek V4 Pro',
        vision: false,
        reasoningEfforts: DEEPSEEK_EFFORTS,
        contextWindow: 1048576,
      },
    ],
    providerCreator: lazy(() => require('@ai-sdk/deepseek').createDeepSeek),
  },
  {
    value: 'OpenAI' as const,
    legacyModelIds: LEGACY_OPENAI_MODEL_IDS,
    children: OPENAI_MODELS,
    providerCreator: createOpenAI,
  },
  {
    value: 'Anthropic',
    legacyModelIds: [
      'claude-opus-4-6',
      'claude-opus-4-5-20251101',
      'claude-sonnet-4-5-20250929',
      'claude-haiku-4-5-20251001',
    ],
    children: [
      {
        value: 'claude-opus-5-5',
        label: 'Claude Opus 5.5',
        reasoningEfforts: LOW_TO_MAX_EFFORTS,
        contextWindow: 1000000,
      },
      {
        value: 'claude-sonnet-5-5',
        label: 'Claude Sonnet 5.5',
        reasoningEfforts: LOW_TO_MAX_EFFORTS,
        contextWindow: 1000000,
      },
      { value: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', contextWindow: 1000000 },
      {
        value: 'claude-fable-5-2',
        label: 'Claude Fable 5.2',
        reasoningEfforts: LOW_TO_MAX_EFFORTS,
        contextWindow: 1000000,
      },
      { value: 'claude-opus-4-8', label: 'Claude Opus 4.8', contextWindow: 1000000 },
      { value: 'claude-opus-4-7', label: 'Claude Opus 4.7', contextWindow: 1000000 },
      { value: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', contextWindow: 1000000 },
    ],
    providerCreator: lazy(() => require('@ai-sdk/anthropic').createAnthropic),
  },
  {
    value: 'xAI' as const,
    children: [
      { value: 'grok-4.7', label: 'Grok 4.7', reasoningEfforts: LOW_TO_XHIGH_EFFORTS, contextWindow: 500000 },
      { value: 'grok-4.6', label: 'Grok 4.6', reasoningEfforts: LOW_TO_XHIGH_EFFORTS, contextWindow: 500000 },
      { value: 'grok-4.5', label: 'Grok 4.5', reasoningEfforts: LOW_TO_XHIGH_EFFORTS, contextWindow: 500000 },
      { value: 'grok-4.3', label: 'Grok 4.3', contextWindow: 1000000 },
      { value: 'grok-4.20-reasoning', label: 'Grok 4.20 Reasoning', reasoning: false, contextWindow: 1000000 },
      { value: 'grok-4.20-non-reasoning', label: 'Grok 4.20', reasoning: false, contextWindow: 1000000 },
    ],
    providerCreator: lazy(() => require('@ai-sdk/xai').createXai),
  },
  {
    value: 'Google' as const,
    legacyModelIds: ['gemini-3.5-flash', 'gemini-2.5-pro', 'gemini-2.5-flash'],
    children: [
      {
        value: 'gemini-helium',
        label: 'Gemini Helium',
        reasoningEfforts: LOW_TO_XHIGH_EFFORTS,
        contextWindow: 1048576,
      },
      {
        value: 'gemini-4-neon',
        label: 'Gemini 4 Neon',
        reasoningEfforts: LOW_TO_XHIGH_EFFORTS,
        contextWindow: 1048576,
      },
      {
        value: 'gemini-4-hydrogen',
        label: 'Gemini 4 Hydrogen',
        reasoningEfforts: LOW_TO_XHIGH_EFFORTS,
        contextWindow: 1048576,
      },
      {
        value: 'gemini-4-carbon',
        label: 'Gemini 4 Carbon',
        reasoningEfforts: LOW_TO_HIGH_EFFORTS,
        contextWindow: 1048576,
      },
      {
        value: 'gemini-3.8-flash',
        label: 'Gemini 3.8 Flash',
        reasoningEfforts: LOW_TO_HIGH_EFFORTS,
        contextWindow: 1048576,
      },
      {
        value: 'gemini-3.6-flash',
        label: 'Gemini 3.6 Flash',
        reasoningEfforts: LOW_TO_HIGH_EFFORTS,
        contextWindow: 1048576,
      },
      {
        value: 'gemini-3.5-flash-lite',
        label: 'Gemini 3.5 Flash-Lite',
        reasoningEfforts: LOW_TO_HIGH_EFFORTS,
        contextWindow: 1048576,
      },
      { value: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash-Lite', contextWindow: 1048576 },
    ],
    providerCreator: lazy(() => require('@ai-sdk/google').createGoogleGenerativeAI),
  },
  {
    value: 'Azure OpenAI' as const,
    // The same models as OpenAI; Azure addresses them by their deployment name
    legacyModelIds: LEGACY_OPENAI_MODEL_IDS.map((id) => `deployment-${id}`),
    children: OPENAI_MODELS.map((model) => ({ ...model, value: `deployment-${model.value}` })),
    providerCreator: lazy(() => require('@ai-sdk/azure').createAzure),
  },
  {
    value: 'SiliconFlow' as const,
    legacyModelIds: ['Qwen/Qwen2-VL-72B-Instruct', 'Qwen/Qwen2.5-72B-Instruct'],
    children: [
      {
        value: 'deepseek-ai/DeepSeek-V4-Flash-Vision-Exp',
        label: 'DeepSeek V4 Flash Vision',
        reasoningEfforts: LOW_TO_HIGH_EFFORTS,
        contextWindow: 1000000,
      },
      {
        value: 'deepseek-ai/DeepSeek-V4-Flash-0731',
        label: 'DeepSeek V4 Flash',
        vision: false,
        reasoningEfforts: LOW_TO_HIGH_EFFORTS,
        contextWindow: 1000000,
      },
      {
        value: 'Qwen/Qwen3.8-2.4T-A95B',
        label: 'Qwen3.8 2.4T A95B',
        vision: false,
        reasoningEfforts: LOW_TO_HIGH_EFFORTS,
        contextWindow: 1049000,
      },
      {
        value: 'deepseek-ai/DeepSeek-V3',
        label: 'DeepSeek V3',
        vision: false,
        reasoning: false,
        contextWindow: 164000,
      },
      {
        value: 'deepseek-ai/DeepSeek-R1',
        label: 'DeepSeek R1',
        vision: false,
        reasoning: false,
        contextWindow: 164000,
      },
    ],
    providerCreator: createOpenAI,
  },
  {
    value: 'Alibaba',
    legacyModelIds: ['qwen3-max', 'qwen-plus', 'qwen-flash', 'qwen3-coder-plus', 'qwen3-235b-a22b'],
    children: [
      { value: 'qwen4-max', label: 'Qwen4 Max', contextWindow: 1000000 },
      { value: 'qwen4-35b-a3b', label: 'Qwen4 35B-A3B', contextWindow: 1000000 },
      { value: 'qwen3.8-max', label: 'Qwen3.8 Max', contextWindow: 1000000 },
      { value: 'qwen3.8-flash', label: 'Qwen3.8 Flash', contextWindow: 1000000 },
      {
        value: 'qwen3.7-max',
        label: 'Qwen3.7 Max',
        vision: false,
        reasoningEfforts: NONE_TO_XHIGH_EFFORTS,
        contextWindow: 1000000,
      },
    ],
    providerCreator: lazy(() => require('@ai-sdk/alibaba').createAlibaba),
  },
  {
    value: 'Mistral',
    legacyModelIds: ['mistral-medium-latest', 'magistral-medium-latest', 'codestral-latest'],
    children: [
      {
        value: 'mistral-5-flash',
        label: 'Mistral 5 Flash',
        reasoningEfforts: LOW_HIGH_MAX_EFFORTS,
        contextWindow: 1048576,
      },
      {
        value: 'mistral-5-nano',
        label: 'Mistral 5 Nano',
        reasoningEfforts: LOW_HIGH_MAX_EFFORTS,
        contextWindow: 1048576,
      },
      { value: 'mistral-large-latest', label: 'Mistral Large', reasoning: false, contextWindow: 1048576 },
      {
        value: 'mistral-small-latest',
        label: 'Mistral Small',
        reasoningEfforts: ON_OFF_EFFORTS,
        contextWindow: 262144,
      },
      { value: 'ministral-14b-latest', label: 'Ministral 3 14B', reasoning: false, contextWindow: 262144 },
      { value: 'ministral-8b-latest', label: 'Ministral 3 8B', reasoning: false, contextWindow: 262144 },
    ],
    providerCreator: lazy(() => require('@ai-sdk/mistral').createMistral),
  },
  {
    value: 'Groq',
    children: [
      {
        value: 'openai/gpt-oss-120b',
        label: 'GPT-OSS 120B',
        vision: false,
        reasoningEfforts: LOW_TO_HIGH_EFFORTS,
        contextWindow: 131072,
      },
      {
        value: 'openai/gpt-oss-20b',
        label: 'GPT-OSS 20B',
        vision: false,
        reasoningEfforts: LOW_TO_HIGH_EFFORTS,
        contextWindow: 131072,
      },
      {
        value: 'qwen/qwen3.8-27b',
        label: 'Qwen3.8 27B',
        reasoningEfforts: LOW_TO_HIGH_EFFORTS,
        contextWindow: 131072,
      },
      {
        value: 'llama-3.3-70b-versatile',
        label: 'Llama 3.3 70B Versatile',
        vision: false,
        reasoning: false,
        contextWindow: 131072,
      },
      {
        value: 'llama-3.1-8b-instant',
        label: 'Llama 3.1 8B Instant',
        vision: false,
        reasoning: false,
        contextWindow: 131072,
      },
    ],
    providerCreator: lazy(() => require('@ai-sdk/groq').createGroq),
  },
  {
    value: 'Cohere',
    legacyModelIds: ['command-a-vision-07-2025', 'command-r-plus'],
    children: [
      { value: 'command-a-plus-05-2026', label: 'Command A Plus', contextWindow: 128000 },
      { value: 'north-mini-code-1.0', label: 'North Mini Code', vision: false, contextWindow: 256000 },
      { value: 'command-a-reasoning-08-2025', label: 'Command A Reasoning', vision: false, contextWindow: 256000 },
      { value: 'command-a-03-2025', label: 'Command A', vision: false, reasoning: false, contextWindow: 256000 },
      { value: 'command-r7b-12-2024', label: 'Command R7B', vision: false, reasoning: false, contextWindow: 128000 },
    ],
    providerCreator: lazy(() => require('@ai-sdk/cohere').createCohere),
  },
  {
    value: 'Together AI',
    legacyModelIds: ['MiniMaxAI/MiniMax-M3', 'Qwen/Qwen3.7-Max', 'meta-llama/Llama-3.3-70B-Instruct-Turbo'],
    children: [
      {
        value: 'deepseek-ai/DeepSeek-V4.1-Flash',
        label: 'DeepSeek V4.1 Flash',
        reasoningEfforts: LOW_HIGH_MAX_EFFORTS,
        contextWindow: 1048576,
      },
      {
        value: 'moonshotai/Kimi-K3',
        label: 'Kimi K3',
        reasoningEfforts: LOW_HIGH_MAX_EFFORTS,
        contextWindow: 1048576,
      },
      {
        value: 'zai-org/GLM-5.3',
        label: 'GLM-5.3',
        vision: false,
        reasoningEfforts: LOW_HIGH_MAX_EFFORTS,
        contextWindow: 1048575,
      },
      {
        value: 'MiniMaxAI/MiniMax-M3.1-Flash',
        label: 'MiniMax M3.1 Flash',
        reasoningEfforts: LOW_TO_HIGH_EFFORTS,
        contextWindow: 1048576,
      },
      {
        value: 'stepfun-ai/Step-5',
        label: 'Step 5',
        reasoningEfforts: LOW_TO_HIGH_EFFORTS,
        contextWindow: 1048576,
      },
      {
        value: 'meta-models/Muse-Spark-Open-816B-A42B',
        label: 'Muse Spark Open',
        reasoningEfforts: LOW_TO_HIGH_EFFORTS,
        contextWindow: 1048576,
      },
    ],
    providerCreator: lazy(() => require('@ai-sdk/togetherai').createTogetherAI),
  },
  {
    value: 'Fireworks',
    legacyModelIds: [
      'accounts/fireworks/models/deepseek-v4p1-flash',
      'accounts/fireworks/models/qwen3p8-max',
      'accounts/fireworks/models/minimax-m3',
    ],
    children: [
      {
        value: 'accounts/fireworks/models/deepseek-v4p1-flash-1214',
        label: 'DeepSeek V4.1 Flash 1214',
        reasoningEfforts: LOW_HIGH_MAX_EFFORTS,
        contextWindow: 1048576,
      },
      {
        value: 'accounts/fireworks/models/minimax-m4',
        label: 'MiniMax M4',
        reasoningEfforts: LOW_TO_HIGH_EFFORTS,
        contextWindow: 1048576,
      },
      {
        value: 'accounts/fireworks/models/qwen4-max',
        label: 'Qwen4 Max',
        reasoningEfforts: ON_OFF_EFFORTS,
        contextWindow: 262144,
      },
      {
        value: 'accounts/fireworks/models/kimi-k3',
        label: 'Kimi K3',
        reasoningEfforts: LOW_TO_MAX_EFFORTS,
        contextWindow: 1048576,
      },
      {
        value: 'accounts/fireworks/models/glm-5p3',
        label: 'GLM-5.3',
        vision: false,
        reasoningEfforts: LOW_HIGH_MAX_EFFORTS,
        contextWindow: 1048573,
      },
      {
        value: 'accounts/fireworks/models/glm-5p3-flash',
        label: 'GLM-5.3 Flash',
        reasoningEfforts: LOW_HIGH_MAX_EFFORTS,
        contextWindow: 1048573,
      },
    ],
    providerCreator: lazy(() => require('@ai-sdk/fireworks').createFireworks),
  },
  {
    value: 'DeepInfra',
    legacyModelIds: ['deepseek-ai/DeepSeek-V4.1-Flash-1017', 'XiaomiMiMo/MiMo-V2.6-Pro', 'Qwen/Qwen3.8-27B'],
    children: [
      {
        value: 'deepseek-ai/DeepSeek-V4.1-Flash-1214',
        label: 'DeepSeek V4.1 Flash 1214',
        reasoningEfforts: DEEPSEEK_EFFORTS,
        contextWindow: 1048576,
      },
      {
        value: 'deepseek-ai/DeepSeek-V4-Pro-0813',
        label: 'DeepSeek V4 Pro',
        vision: false,
        reasoningEfforts: ['none', 'high', 'max'],
        contextWindow: 1048576,
      },
      {
        value: 'Qwen/Qwen4-Max',
        label: 'Qwen4 Max',
        reasoningEfforts: LOW_TO_HIGH_EFFORTS,
        contextWindow: 1000000,
      },
      {
        value: 'moonshotai/Kimi-K3.1-Pro',
        label: 'Kimi K3.1 Pro',
        reasoningEfforts: LOW_HIGH_MAX_EFFORTS,
        contextWindow: 1048576,
      },
      {
        value: 'zai-org/GLM-5.3-Flash',
        label: 'GLM-5.3 Flash',
        reasoningEfforts: LOW_HIGH_MAX_EFFORTS,
        contextWindow: 1048576,
      },
      {
        value: 'meta-models/Muse-Glimmer-1.5-30B',
        label: 'Muse Glimmer 1.5',
        reasoningEfforts: LOW_TO_HIGH_EFFORTS,
        contextWindow: 1048576,
      },
      {
        value: 'google/gemma-4-31B-it',
        label: 'Gemma 4 31B',
        reasoningEfforts: ON_OFF_EFFORTS,
        contextWindow: 262144,
      },
    ],
    providerCreator: lazy(() => require('@ai-sdk/deepinfra').createDeepInfra),
  },
  {
    value: 'Cerebras',
    children: [
      {
        value: 'inkling-2-small',
        label: 'Inkling 2 Small',
        reasoningEfforts: LOW_TO_HIGH_EFFORTS,
        contextWindow: 262144,
      },
      { value: 'qwen-3.8-27b', label: 'Qwen 3.8 27B', reasoningEfforts: LOW_TO_HIGH_EFFORTS, contextWindow: 131072 },
      { value: 'gemma-4-31b', label: 'Gemma 4 31B', reasoningEfforts: LOW_TO_HIGH_EFFORTS, contextWindow: 131072 },
      {
        value: 'gpt-oss-120b',
        label: 'GPT-OSS 120B',
        vision: false,
        reasoningEfforts: LOW_TO_HIGH_EFFORTS,
        contextWindow: 131072,
      },
    ],
    providerCreator: lazy(() => require('@ai-sdk/cerebras').createCerebras),
  },
  {
    value: 'Moonshot AI',
    legacyModelIds: ['kimi-k2.6', 'kimi-k2.7-code', 'moonshot-v1-128k', 'moonshot-v1-8k-vision-preview'],
    children: [
      {
        value: 'kimi-k3.1-pro',
        label: 'Kimi K3.1 Pro',
        reasoningEfforts: LOW_HIGH_MAX_EFFORTS,
        contextWindow: 1048576,
      },
      {
        value: 'kimi-k3.1-pro-highspeed',
        label: 'Kimi K3.1 Pro Highspeed',
        reasoningEfforts: LOW_HIGH_MAX_EFFORTS,
        contextWindow: 1048576,
      },
      {
        value: 'kimi-k3',
        label: 'Kimi K3',
        reasoningEfforts: LOW_HIGH_MAX_EFFORTS,
        contextWindow: 1048576,
      },
    ],
    providerCreator: lazy(() => require('@ai-sdk/moonshotai').createMoonshotAI),
  },
  {
    value: 'MiniMax',
    legacyModelIds: ['minimax-m2.7', 'minimax-m2.5', 'minimax-m2.1', 'minimax-m2'],
    children: [
      {
        value: 'minimax-m3.1-flash',
        label: 'MiniMax M3.1 Flash',
        reasoningEfforts: LOW_TO_MAX_EFFORTS,
        contextWindow: 1000000,
      },
      { value: 'minimax-m3', label: 'MiniMax M3', vision: false, contextWindow: 1000000 },
    ],
    providerCreator: lazy(() => require('@ai-sdk/minimax').createMiniMax),
  },
  {
    value: 'Z.AI',
    legacyModelIds: ['glm-4.7', 'glm-4.6'],
    children: [
      { value: 'glm-5.4', label: 'GLM-5.4', contextWindow: 1000000 },
      { value: 'glm-5.3-flash', label: 'GLM-5.3 Flash', contextWindow: 1000000 },
      { value: 'glm-5.3', label: 'GLM-5.3', vision: false, contextWindow: 1000000 },
      { value: 'glm-5.2', label: 'GLM-5.2', vision: false, contextWindow: 1000000 },
      { value: 'glm-5', label: 'GLM-5', vision: false, reasoningEfforts: ON_OFF_EFFORTS, contextWindow: 202752 },
      { value: 'glm-4.6v', label: 'GLM-4.6V', reasoningEfforts: ON_OFF_EFFORTS, contextWindow: 131072 },
    ],
    providerCreator: lazy(() => require('@ai-sdk/zai').createZai),
  },
  {
    value: 'Perplexity',
    children: [
      {
        value: 'perplexity/sonar',
        label: 'Perplexity Sonar',
        vision: false,
        reasoningEfforts: LOW_TO_XHIGH_EFFORTS,
        contextWindow: 128000,
      },
      { value: 'fast', label: 'Perplexity Agent (fast)', vision: false, reasoningEfforts: LOW_TO_XHIGH_EFFORTS },
      { value: 'low', label: 'Perplexity Agent (low)', vision: false, reasoningEfforts: LOW_TO_XHIGH_EFFORTS },
      { value: 'medium', label: 'Perplexity Agent (medium)', vision: false, reasoningEfforts: LOW_TO_XHIGH_EFFORTS },
      { value: 'high', label: 'Perplexity Agent (high)', vision: false, reasoningEfforts: LOW_TO_XHIGH_EFFORTS },
      { value: 'xhigh', label: 'Perplexity Agent (xhigh)', vision: false, reasoningEfforts: LOW_TO_XHIGH_EFFORTS },
    ],
    providerCreator: lazy(() => {
      const createPerplexity = require('@ai-sdk/perplexity').createPerplexity
      return (options: PerplexityProviderSettings = {}) => createPerplexity(withPerplexityIntegrationHeader(options))
    }),
  },
  {
    value: 'Vercel AI Gateway',
    legacyModelIds: [
      'openai/gpt-5.2',
      'anthropic/claude-sonnet-4.5',
      'google/gemini-3.5-flash',
      'spacexai/grok-4.3',
      'deepseek/deepseek-v4.1-flash',
      'meta/llama-4-maverick',
    ],
    children: [
      { value: 'deepseek/deepseek-v4.1-flash-1214', label: 'DeepSeek V4.1 Flash', contextWindow: 1048576 },
      { value: 'openai/gpt-6.3-astra', label: 'GPT-6.3 Astra', contextWindow: 1050000 },
      { value: 'anthropic/claude-sonnet-5.5', label: 'Claude Sonnet 5.5', contextWindow: 1000000 },
      { value: 'google/gemini-helium', label: 'Gemini Helium', contextWindow: 1048576 },
      { value: 'spacexai/grok-4.7', label: 'Grok 4.7', contextWindow: 500000 },
      { value: 'meta/muse-glimmer-1.5', label: 'Muse Glimmer 1.5', contextWindow: 1048576 },
    ],
    providerCreator: lazy(() => require('@ai-sdk/gateway').createGateway),
  },
]

/** The provider and model entries for a current preset. */
export const findModelEntry = (
  model: string,
): { provider: AImodelsOptionsModel[number]; option: AImodelsOptionsModel[number]['children'][number] } | undefined => {
  for (const provider of AImodelsOptions) {
    const option = provider.children.find((child) => child.value === model)
    if (option) return { provider, option }
  }
  return undefined
}

/** Custom proxies have no recognizable host, so keep routing saved ids by their original provider. */
export const findModelProvider = (model: string): AImodelsOptionsModel[number] | undefined =>
  findModelEntry(model)?.provider ?? AImodelsOptions.find((provider) => provider.legacyModelIds?.includes(model))

/**
 * Returns the display name of a model, falling back to the raw id for custom models.
 */
export const getModelLabel = (model: string): string => findModelEntry(model)?.option.label ?? model

/**
 * Whether a model accepts images. Only models explicitly marked `vision: false` are rejected;
 * models the user typed themselves are assumed to support images.
 */
export const supportsImages = (model: string): boolean => findModelEntry(model)?.option.vision !== false

/**
 * Whether a reasoning strength can be asked of a model. Only models explicitly marked
 * `reasoning: false` are rejected; models the user typed themselves are assumed to support it.
 * The level itself is sent through the AI SDK's unified `reasoning` call option.
 */
export const supportsReasoning = (model: string): boolean => findModelEntry(model)?.option.reasoning !== false

/**
 * The reasoning values a model honours (`reasoningEfforts`); undefined when it takes every level or is
 * not one of the listed models.
 */
export const getReasoningEfforts = (model: string): readonly ReasoningEffort[] | undefined =>
  findModelEntry(model)?.option.reasoningEfforts

/**
 * Default API host options for different AI providers.
 *
 * This array contains the base URLs for various AI service providers:
 * - DeepSeek API endpoint
 * - OpenAI API endpoint
 * - Anthropic API endpoint
 * - xAI API endpoint
 * - Google API endpoint
 * - SiliconFlow API endpoint
 * - Azure OpenAI (constructed dynamically from resource name)
 *
 * These URLs are used when configuring the API client for each provider.
 */
export const AIAPIHostOptions = [
  { value: 'https://api.deepseek.com/v1' },
  { value: 'https://api.openai.com/v1' },
  { value: 'https://api.anthropic.com/v1' },
  { value: 'https://api.x.ai/v1' },
  { value: 'https://generativelanguage.googleapis.com/v1beta' },
  { value: 'https://api.siliconflow.cn/v1' },
  { value: 'https://${resourceName}.openai.azure.com' },
  { value: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1' },
  { value: 'https://api.mistral.ai/v1' },
  { value: 'https://api.groq.com/openai/v1' },
  { value: 'https://api.cohere.com/v2' },
  { value: 'https://api.together.xyz/v1' },
  { value: 'https://api.fireworks.ai/inference/v1' },
  { value: 'https://api.deepinfra.com/v1' },
  { value: 'https://api.cerebras.ai/v1' },
  { value: 'https://api.moonshot.ai/v1' },
  { value: 'https://api.minimax.io/anthropic/v1' },
  { value: 'https://api.z.ai/api/paas/v4' },
  { value: 'https://api.perplexity.ai' },
  { value: 'https://ai-gateway.vercel.sh/v4/ai' },
]

/**
 * Extracts and prepares the specific options needed for the createAzure provider.
 *
 * @param baseURL - The original baseURL string which might contain API version or be a resource name.
 * @returns An object containing the processed `apiVersion` and either `baseURL` or `resourceName`.
 */
const getAzureProviderOptions = (baseURL: string): Record<string, any> => {
  // Keep the `/openai/deployments/{deployment}` URLs MQTTX has always used; since v5
  // the SDK defaults to the `/openai/v1` API instead.
  const options: Record<string, any> = { useDeploymentBasedUrls: true }

  const apiVersionMatch = baseURL.match(/api-version=([^&]+)/)
  options.apiVersion = apiVersionMatch ? apiVersionMatch[1] : '2025-01-01-preview'

  const normalizedBaseURL = baseURL.split('?')[0].trim()

  if (normalizedBaseURL && normalizedBaseURL.toLowerCase().startsWith('http')) {
    // The SDK appends `/deployments/{deployment}` itself.
    options.baseURL = `${normalizedBaseURL.replace(/(\/openai\/deployments)?\/*$/, '')}/openai`
  } else if (normalizedBaseURL) {
    options.resourceName = normalizedBaseURL
  }

  return options
}

/**
 * Gets the appropriate LanguageModelV4 instance for the specified provider.
 *
 * This function creates and configures the appropriate AI model provider based on the specified
 * provider type. It handles special configuration for Azure OpenAI, and falls back to OpenAI
 * if the requested provider is not properly configured.
 *
 * @param opts - Configuration options for the model provider
 * @param opts.model - The AI model identifier to use (model name or deployment name for Azure)
 * @param opts.baseURL - The base URL for the API endpoint
 * @param opts.apiKey - The API key for authentication
 * @param opts.providerType - The AI provider type (OpenAI, Azure OpenAI, Anthropic, etc.)
 * @returns A configured LanguageModelV4 compatible provider instance
 */
export const getModelProvider = (opts: {
  model: AIModel
  baseURL: string
  apiKey: string
  providerType: (typeof AImodelsOptions)[number]['value']
}): LanguageModelV4 => {
  const { model, baseURL, apiKey, providerType } = opts

  const providerConfig = AImodelsOptions.find((p) => p.value === providerType)

  if (!providerConfig || !providerConfig.providerCreator) {
    console.warn(
      `Unsupported or misconfigured provider type: ${providerType}. Falling back to default OpenAI with host ${baseURL} and model ${model}.`,
    )
    const fallbackProvider = createOpenAI({ apiKey })
    return fallbackProvider.chat(model)
  }

  let creatorOptions: Record<string, any> = {
    apiKey,
  }

  if (providerType === 'Azure OpenAI') {
    const azureOptions = getAzureProviderOptions(baseURL)
    creatorOptions = { ...creatorOptions, ...azureOptions }
  } else if (baseURL) {
    creatorOptions.baseURL = baseURL.trim()
  }

  const providerCreator = providerConfig.providerCreator
  const provider = providerCreator(creatorOptions)

  // Since AI SDK v5 the OpenAI and Azure call signatures target the Responses API.
  // MQTTX talks to Chat Completions-compatible endpoints, so use `chat` when the
  // provider exposes it.
  return 'chat' in provider ? provider.chat(model) : provider(model)
}
