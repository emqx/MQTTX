import { AgentToolState } from '@/types/agent'
import { parseMCPToolName } from '@/utils/ai/mcp/MCPUtils'

export type AgentToolCategory =
  | 'connection'
  | 'messaging'
  | 'script'
  | 'diagnostics'
  | 'dashboard'
  | 'file'
  | 'skill'
  | 'settings'
  | 'mcp'

export interface AgentToolMeta {
  category: AgentToolCategory
  icon: string
  /** Whether the output reads best in a terminal / log style container */
  terminalOutput?: boolean
}

const CATEGORY_TOOLS: Record<Exclude<AgentToolCategory, 'mcp'>, readonly string[]> = {
  connection: [
    'list_connections',
    'get_connection',
    'create_connection',
    'create_zero_emqx_connection',
    'update_connection',
    'delete_connection',
    'connect',
    'disconnect',
    'open_connection',
    'list_groups',
    'save_group',
    'delete_group',
  ],
  messaging: [
    'subscribe',
    'unsubscribe',
    'publish',
    'publish_batch',
    'stop_timed_publish',
    'list_messages',
    'get_messages',
    'clear_messages',
    'sync_topic_tree',
    'get_topic_tree',
    'clear_topic_tree',
  ],
  script: [
    'list_scripts',
    'get_script',
    'save_script',
    'delete_script',
    'test_script',
    'apply_script',
    'clear_applied_script',
  ],
  diagnostics: ['read_logs', 'inspect_certificate', 'get_app_context'],
  dashboard: ['list_dashboards', 'save_dashboard', 'save_widget', 'delete_dashboard', 'delete_widget'],
  file: ['save_files'],
  skill: ['use_skill'],
  settings: ['get_settings', 'update_settings', 'open_page'],
}

const TOOL_CATEGORY_MAP = new Map<string, AgentToolCategory>()
for (const [category, toolNames] of Object.entries(CATEGORY_TOOLS) as Array<[AgentToolCategory, readonly string[]]>) {
  for (const name of toolNames) TOOL_CATEGORY_MAP.set(name, category)
}

const TERMINAL_OUTPUT_TOOLS = new Set(['read_logs', 'test_script'])

const CATEGORY_ICONS: Record<AgentToolCategory, string> = {
  connection: 'el-icon-connection',
  messaging: 'el-icon-s-promotion',
  script: 'el-icon-document-copy',
  diagnostics: 'el-icon-monitor',
  dashboard: 'el-icon-data-board',
  file: 'el-icon-folder-opened',
  skill: 'el-icon-reading',
  settings: 'el-icon-setting',
  mcp: 'el-icon-suitcase',
}

/** Returns the semantic category, icon and output style for any MQTTX or MCP tool */
export const getToolMeta = (toolName: string): AgentToolMeta => {
  if (parseMCPToolName(toolName)) {
    return { category: 'mcp', icon: CATEGORY_ICONS.mcp }
  }
  const category = TOOL_CATEGORY_MAP.get(toolName) ?? 'settings'
  return {
    category,
    icon: CATEGORY_ICONS[category],
    terminalOutput: TERMINAL_OUTPUT_TOOLS.has(toolName),
  }
}

export interface ToolStateBadgeMeta {
  i18nKey: string
  tone: 'warning' | 'muted' | 'danger'
}

/** Non-routine tool states that render an inline attention badge on the step row */
export const TOOL_STATE_META: Partial<Record<AgentToolState, ToolStateBadgeMeta>> = {
  'awaiting-approval': { i18nKey: 'agent.toolState.awaitingApproval', tone: 'warning' },
  denied: { i18nKey: 'agent.toolState.denied', tone: 'muted' },
  error: { i18nKey: 'agent.toolState.error', tone: 'danger' },
}
