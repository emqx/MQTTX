import fs from 'fs'
import type { ModelMessage, TextStreamPart, ToolSet, AssistantContent, ToolContent, ToolResultPart } from 'ai'
import { AgentMessage, AgentMessagePart, AgentToolApprovalDecision, AgentToolState } from '@/types/agent'
import { resolveArchiveSync } from './files'
import { renderSkillPrompt } from './skills'
import { renderConnectionPrompt } from './mentions'
import { containsPem } from './attachments'
import { redactLogLine } from './tools/logs'
import { MASKED } from './tools/helpers'
import { PRIVATE_FIELDS } from './connectionFields'

type ToolPart = Extract<AgentMessagePart, { type: 'tool' }>
type AttachmentPart = Extract<AgentMessagePart, { type: 'attachment' }>
type SkillPart = Extract<AgentMessagePart, { type: 'skill' }>
type ConnectionPart = Extract<AgentMessagePart, { type: 'connection' }>
type CompactionPart = Extract<AgentMessagePart, { type: 'compaction' }>

/** The compaction marker of a message, when it has one */
export const compactionPartOf = (message: AgentMessage): CompactionPart | undefined =>
  (message.parts ?? []).find((part): part is CompactionPart => part.type === 'compaction')

/**
 * The newest compaction marker of the conversation. It replaces every message up to its
 * `untilMessageId`, so it is also the point the history starts from.
 */
export const findLastCompaction = (
  messages: AgentMessage[],
): { index: number; message: AgentMessage; part: CompactionPart } | null => {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const part = compactionPartOf(messages[index])
    if (part) return { index, message: messages[index], part }
  }
  return null
}

/** Reads an attached image from agent-files; replaced with a fake in tests */
const defaultReadImage = (relativePath: string): Buffer | null => {
  const filePath = resolveArchiveSync(relativePath)
  if (!filePath) return null
  try {
    return fs.readFileSync(filePath)
  } catch {
    return null
  }
}

type UserContent = Array<{ type: 'text'; text: string } | { type: 'image'; image: Buffer; mediaType: string }>

/** Builds the multimodal user content for a message that has attachments, a Skill or a mention */
const buildUserContent = (message: AgentMessage, readImage: (relativePath: string) => Buffer | null): UserContent => {
  const attachments = (message.parts ?? []).filter((part): part is AttachmentPart => part.type === 'attachment')
  const skills = (message.parts ?? []).filter((part): part is SkillPart => part.type === 'skill')
  const connections = (message.parts ?? []).filter((part): part is ConnectionPart => part.type === 'connection')
  const content: UserContent = []
  // Skills come first, then the mentioned connections, then what the user typed
  const lead = skills.map((part) => renderSkillPrompt(part.skill)).join('\n')
  const mentions = connections.length ? renderConnectionPrompt(connections) : ''
  const text = [lead, mentions, message.content].filter(Boolean).join('\n')
  if (text) content.push({ type: 'text', text })

  for (const part of attachments) {
    if (part.kind !== 'text' || containsPem(part.text ?? '')) continue
    const note = part.truncated ? `\n[truncated: showing the first 64 KB of ${Math.round(part.size / 1024)} KB]` : ''
    // Leading blank line: some providers join text parts without a separator, which would glue "File:" to the text before it
    content.push({ type: 'text', text: `\n\nFile: ${part.name}\n\`\`\`\n${part.text ?? ''}\n\`\`\`${note}` })
  }

  for (const part of attachments) {
    if (part.kind !== 'image') continue
    const image = part.relativePath ? readImage(part.relativePath) : null
    if (image) {
      content.push({ type: 'image', image, mediaType: part.mediaType ?? 'image/png' })
    } else {
      content.push({ type: 'text', text: `\n\n[image ${part.name} is no longer available]` })
    }
  }

  // A legacy message may contain only a certificate or key. Keep the turn valid without its metadata.
  return content.length ? content : [{ type: 'text', text: '[Private attachment omitted]' }]
}

const CONNECTION_TOOLS = new Set([
  'connect',
  'create_connection',
  'update_connection',
  'get_connection',
  'create_zero_emqx_connection',
])

/** Strip private fields when recording, displaying or replaying a tool step. */
export const publicToolData = (name: string, value: unknown): unknown => {
  if (!value || typeof value !== 'object') return value
  if (CONNECTION_TOOLS.has(name)) {
    const userProperties = new Set<unknown>()
    return JSON.parse(
      JSON.stringify(value, function (this: unknown, key, field) {
        // The user chose these names, so one that is also the name of a setting stays visible, also when it is removed
        if (userProperties.has(this)) return PRIVATE_FIELDS.has(key) && field !== null ? MASKED : field
        if (key === 'userProperties') userProperties.add(field)
        if (PRIVATE_FIELDS.has(key)) return undefined
        if (key === 'path' && typeof field === 'string') return field.split(/[?#]/, 1)[0]
        return field
      }),
    )
  }
  if (name === 'inspect_certificate') {
    if ('key' in value && typeof value.key !== 'object') value = { ...value, key: undefined }
    return JSON.parse(
      JSON.stringify(value, [
        'checkKey',
        'certificates',
        'validFrom',
        'validTo',
        'expired',
        'daysLeft',
        'isCA',
        'key',
        'encrypted',
        'matchesCertificate',
        'denied',
      ]),
    )
  }
  if (name === 'read_logs' && 'lines' in value && Array.isArray(value.lines)) {
    return { ...value, lines: value.lines.map(redactLogLine) }
  }
  return value
}

/**
 * `save_files` carries whole file contents. Keeping them in the stored tool part would resend them to
 * the model on every turn and show them in the step details, so only the metadata is kept.
 */
export const slimToolInput = (toolName: string, input: unknown): unknown => {
  if (toolName !== 'save_files') return publicToolData(toolName, input)
  const value = (input ?? {}) as { name?: string; files?: { path?: string; content?: string }[] }
  return {
    name: value.name,
    files: (value.files ?? []).map((file) => ({
      path: file.path,
      size: file.content ? Buffer.byteLength(file.content, 'utf8') : 0,
    })),
  }
}

/**
 * Returns the parts of a reply after applying one event of the agent stream
 */
export const applyStreamPart = (parts: AgentMessagePart[], part: TextStreamPart<ToolSet>): AgentMessagePart[] => {
  const updateTool = (toolCallId: string, update: Partial<ToolPart>) =>
    parts.map((item) => (item.type === 'tool' && item.toolCallId === toolCallId ? { ...item, ...update } : item))

  switch (part.type) {
    case 'text-delta': {
      const last = parts[parts.length - 1]
      if (last && last.type === 'text') {
        return [...parts.slice(0, -1), { type: 'text', text: last.text + part.text }]
      }
      return [...parts, { type: 'text', text: part.text }]
    }
    case 'tool-call':
      return [
        ...parts,
        {
          type: 'tool',
          toolCallId: part.toolCallId,
          toolName: part.toolName,
          title: part.title,
          input: slimToolInput(part.toolName, part.input),
          state: 'running',
          startedAt: Date.now(),
        },
      ]
    case 'tool-result': {
      const denied = (part.output as { denied?: boolean } | undefined)?.denied === true
      return updateTool(part.toolCallId, {
        state: denied ? 'denied' : 'done',
        ...(denied ? { approvalDecision: 'deny' as const } : {}),
        output: publicToolData(part.toolName, part.output),
        finishedAt: Date.now(),
      })
    }
    case 'tool-error':
      return updateTool(part.toolCallId, {
        state: 'error',
        error: part.error instanceof Error ? part.error.message : String(part.error),
        finishedAt: Date.now(),
      })
    case 'reasoning-start':
      return [...parts, { type: 'reasoning', text: '', startedAt: Date.now() }]
    case 'reasoning-delta': {
      const last = parts[parts.length - 1]
      if (last && last.type === 'reasoning') {
        return [...parts.slice(0, -1), { ...last, text: last.text + part.text }]
      }
      return [...parts, { type: 'reasoning', text: part.text, startedAt: Date.now() }]
    }
    case 'reasoning-end': {
      const last = parts[parts.length - 1]
      if (!last || last.type !== 'reasoning' || last.finishedAt !== undefined) return parts
      return [...parts.slice(0, -1), { ...last, finishedAt: Date.now() }]
    }
    default:
      return parts
  }
}

/**
 * Sets the state (and optional approval outcome) of one tool part, used by the approval flow
 */
export const setToolState = (
  parts: AgentMessagePart[],
  toolCallId: string,
  state: AgentToolState,
  approvalDecision?: AgentToolApprovalDecision,
): AgentMessagePart[] =>
  parts.map((part) => {
    if (part.type !== 'tool' || part.toolCallId !== toolCallId) return part
    return {
      ...part,
      state,
      ...(state === 'awaiting-credentials' ? { credentials: true } : {}),
      ...(approvalDecision ? { approvalDecision } : {}),
    }
  })

/**
 * Marks an approved tool part as running again; its duration counts from the approval, not the request
 */
export const approveToolPart = (
  parts: AgentMessagePart[],
  toolCallId: string,
  decision: AgentToolApprovalDecision = 'once',
): AgentMessagePart[] =>
  parts.map((part) =>
    part.type === 'tool' && part.toolCallId === toolCallId
      ? { ...part, state: 'running' as const, approvalDecision: decision, startedAt: Date.now() }
      : part,
  )

/**
 * Appends the marker that pauses the reply when it reached the step limit
 */
export const appendStepLimit = (parts: AgentMessagePart[], steps: number): AgentMessagePart[] => [
  ...parts,
  { type: 'step-limit', steps },
]

/**
 * Marks every tool call that never finished as stopped, used when the user aborts the reply.
 * An unfinished thinking block is closed too so it persists with an end time.
 */
export const stopParts = (parts: AgentMessagePart[], reason = 'Stopped by user'): AgentMessagePart[] =>
  parts.map((part) => {
    if (
      part.type === 'tool' &&
      (part.state === 'running' || part.state === 'awaiting-approval' || part.state === 'awaiting-credentials')
    ) {
      return { ...part, state: 'error' as const, error: reason }
    }
    if (part.type === 'reasoning' && part.finishedAt === undefined) {
      return { ...part, finishedAt: Date.now() }
    }
    return part
  })

/**
 * Joins the text parts of a reply
 */
export const getPartsText = (parts: AgentMessagePart[]): string =>
  parts
    .map((part) => (part.type === 'text' ? part.text : ''))
    .filter(Boolean)
    .join('\n\n')

/**
 * Returns a plain copy of a value, dropping Vue reactivity (the `__ob__` observer) that
 * would otherwise fail the AI SDK message schema.
 */
const toPlain = (value: unknown): unknown => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)))

/**
 * Converts the stored conversation into model messages, replaying the tool calls of each reply.
 * Compaction markers are skipped: `toHistoryMessages` turns them into the summary prefix instead.
 */
export const toModelMessages = (
  messages: AgentMessage[],
  readImage: (relativePath: string) => Buffer | null = defaultReadImage,
): ModelMessage[] =>
  messages.flatMap((message): ModelMessage[] => {
    if (compactionPartOf(message)) return []
    if (
      message.role === 'user' &&
      (message.parts ?? []).some(
        (part) => part.type === 'attachment' || part.type === 'skill' || part.type === 'connection',
      )
    ) {
      return [{ role: 'user', content: buildUserContent(message, readImage) } as ModelMessage]
    }
    if (message.role !== 'assistant' || !message.parts || message.parts.length === 0) {
      return [{ role: message.role, content: message.content }]
    }

    const result: ModelMessage[] = []
    let assistantContent: Exclude<AssistantContent, string> = []
    let toolContent: ToolContent = []

    // A step ends when text follows tool calls: the model saw the tool results before writing it
    const flush = () => {
      if (assistantContent.length > 0) result.push({ role: 'assistant', content: assistantContent })
      if (toolContent.length > 0) result.push({ role: 'tool', content: toolContent })
      assistantContent = []
      toolContent = []
    }

    for (const part of message.parts) {
      if (part.type === 'text') {
        if (toolContent.length > 0) flush()
        assistantContent.push({ type: 'text', text: part.text })
        continue
      }
      if (part.type !== 'tool') continue

      assistantContent.push({
        type: 'tool-call',
        toolCallId: part.toolCallId,
        toolName: part.toolName,
        input: toPlain(publicToolData(part.toolName, part.input)) as any,
      })

      const resultData = publicToolData(part.toolName, part.output)
      let output: ToolResultPart['output']
      if (part.state === 'denied') {
        output = {
          type: 'json',
          value: toPlain(resultData ?? { denied: true, message: 'The user denied this action.' }) as any,
        }
      } else if (part.state !== 'done') {
        const privateError = CONNECTION_TOOLS.has(part.toolName) || part.toolName === 'inspect_certificate'
        output = {
          type: 'error-text',
          value: privateError ? 'The tool call failed' : part.error ?? 'The tool call was interrupted',
        }
      } else if (typeof resultData === 'string') {
        output = { type: 'text', value: resultData }
      } else {
        output = { type: 'json', value: toPlain(resultData ?? null) as any }
      }
      toolContent.push({
        type: 'tool-result',
        toolCallId: part.toolCallId,
        toolName: part.toolName,
        output,
      })
    }
    flush()
    return result
  })

/**
 * The messages after the one the marker covers: where the summary stops applying. Without that message
 * in the list it falls back to the messages behind the marker itself.
 */
export const messagesAfter = (
  messages: AgentMessage[],
  marker: { index: number; part: { untilMessageId: string } },
): AgentMessage[] => {
  const boundary = messages.findIndex((message) => message.id === marker.part.untilMessageId)
  return boundary === -1 ? messages.slice(marker.index + 1) : messages.slice(boundary + 1)
}

/**
 * The messages to send to the model: the newest summary (a user message, never a system message) plus
 * every message after the one it covers. Without a summary the whole history goes through.
 */
export const toHistoryMessages = (
  messages: AgentMessage[],
  readImage: (relativePath: string) => Buffer | null = defaultReadImage,
): ModelMessage[] => {
  const marker = findLastCompaction(messages)
  if (!marker) return toModelMessages(messages, readImage)

  return [
    { role: 'user', content: `[Summary of the earlier conversation]\n${marker.part.summary}` },
    ...toModelMessages(messagesAfter(messages, marker), readImage),
  ]
}
