import { AgentMessage } from '@/types/agent'

export interface ExportMarkdownLabels {
  untitled: string
  user: string
  assistant: string
  thinking: string
  tools: string
  compacted: string
}

const DEFAULT_LABELS: ExportMarkdownLabels = {
  untitled: 'MQTTX Agent Conversation',
  user: 'User',
  assistant: 'MQTTX Agent',
  thinking: 'Thinking',
  tools: 'Tools used',
  compacted: 'Earlier turns summarized',
}

/** Builds a safe `.md` filename from a conversation title */
export const sanitizeExportFilename = (title?: string): string => {
  const cleaned = (title || '')
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1F]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
    .slice(0, 64)
  return `${cleaned || 'mqttx-agent-conversation'}.md`
}

/** Formats an Agent conversation into a clean Markdown document */
export const conversationToMarkdown = (
  title: string,
  messages: AgentMessage[],
  labels: Partial<ExportMarkdownLabels> = {},
): string => {
  const l = { ...DEFAULT_LABELS, ...labels }
  const sections: string[] = [`# ${title.trim() || l.untitled}`]

  for (const message of messages) {
    const parts = message.parts ?? []

    if (message.role === 'system') {
      const compaction = parts.find((part) => part.type === 'compaction')
      if (compaction && compaction.type === 'compaction') {
        sections.push(`---\n\n> **${l.compacted}**\n>\n> ${compaction.summary.replace(/\n/g, '\n> ')}`)
      }
      continue
    }

    if (message.role === 'user') {
      const badges: string[] = []
      for (const part of parts) {
        if (part.type === 'skill') badges.push(`\`/${part.skill}\``)
        else if (part.type === 'connection') badges.push(`\`@${part.name}\``)
        else if (part.type === 'attachment') badges.push(`\`${part.name}\``)
      }
      const lines = [`## ${l.user}`]
      if (badges.length) lines.push(badges.join(' '))
      if (message.content.trim()) lines.push(message.content.trim())
      sections.push(lines.join('\n\n'))
      continue
    }

    if (message.role === 'assistant') {
      const lines = [`## ${l.assistant}`]
      const reasoningTexts: string[] = []
      const toolSummaries: string[] = []
      const bodyTexts: string[] = []

      if (message.reasoning && !parts.some((part) => part.type === 'reasoning')) {
        reasoningTexts.push(message.reasoning)
      }
      for (const part of parts) {
        if (part.type === 'reasoning' && part.text.trim()) {
          reasoningTexts.push(part.text.trim())
        } else if (part.type === 'tool') {
          toolSummaries.push(`- \`${part.toolName}\` (${part.state})`)
        } else if (part.type === 'text' && part.text.trim()) {
          bodyTexts.push(part.text.trim())
        }
      }
      if (!bodyTexts.length && message.content.trim()) {
        bodyTexts.push(message.content.trim())
      }

      if (reasoningTexts.length) {
        lines.push(`<details>\n<summary>${l.thinking}</summary>\n\n${reasoningTexts.join('\n\n')}\n\n</details>`)
      }
      if (toolSummaries.length) {
        lines.push(`**${l.tools}**\n\n${toolSummaries.join('\n')}`)
      }
      if (bodyTexts.length) {
        lines.push(bodyTexts.join('\n\n'))
      }
      sections.push(lines.join('\n\n'))
    }
  }

  return `${sections.join('\n\n')}\n`
}
