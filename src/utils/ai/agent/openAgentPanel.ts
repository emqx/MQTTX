import type Vue from 'vue'
import type { OutgoingMessage } from './attachments'

interface AgentPanel extends Vue {
  open(mode: 'float'): void
  sendMessage(message: OutgoingMessage): Promise<void>
}

export function openAgentPanel(view: Vue): AgentPanel | null {
  let parent = view.$parent
  while (parent) {
    const panel = parent.$refs.agent as AgentPanel | undefined
    if (panel) {
      panel.open('float')
      return panel
    }
    parent = parent.$parent
  }
  return null
}
