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

const CONNECTION_TOOLS = new Set([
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
])

const MESSAGING_TOOLS = new Set([
  'subscribe',
  'unsubscribe',
  'publish',
  'stop_timed_publish',
  'list_messages',
  'get_messages',
  'clear_messages',
  'sync_topic_tree',
  'get_topic_tree',
  'clear_topic_tree',
])

const SCRIPT_TOOLS = new Set([
  'list_scripts',
  'get_script',
  'save_script',
  'delete_script',
  'test_script',
  'apply_script',
  'clear_applied_script',
])

const DIAGNOSTICS_TOOLS = new Set(['read_logs', 'inspect_certificate', 'get_app_context'])
const DASHBOARD_TOOLS = new Set([
  'list_dashboards',
  'save_dashboard',
  'save_widget',
  'delete_dashboard',
  'delete_widget',
])
const FILE_TOOLS = new Set(['save_files'])
const SKILL_TOOLS = new Set(['use_skill'])
const SETTINGS_TOOLS = new Set(['get_settings', 'update_settings', 'open_page'])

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
  mcp: 'el-icon-cpu',
}

/** Returns the semantic category, icon and output style for any MQTTX or MCP tool */
export const getToolMeta = (toolName: string): AgentToolMeta => {
  if (parseMCPToolName(toolName)) {
    return { category: 'mcp', icon: CATEGORY_ICONS.mcp }
  }
  let category: AgentToolCategory = 'settings'
  if (CONNECTION_TOOLS.has(toolName)) category = 'connection'
  else if (MESSAGING_TOOLS.has(toolName)) category = 'messaging'
  else if (SCRIPT_TOOLS.has(toolName)) category = 'script'
  else if (DIAGNOSTICS_TOOLS.has(toolName)) category = 'diagnostics'
  else if (DASHBOARD_TOOLS.has(toolName)) category = 'dashboard'
  else if (FILE_TOOLS.has(toolName)) category = 'file'
  else if (SKILL_TOOLS.has(toolName)) category = 'skill'
  else if (SETTINGS_TOOLS.has(toolName)) category = 'settings'

  return {
    category,
    icon: CATEGORY_ICONS[category],
    terminalOutput: TERMINAL_OUTPUT_TOOLS.has(toolName),
  }
}

export interface ToolStateBadgeMeta {
  i18nKey: string
  tone: 'warning' | 'active' | 'success' | 'muted' | 'danger'
}

/** Maps each tool lifecycle state to a localized status badge and visual tone */
export const TOOL_STATE_META: Record<AgentToolState, ToolStateBadgeMeta> = {
  'awaiting-approval': { i18nKey: 'agent.toolState.awaitingApproval', tone: 'warning' },
  running: { i18nKey: 'agent.toolState.running', tone: 'active' },
  done: { i18nKey: 'agent.toolState.done', tone: 'success' },
  denied: { i18nKey: 'agent.toolState.denied', tone: 'muted' },
  error: { i18nKey: 'agent.toolState.error', tone: 'danger' },
}
