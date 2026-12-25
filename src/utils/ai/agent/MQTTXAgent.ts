import { ToolLoopAgent, generateText, stepCountIs, ToolSet } from 'ai'
import { ipcRenderer } from 'electron'
import { getAgentMessageId } from '@/utils/idGenerator'
import {
  getModelProvider,
  AImodelsOptions,
  AIAPIHostOptions,
  loadSystemPrompt,
  supportsReasoning,
  getReasoningEfforts,
  findModelEntry,
} from '@/utils/ai/models'
import { buildReasoningCallOptions } from '@/utils/ai/reasoning'
import type { AgentReasoning } from '@/utils/ai/reasoning'
import { COMPACT_THRESHOLD, estimateTokens, getContextWindow, trimToolResults } from '@/utils/ai/agent/contextBudget'
import compactPrompt from '@/utils/ai/prompts/compact.txt'
import followUpPrompt from '@/utils/ai/prompts/followUp.txt'
import { cleanFollowUp, followUpTranscript } from '@/utils/ai/agent/followUps'
import { loadMCPTools } from '@/utils/ai/mcp/MCPUtils'
import {
  applyStreamPart,
  appendStepLimit,
  getPartsText,
  setToolState,
  stopParts,
  approveToolPart,
  toHistoryMessages,
  toModelMessages,
} from '@/utils/ai/agent/messageParts'
import { AgentContextUsage, AgentMessage, AIModel } from '@/types/agent'
import { ApprovalDecision, ApprovalGate, PermissionMode, WaitingState, withApproval } from '@/utils/ai/agent/approval'
import { AgentToolDeps } from '@/utils/ai/agent/tools/types'
import { AGENT_ALWAYS_ASK_TOOLS, AGENT_WRITE_TOOLS, createMQTTTools, visibleTools } from '@/utils/ai/agent/tools'
import { buildAppContext, renderAppContext } from '@/utils/ai/agent/tools/appContext'

const normalizeHost = (url?: string): string => (url ? url.toLowerCase().replace(/\/+$/, '') : '')

/** Known non-Azure hosts, matched by a fragment of the option value, normalized once */
const PROVIDER_HOSTS: Array<[string, (typeof AImodelsOptions)[number]['value']]> = (
  [
    ['google', 'Google'],
    ['anthropic', 'Anthropic'],
    ['deepseek', 'DeepSeek'],
    ['x.ai', 'xAI'],
    ['siliconflow', 'SiliconFlow'],
    ['dashscope', 'Alibaba'],
    ['mistral.ai', 'Mistral'],
    ['groq.com', 'Groq'],
    ['cohere.com', 'Cohere'],
    ['together.xyz', 'Together AI'],
    ['fireworks.ai', 'Fireworks'],
    ['deepinfra.com', 'DeepInfra'],
    ['cerebras.ai', 'Cerebras'],
    ['moonshot.ai', 'Moonshot AI'],
    ['minimax.io', 'MiniMax'],
    ['z.ai', 'Z.AI'],
    ['perplexity.ai', 'Perplexity'],
    ['ai-gateway.vercel.sh', 'Vercel AI Gateway'],
  ] as const
).map(([fragment, provider]) => [
  normalizeHost(AIAPIHostOptions.find((option) => option.value.includes(fragment))?.value),
  provider,
])

/**
 * MQTTXAgent - Handles interactions with LLMs
 *
 * This class runs the MQTTX Agent: it calls the model, executes the tools the model asks for,
 * feeds the results back and streams every step of the reply.
 */
export class MQTTXAgent {
  private openAIAPIHost: string
  private openAIAPIKey: string
  public readonly model: App['model']
  private currentLang: Language
  private deps: AgentToolDeps
  // The SDK can start execution before its tool-call event reaches the stream reader.
  private earlyRequests = new Map<string, WaitingState>()
  private gate: ApprovalGate
  private allowedTools: Set<string>
  private maxSteps: number
  private reasoning: AgentReasoning
  private abortController: AbortController | null = null

  // Callback handlers
  public onStreamStart: (() => void) | null = null
  public onUpdate: ((responseMessage: AgentMessage) => void) | null = null
  /** Token usage of the last finished step, for the context meter and breakdown popover */
  public onUsage: ((usage: AgentContextUsage) => void) | null = null
  public onError: ((error: unknown, partialMessage: AgentMessage) => void) | null = null
  public onComplete: ((responseMessage: AgentMessage) => void) | null = null
  public onAbort: ((responseMessage: AgentMessage) => void) | null = null

  /**
   * Constructor for MQTTXAgent
   *
   * @param options Configuration options for the agent
   */
  constructor(options: {
    openAIAPIHost: string
    openAIAPIKey: string
    model: App['model']
    currentLang: Language
    deps: AgentToolDeps
    gate: ApprovalGate
    allowedTools: Set<string>
    maxSteps: number
    reasoning: AgentReasoning
    onStreamStart?: () => void
    onUpdate?: (responseMessage: AgentMessage) => void
    onUsage?: (usage: AgentContextUsage) => void
    onError?: (error: unknown, partialMessage: AgentMessage) => void
    onComplete?: (responseMessage: AgentMessage) => void
    onAbort?: (responseMessage: AgentMessage) => void
  }) {
    this.openAIAPIHost = options.openAIAPIHost
    this.openAIAPIKey = options.openAIAPIKey
    this.model = options.model
    this.currentLang = options.currentLang
    this.deps = options.deps
    this.gate = options.gate
    this.allowedTools = options.allowedTools
    this.maxSteps = options.maxSteps
    this.reasoning = options.reasoning
    this.onStreamStart = options.onStreamStart || null
    this.onUpdate = options.onUpdate || null
    this.onUsage = options.onUsage || null
    this.onError = options.onError || null
    this.onComplete = options.onComplete || null
    this.onAbort = options.onAbort || null
  }

  /**
   * Abort the current stream if one is in progress
   */
  public abort(): void {
    if (this.abortController) {
      this.abortController.abort()
      this.abortController = null
    }
  }

  /**
   * Writes the summary a compaction stores, with the same model and provider as the replies and no tools
   *
   * @param messages The older turns to summarize
   * @param previousSummary The summary of an earlier compaction, folded into the new one
   */
  public async summarize(messages: AgentMessage[], previousSummary?: string): Promise<string> {
    const { text } = await generateText({
      model: (await this.createModel()).model,
      system: previousSummary
        ? `${compactPrompt}\n\n[Summary of the conversation so far, fold it into the new summary]\n${previousSummary}`
        : compactPrompt,
      messages: toModelMessages(messages),
      // Older conversations may still hold a system message
      allowSystemInMessages: true,
    })
    return text.trim()
  }

  /**
   * Writes the message the user would most likely send next, with the same model and without thinking.
   * `abort()` cancels it like a reply.
   *
   * @param messages The conversation, ending with the latest reply
   */
  public async suggestFollowUp(messages: AgentMessage[]): Promise<string> {
    const controller = new AbortController()
    this.abortController = controller
    const { model, reasoningOptions } = await this.createModel('none')
    const { text } = await generateText({
      model,
      system: followUpPrompt,
      prompt: followUpTranscript(messages),
      abortSignal: controller.signal,
      // Not worth a second try
      maxRetries: 0,
      ...reasoningOptions,
    })
    return cleanFollowUp(text)
  }

  /**
   * The provider client of the current settings, for the replies and the one-off calls
   *
   * @param reasoning The strength `reasoningOptions` asks for
   */
  private async createModel(reasoning = this.reasoning) {
    // An Azure deployment id carries a `deployment-` prefix that the provider does not take
    const isAzure = this.model.includes('deployment-')
    const actualModel = (isAzure ? this.model.replace('deployment-', '') : this.model) as AIModel
    const providerType = this.determineProviderType(actualModel, this.openAIAPIHost, isAzure)
    return {
      actualModel,
      // The strength is one unified AI SDK option; each provider package maps it to its own field
      reasoningOptions: buildReasoningCallOptions({
        reasoning,
        provider: providerType,
        modelSupportsReasoning: supportsReasoning(actualModel),
        efforts: getReasoningEfforts(actualModel),
      }),
      model: getModelProvider({
        model: actualModel,
        baseURL: this.openAIAPIHost,
        apiKey: await ipcRenderer.invoke('apiKey:decrypt', this.openAIAPIKey),
        providerType,
      }),
    }
  }

  /**
   * Determines the AI provider type based on the model name and API host.
   *
   * Strategy:
   * 1. First checks if the model is an Azure deployment based on the isAzure flag.
   * 2. If not Azure, attempts to match the model name against known models in AImodelsOptions.
   * 3. If no model match is found, tries to identify the provider by matching the host URL
   *    against known API endpoints from AIAPIHostOptions.
   * 4. Falls back to OpenAI if no other provider can be determined.
   *
   * @param model - The AI model identifier (base model name or deployment name)
   * @param host - The API host URL
   * @param isAzure - Optional flag indicating if this is an Azure deployment
   * @returns The provider type ('Azure OpenAI', 'OpenAI', 'Google', 'Anthropic', 'DeepSeek', 'xAI', 'SiliconFlow')
   */
  private determineProviderType(
    model: AIModel,
    host: string,
    isAzure?: boolean,
  ): (typeof AImodelsOptions)[number]['value'] {
    // **Priority 1: Check for Azure host pattern**
    if (isAzure) {
      return 'Azure OpenAI'
    }

    // **Priority 2: Check if the model name matches a known model for a specific provider**
    const entry = findModelEntry(model)
    if (entry) return entry.provider.value

    // **Priority 3: Infer provider based on known non-Azure host URLs**
    const normalizedHost = normalizeHost(host)
    if (normalizedHost) {
      for (const [knownHost, provider] of PROVIDER_HOSTS) {
        if (normalizedHost === knownHost) return provider
      }
    }

    // Fallback: Default to OpenAI
    console.warn(
      `Could not definitively determine provider type for model '${model}' and host '${host}'. Defaulting to OpenAI.`,
    )
    return 'OpenAI'
  }

  /**
   * Create the agent for one reply with the current model, instructions and tools
   *
   * @param instructions System prompt of the session
   * @param tools Tools the model can call
   */
  private async createAgent(instructions: string, tools: ToolSet) {
    const { model, actualModel, reasoningOptions } = await this.createModel()
    const window = getContextWindow(actualModel)

    return new ToolLoopAgent({
      model,
      instructions,
      tools,
      // Older conversations may still hold a system message; keep accepting them
      allowSystemInMessages: true,
      stopWhen: stepCountIs(this.maxSteps),
      // One reply can call tools many times: once it is over the budget, earlier results give way
      prepareStep: ({ messages, steps }) => {
        const usage = steps[steps.length - 1]?.usage
        const inputTokens = usage?.inputTokens
        const outputTokens = usage?.outputTokens
        // What the provider counted for the step before is the size of what goes in next
        const tokens =
          typeof inputTokens === 'number' && typeof outputTokens === 'number'
            ? inputTokens + outputTokens
            : estimateTokens(messages)
        return {
          // Checked before every step, so a setting the reply has just changed already counts
          activeTools: visibleTools(tools, this.deps.store.getters),
          messages: tokens > window * COMPACT_THRESHOLD ? trimToolResults(messages) : undefined,
        }
      },
      ...reasoningOptions,
      temperature: 0.5,
    })
  }

  /**
   * Generate the reply to the conversation, streaming text, reasoning and tool calls as they happen
   *
   * @param messages Conversation so far, ending with the user message
   */
  public async generateResponse(messages: AgentMessage[]) {
    const responseMessage: AgentMessage = {
      id: getAgentMessageId(),
      role: 'assistant',
      content: '',
      parts: [],
    }
    let isFirstChunk = true
    let lastFinishReason: string | undefined

    const controller = new AbortController()
    this.abortController = controller

    try {
      const [instructions, tools] = await Promise.all([
        // Read for every reply, so a changed text applies from the next message
        loadSystemPrompt(this.currentLang, this.deps.store.getters.agentInstructions),
        this.buildTools(responseMessage),
      ])
      const appContext = renderAppContext(buildAppContext(this.deps))
      const agent = await this.createAgent(`${instructions}\n\n${appContext}`, tools)
      if (controller.signal.aborted) {
        this.handleAbort(responseMessage)
        return
      }
      const { fullStream } = await agent.stream({
        // Mentions of a connection are the message's own `connection` parts; the text is sent as typed.
        // A compaction marker becomes the summary in front of the messages it does not cover.
        messages: toHistoryMessages(messages),
        abortSignal: controller.signal,
      })

      for await (const part of fullStream) {
        if (part.type === 'error') {
          throw part.error
        }
        if (part.type === 'abort') {
          this.handleAbort(responseMessage)
          return
        }
        if (part.type === 'finish-step') {
          lastFinishReason = part.finishReason
          const inputTokens = part.usage?.inputTokens
          const outputTokens = part.usage?.outputTokens
          // Providers that report nothing leave the meter to its estimate
          if (typeof inputTokens === 'number' && typeof outputTokens === 'number' && this.onUsage) {
            this.onUsage({
              totalTokens: inputTokens + outputTokens,
              inputTokens,
              outputTokens,
              reasoningTokens: part.usage?.outputTokenDetails?.reasoningTokens,
              cachedInputTokens: part.usage?.inputTokenDetails?.cacheReadTokens,
              cacheWriteTokens: part.usage?.inputTokenDetails?.cacheWriteTokens,
            })
          }
        }
        const parts = applyStreamPart(responseMessage.parts || [], part)
        if (parts === responseMessage.parts) {
          continue
        }
        responseMessage.parts = parts
        if (part.type === 'tool-call') {
          const state = this.earlyRequests.get(part.toolCallId)
          if (state) {
            responseMessage.parts = setToolState(parts, part.toolCallId, state)
            this.earlyRequests.delete(part.toolCallId)
          }
        }

        if (isFirstChunk) {
          isFirstChunk = false
          if (this.onStreamStart) {
            this.onStreamStart()
          }
        }
        if (this.onUpdate) {
          this.onUpdate({ ...responseMessage })
        }
      }

      // The last step still wanted tools, so the reply was cut off by the step limit
      if (lastFinishReason === 'tool-calls') {
        responseMessage.parts = appendStepLimit(responseMessage.parts || [], this.maxSteps)
      }
      responseMessage.content = getPartsText(responseMessage.parts || [])
      if (this.onComplete) {
        this.onComplete(responseMessage)
      }
    } catch (error) {
      if (controller.signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) {
        this.handleAbort(responseMessage)
      } else if (this.onError) {
        // Keep what already happened, including tools that ran, so the reply is not lost with the error
        this.gate.denyAll()
        responseMessage.parts = stopParts(responseMessage.parts || [], 'Interrupted by an error')
        responseMessage.content = getPartsText(responseMessage.parts)
        this.onError(error, responseMessage)
      }
    } finally {
      if (this.abortController === controller) this.abortController = null
    }
  }

  /**
   * Keeps the part of the reply that was already streamed and stops the waiting tool calls
   */
  private handleAbort(responseMessage: AgentMessage): void {
    this.gate.denyAll()
    responseMessage.parts = stopParts(responseMessage.parts || [])
    responseMessage.content = getPartsText(responseMessage.parts)
    if (this.onAbort) {
      this.onAbort(responseMessage)
    }
  }

  /**
   * Builds the tool set for one reply: MQTT tools plus MCP tools, with approval on every write
   */
  private async buildTools(responseMessage: AgentMessage): Promise<ToolSet> {
    const context = {
      gate: this.gate,
      getMode: (): PermissionMode => this.deps.getPermissionMode(),
      allowedTools: this.allowedTools,
      onAwaiting: (toolCallId: string, state: WaitingState = 'awaiting-approval') => {
        if (!responseMessage.parts?.some((part) => part.type === 'tool' && part.toolCallId === toolCallId)) {
          this.earlyRequests.set(toolCallId, state)
          return
        }
        responseMessage.parts = setToolState(responseMessage.parts, toolCallId, state)
        this.onUpdate?.({ ...responseMessage })
      },
      // The reply keeps its own copy of the parts, so it must leave the waiting state too
      onApproved: (toolCallId: string, decision?: ApprovalDecision) => {
        responseMessage.parts = approveToolPart(responseMessage.parts || [], toolCallId, decision)
        this.onUpdate?.({ ...responseMessage })
      },
      onDenied: (toolCallId: string) => {
        responseMessage.parts = setToolState(responseMessage.parts || [], toolCallId, 'denied', 'deny')
        this.onUpdate?.({ ...responseMessage })
      },
    }

    const tools: ToolSet = {}
    const mqttTools = createMQTTTools(this.deps, context)
    for (const [name, definition] of Object.entries(mqttTools)) {
      // These tools choose between ordinary approval and the private form once the destination is known.
      if (name === 'create_connection' || name === 'update_connection') {
        tools[name] = definition
        continue
      }
      const alwaysAsk = AGENT_ALWAYS_ASK_TOOLS.has(name)
      tools[name] =
        AGENT_WRITE_TOOLS.has(name) || alwaysAsk ? withApproval(name, definition, context, alwaysAsk) : definition
    }
    const mcpTools = await loadMCPTools()
    for (const [name, definition] of Object.entries(mcpTools)) {
      tools[name] = withApproval(name, definition, context)
    }
    return tools
  }
}
