import { AgentMessage } from '@/types/agent'

export interface FollowUpSuggestion {
  id: string
  labelKey: string
  promptKey: string
  icon: string
}

const MAX_SUGGESTIONS = 3

/**
 * Derives 2–3 contextual follow-up suggestions from the latest assistant turn so the user can
 * continue common MQTTX workflows in one click without an extra model round-trip.
 */
export const buildFollowUpSuggestions = (options: {
  messages: AgentMessage[]
  hasConnection: boolean
  connected: boolean
}): FollowUpSuggestion[] => {
  const { messages, hasConnection, connected } = options
  if (!messages.length) return []

  const lastAssistant = [...messages].reverse().find((m) => m.role === 'assistant')
  if (!lastAssistant) return []

  const parts = lastAssistant.parts ?? []
  const toolNames = new Set(parts.filter((p) => p.type === 'tool').map((p) => (p.type === 'tool' ? p.toolName : '')))
  const hasError = parts.some((p) => p.type === 'tool' && p.state === 'error')
  const hasCode =
    (lastAssistant.content || '').includes('```') || parts.some((p) => p.type === 'text' && p.text.includes('```'))

  const candidates: FollowUpSuggestion[] = []
  const push = (item: FollowUpSuggestion) => {
    if (candidates.length < MAX_SUGGESTIONS && !candidates.some((existing) => existing.id === item.id)) {
      candidates.push(item)
    }
  }

  if (hasError) {
    push({
      id: 'diagnose-logs',
      labelKey: 'agent.followUps.diagnoseLogs.label',
      promptKey: 'agent.followUps.diagnoseLogs.prompt',
      icon: 'el-icon-monitor',
    })
  }

  if (toolNames.has('create_connection') || toolNames.has('create_zero_emqx_connection') || toolNames.has('connect')) {
    push({
      id: 'publish-test',
      labelKey: 'agent.followUps.publishTest.label',
      promptKey: 'agent.followUps.publishTest.prompt',
      icon: 'el-icon-s-promotion',
    })
  }

  if (toolNames.has('subscribe') || toolNames.has('publish')) {
    push({
      id: 'inspect-topics',
      labelKey: 'agent.followUps.inspectTopics.label',
      promptKey: 'agent.followUps.inspectTopics.prompt',
      icon: 'el-icon-share',
    })
  }

  if (hasCode && !toolNames.has('save_script') && !toolNames.has('save_files')) {
    push({
      id: 'save-script',
      labelKey: 'agent.followUps.saveScript.label',
      promptKey: 'agent.followUps.saveScript.prompt',
      icon: 'el-icon-document-add',
    })
  }

  if (hasConnection && !toolNames.has('use_skill')) {
    push({
      id: 'cli-command',
      labelKey: 'agent.followUps.cliCommand.label',
      promptKey: 'agent.followUps.cliCommand.prompt',
      icon: 'el-icon-cpu',
    })
  }

  if (hasConnection && !connected) {
    push({
      id: 'diagnose-connect',
      labelKey: 'agent.followUps.diagnoseConnect.label',
      promptKey: 'agent.followUps.diagnoseConnect.prompt',
      icon: 'el-icon-connection',
    })
  }

  if (candidates.length < 2) {
    push({
      id: 'summarize',
      labelKey: 'agent.followUps.summarize.label',
      promptKey: 'agent.followUps.summarize.prompt',
      icon: 'el-icon-tickets',
    })
  }

  return candidates
}
