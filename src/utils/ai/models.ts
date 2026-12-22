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
const MINIMAL_TO_HIGH_EFFORTS: ReasoningEffort[] = ['minimal', 'low', 'medium', 'high']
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
  // Chat Completions forces reasoning off for these five models when the Agent sends function tools.
  { value: 'gpt-6.1-terra', label: 'GPT-6.1 Terra', reasoning: false, contextWindow: 1050000 },
  { value: 'gpt-6-luna', label: 'GPT-6 Luna', reasoning: false, contextWindow: 1050000 },
  { value: 'gpt-5.6', label: 'GPT-5.6', reasoning: false, contextWindow: 1050000 },
  { value: 'gpt-5.4', label: 'GPT-5.4', reasoning: false, contextWindow: 1050000 },
  { value: 'gpt-5.4-mini', label: 'GPT-5.4 mini', reasoning: false, contextWindow: 400000 },
  { value: 'gpt-5.2', label: 'GPT-5.2', reasoningEfforts: NONE_TO_XHIGH_EFFORTS, contextWindow: 400000 },
]
const LEGACY_OPENAI_MODELS = [
  { value: 'gpt-5.1', label: 'GPT-5.1', reasoningEfforts: ['none', 'low', 'medium', 'high'], contextWindow: 400000 },
  { value: 'gpt-5', label: 'GPT-5', reasoningEfforts: MINIMAL_TO_HIGH_EFFORTS, contextWindow: 400000 },
  { value: 'gpt-5-mini', label: 'GPT-5 mini', reasoningEfforts: MINIMAL_TO_HIGH_EFFORTS, contextWindow: 400000 },
  { value: 'gpt-5-nano', label: 'GPT-5 nano', reasoningEfforts: MINIMAL_TO_HIGH_EFFORTS, contextWindow: 400000 },
  { value: 'gpt-4o', label: 'GPT-4o', reasoning: false, contextWindow: 128000 },
  { value: 'gpt-4o-mini', label: 'GPT-4o mini', reasoning: false, contextWindow: 128000 },
  { value: 'gpt-4.1', label: 'GPT-4.1', reasoning: false, contextWindow: 1047576 },
  { value: 'gpt-4.1-mini', label: 'GPT-4.1 mini', reasoning: false, contextWindow: 1047576 },
] as const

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
 * - children: Models available in the picker
 * - legacyModels: Presets from earlier releases that users may still have saved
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
    legacyModels: LEGACY_OPENAI_MODELS,
    children: OPENAI_MODELS,
    providerCreator: createOpenAI,
  },
  {
    value: 'Anthropic',
    legacyModels: [
      { value: 'claude-opus-4-6', label: 'Claude Opus 4.6', contextWindow: 1000000 },
      { value: 'claude-opus-4-5-20251101', label: 'Claude Opus 4.5', contextWindow: 200000 },
      { value: 'claude-sonnet-4-5-20250929', label: 'Claude Sonnet 4.5', contextWindow: 200000 },
      { value: 'claude-haiku-4-5-20251001', label: 'Claude Haiku 4.5', contextWindow: 200000 },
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
    legacyModels: [
      {
        value: 'gemini-3.5-flash',
        label: 'Gemini 3.5 Flash',
        reasoningEfforts: MINIMAL_TO_HIGH_EFFORTS,
        contextWindow: 1048576,
      },
      {
        value: 'gemini-2.5-pro',
        label: 'Gemini 2.5 Pro',
        reasoningEfforts: LOW_TO_MAX_EFFORTS,
        contextWindow: 1048576,
      },
      { value: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', contextWindow: 1048576 },
    ],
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
    legacyModels: LEGACY_OPENAI_MODELS.map((model) => ({ ...model, value: `deployment-${model.value}` })),
    children: OPENAI_MODELS.map((model) => ({ ...model, value: `deployment-${model.value}` })),
    providerCreator: lazy(() => require('@ai-sdk/azure').createAzure),
  },
  {
    value: 'SiliconFlow' as const,
    legacyModels: [
      { value: 'Qwen/Qwen2-VL-72B-Instruct', label: 'Qwen2 VL 72B Instruct', reasoning: false },
      {
        value: 'Qwen/Qwen2.5-72B-Instruct',
        label: 'Qwen2.5 72B Instruct',
        vision: false,
        reasoning: false,
        contextWindow: 33000,
      },
    ],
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
    legacyModels: [
      { value: 'qwen3-max', label: 'Qwen3 Max', vision: false, contextWindow: 262144 },
      { value: 'qwen-plus', label: 'Qwen Plus', vision: false, contextWindow: 1000000 },
      { value: 'qwen-flash', label: 'Qwen Flash', vision: false, contextWindow: 1000000 },
      { value: 'qwen3-coder-plus', label: 'Qwen3 Coder Plus', vision: false, contextWindow: 1048576 },
      { value: 'qwen3-235b-a22b', label: 'Qwen3 235B A22B', vision: false, contextWindow: 131072 },
    ],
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
    legacyModels: [
      {
        value: 'mistral-medium-latest',
        label: 'Mistral Medium',
        vision: false,
        reasoningEfforts: ON_OFF_EFFORTS,
        contextWindow: 262144,
      },
      {
        value: 'magistral-medium-latest',
        label: 'Magistral Medium',
        vision: false,
        reasoningEfforts: ON_OFF_EFFORTS,
        contextWindow: 262144,
      },
      { value: 'codestral-latest', label: 'Codestral', vision: false, reasoning: false, contextWindow: 256000 },
    ],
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
    legacyModels: [
      { value: 'command-a-vision-07-2025', label: 'Command A Vision', reasoning: false, contextWindow: 128000 },
      { value: 'command-r-plus', label: 'Command R+', vision: false, reasoning: false },
    ],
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
    legacyModels: [
      { value: 'MiniMaxAI/MiniMax-M3', label: 'MiniMax M3', reasoning: false, contextWindow: 524288 },
      { value: 'Qwen/Qwen3.7-Max', label: 'Qwen3.7 Max', vision: false, reasoning: false, contextWindow: 1000000 },
      {
        value: 'meta-llama/Llama-3.3-70B-Instruct-Turbo',
        label: 'Llama 3.3 70B Instruct Turbo',
        vision: false,
        reasoning: false,
        contextWindow: 131072,
      },
    ],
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
    legacyModels: [
      {
        value: 'accounts/fireworks/models/deepseek-v4p1-flash',
        label: 'DeepSeek V4.1 Flash',
        reasoningEfforts: LOW_HIGH_MAX_EFFORTS,
        contextWindow: 1000000,
      },
      {
        value: 'accounts/fireworks/models/qwen3p8-max',
        label: 'Qwen3.8 Max',
        reasoningEfforts: ON_OFF_EFFORTS,
        contextWindow: 262144,
      },
      {
        value: 'accounts/fireworks/models/minimax-m3',
        label: 'MiniMax M3',
        vision: false,
        reasoningEfforts: LOW_TO_HIGH_EFFORTS,
        contextWindow: 512000,
      },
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
    legacyModels: [
      {
        value: 'deepseek-ai/DeepSeek-V4.1-Flash-1017',
        label: 'DeepSeek V4.1 Flash 1017',
        reasoningEfforts: DEEPSEEK_EFFORTS,
        contextWindow: 1048576,
      },
      {
        value: 'XiaomiMiMo/MiMo-V2.6-Pro',
        label: 'MiMo V2.6 Pro',
        reasoningEfforts: ON_OFF_EFFORTS,
        contextWindow: 1048576,
      },
      {
        value: 'Qwen/Qwen3.8-27B',
        label: 'Qwen3.8 27B',
        reasoningEfforts: ['none', 'low', 'medium', 'xhigh'],
        contextWindow: 262144,
      },
    ],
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
    legacyModels: [
      {
        value: 'kimi-k2.6',
        label: 'Kimi K2.6',
        vision: false,
        reasoningEfforts: ON_OFF_EFFORTS,
        contextWindow: 262144,
      },
      { value: 'kimi-k2.7-code', label: 'Kimi K2.7 Code', vision: false, reasoning: false, contextWindow: 262144 },
      { value: 'moonshot-v1-128k', label: 'Moonshot v1 128K', vision: false, reasoning: false },
      { value: 'moonshot-v1-8k-vision-preview', label: 'Moonshot v1 8K Vision', reasoning: false },
    ],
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
    legacyModels: [
      { value: 'minimax-m2.7', label: 'MiniMax M2.7', vision: false, contextWindow: 204800 },
      { value: 'minimax-m2.5', label: 'MiniMax M2.5', vision: false, contextWindow: 204800 },
      { value: 'minimax-m2.1', label: 'MiniMax M2.1', vision: false, contextWindow: 204800 },
      { value: 'minimax-m2', label: 'MiniMax M2', vision: false, contextWindow: 204800 },
    ],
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
    legacyModels: [
      { value: 'glm-4.7', label: 'GLM-4.7', vision: false, reasoningEfforts: ON_OFF_EFFORTS, contextWindow: 204800 },
      { value: 'glm-4.6', label: 'GLM-4.6', vision: false, reasoningEfforts: ON_OFF_EFFORTS, contextWindow: 204800 },
    ],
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
    legacyModels: [
      { value: 'openai/gpt-5.2', label: 'GPT-5.2', contextWindow: 400000 },
      { value: 'anthropic/claude-sonnet-4.5', label: 'Claude Sonnet 4.5', contextWindow: 200000 },
      { value: 'google/gemini-3.5-flash', label: 'Gemini 3.5 Flash', contextWindow: 1000000 },
      { value: 'spacexai/grok-4.3', label: 'Grok 4.3', contextWindow: 1000000 },
      { value: 'deepseek/deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash', contextWindow: 1048576 },
      { value: 'meta/llama-4-maverick', label: 'Llama 4 Maverick', reasoning: false, contextWindow: 128000 },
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

/** Saved presets keep their provider and capabilities even after leaving the picker. */
export const findModelEntry = (
  model: string,
): { provider: AImodelsOptionsModel[number]; option: AImodelsOptionsModel[number]['children'][number] } | undefined => {
  const matches = (option: { value: string }) => option.value === model
  for (const provider of AImodelsOptions) {
    const option = provider.children.find(matches) ?? provider.legacyModels?.find(matches)
    if (option) return { provider, option }
  }
  return undefined
}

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
