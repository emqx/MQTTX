import type { AgentMessage } from '@/types/agent'

/** Picks the `agent.followUps` text that fits the latest reply; empty before the first reply */
export const suggestFollowUp = (options: {
  messages: AgentMessage[]
  hasConnection: boolean
  connected: boolean
}): string => {
  const reply = [...options.messages].reverse().find((message) => message.role === 'assistant')
  if (!reply) return ''

  const tools = (reply.parts ?? []).flatMap((part) => (part.type === 'tool' ? [part] : []))
  const used = (...names: string[]) => tools.some((tool) => names.includes(tool.toolName))
  const texts = [reply.content, ...(reply.parts ?? []).map((part) => (part.type === 'text' ? part.text : ''))]

  // An earlier failure that the agent recovered from needs no follow-up
  if (tools[tools.length - 1]?.state === 'error') return 'diagnoseLogs'
  if (used('subscribe', 'publish')) return 'inspectTopics'
  if (used('create_connection', 'create_zero_emqx_connection', 'connect')) return 'publishTest'
  if (texts.some((text) => /```(js|javascript|ts|typescript)\b/.test(text)) && !used('save_script', 'save_files')) {
    return 'saveScript'
  }
  if (options.hasConnection && !options.connected) return 'diagnoseConnect'
  if (options.hasConnection && !used('use_skill')) return 'cliCommand'
  return 'summarize'
}
