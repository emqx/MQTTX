<template>
  <div class="step" :class="[part.state, { open: expanded, 'is-terminal': toolMeta.terminalOutput }]">
    <button class="step-row" type="button" :aria-expanded="String(expanded)" @click="expanded = !expanded">
      <span class="step-rail" aria-hidden="true">
        <span class="st" :class="part.state">
          <i v-if="part.state === 'done'" class="el-icon-check"></i>
          <i v-else-if="part.state === 'error'" class="el-icon-close"></i>
          <i v-else-if="part.state === 'denied'" class="el-icon-circle-close"></i>
          <span v-else-if="part.state === 'awaiting-approval'" class="st-dot-warn"></span>
          <i v-else class="el-icon-loading"></i>
        </span>
      </span>
      <i class="step-cat-ico" :class="toolMeta.icon" aria-hidden="true"></i>
      <span class="label" :class="{ shimmer: part.state === 'running' }" v-html="label"></span>
      <code v-if="showsToolName" class="tool-name">{{ part.toolName }}</code>
      <span v-if="showStateBadge" class="step-badge" :class="`tone-${stateBadge.tone}`">{{ stateBadgeLabel }}</span>
      <a v-if="viewConnectionId" class="view" href="javascript:;" @click.stop="$emit('view', viewConnectionId)">{{
        $t('agent.view')
      }}</a>
      <span v-if="duration" class="dur">{{ duration }}</span>
      <i class="step-chev el-icon-arrow-right" aria-hidden="true"></i>
    </button>
    <div class="step-collapse">
      <div class="step-collapse-inner">
        <div class="step-detail">
          <div v-if="approvalReceipt" class="step-approval-receipt" :class="`is-${approvalReceipt.tone}`">
            <i :class="approvalReceipt.icon" aria-hidden="true"></i>
            <span>{{ approvalReceipt.text }}</span>
          </div>

          <div class="kv-head">
            <span class="kv">{{ $t('agent.input') }}</span>
            <button
              type="button"
              class="kv-copy"
              :class="{ done: copiedSection === 'input' }"
              :aria-label="copyLabel('input')"
              @click.stop="copySection('input', formattedInput)"
            >
              <i :class="copiedSection === 'input' ? 'el-icon-check' : 'el-icon-document-copy'"></i>
            </button>
          </div>
          <pre class="code language-json"><code class="language-json" v-html="highlightedInput"></code></pre>

          <template v-if="part.state === 'done'">
            <div class="kv-head">
              <span class="kv">{{ $t('agent.result') }}</span>
              <button
                type="button"
                class="kv-copy"
                :class="{ done: copiedSection === 'output' }"
                :aria-label="copyLabel('output')"
                @click.stop="copySection('output', formattedOutput)"
              >
                <i :class="copiedSection === 'output' ? 'el-icon-check' : 'el-icon-document-copy'"></i>
              </button>
            </div>
            <pre
              class="code"
              :class="[toolMeta.terminalOutput ? 'code-terminal' : 'language-json']"
            ><code :class="toolMeta.terminalOutput ? '' : 'language-json'" v-html="highlightedOutput"></code></pre>
          </template>

          <template v-if="part.state === 'error'">
            <div class="kv-head">
              <span class="kv">{{ $t('agent.error') }}</span>
              <button
                type="button"
                class="kv-copy"
                :class="{ done: copiedSection === 'error' }"
                :aria-label="copyLabel('error')"
                @click.stop="copySection('error', part.error || '')"
              >
                <i :class="copiedSection === 'error' ? 'el-icon-check' : 'el-icon-document-copy'"></i>
              </button>
            </div>
            <pre class="code err">{{ part.error }}</pre>
          </template>
        </div>
      </div>
    </div>
  </div>
</template>

<script lang="ts">
import { Component, Vue, Prop } from 'vue-property-decorator'
import { AgentMessagePart } from '@/types/agent'
import { escapeHtml } from '@/utils/highlightSearch'
import { parseMCPToolName } from '@/utils/ai/mcp/MCPUtils'
import { highlightCode } from '@/utils/ai/agent/markdown'
import { getToolMeta, TOOL_STATE_META } from '@/utils/ai/agent/toolMeta'
import type { AgentToolMeta } from '@/utils/ai/agent/toolMeta'

const CONNECTION_TOOLS = new Set([
  'get_connection',
  'update_connection',
  'connect',
  'disconnect',
  'open_connection',
  'subscribe',
])

@Component
export default class AgentStep extends Vue {
  @Prop({ required: true }) readonly part!: Extract<AgentMessagePart, { type: 'tool' }>
  @Prop({ default: () => ({}) }) readonly connectionNames!: Record<string, string>

  private expanded = false
  private copiedSection: 'input' | 'output' | 'error' | null = null
  private copyTimer: number | null = null

  created() {
    // A failed step is expanded so the reason is visible without a click
    this.expanded = this.part.state === 'error'
  }

  get toolMeta(): AgentToolMeta {
    return getToolMeta(this.part.toolName)
  }

  get stateBadge() {
    return TOOL_STATE_META[this.part.state] ?? TOOL_STATE_META.running
  }

  /** Show a compact status pill when attention is helpful (not for routine completed steps) */
  get showStateBadge(): boolean {
    return this.part.state === 'awaiting-approval' || this.part.state === 'error' || this.part.state === 'denied'
  }

  get stateBadgeLabel(): string {
    return String(this.$t(this.stateBadge.i18nKey))
  }

  get approvalReceipt(): { text: string; icon: string; tone: 'accepted' | 'rejected' } | null {
    const decision = this.part.approvalDecision
    if (decision === 'once') {
      return {
        text: String(this.$t('agent.approvalReceipt.allowedOnce')),
        icon: 'el-icon-check',
        tone: 'accepted',
      }
    }
    if (decision === 'always') {
      return {
        text: String(this.$t('agent.approvalReceipt.alwaysAllowed')),
        icon: 'el-icon-check',
        tone: 'accepted',
      }
    }
    if (decision === 'deny' || this.part.state === 'denied') {
      return {
        text: String(this.$t('agent.approvalReceipt.denied')),
        icon: 'el-icon-close',
        tone: 'rejected',
      }
    }
    return null
  }

  get duration(): string {
    if (!this.part.finishedAt || !this.part.startedAt) return ''
    return `${((this.part.finishedAt - this.part.startedAt) / 1000).toFixed(1)}s`
  }

  get connectionName(): string {
    const id = (this.part.input as { connectionId?: string } | undefined)?.connectionId
    if (!id) return ''
    return this.connectionNames[id] || id.slice(0, 8)
  }

  get viewConnectionId(): string {
    const id = (this.part.input as { connectionId?: string } | undefined)?.connectionId
    if (!id) return ''
    return CONNECTION_TOOLS.has(this.part.toolName) ? id : ''
  }

  /** MCP tools are named `server__tool` and the label already shows both, so the tag would repeat it */
  get showsToolName(): boolean {
    return !this.part.toolName.includes('__')
  }

  get formattedInput(): string {
    return this.format(this.part.input)
  }

  get formattedOutput(): string {
    return this.format(this.part.output)
  }

  get highlightedInput(): string {
    return highlightCode(this.formattedInput, 'json')
  }

  get highlightedOutput(): string {
    if (this.toolMeta.terminalOutput) return escapeHtml(this.formattedOutput)
    return highlightCode(this.formattedOutput, 'json')
  }

  get label(): string {
    const input = (this.part.input ?? {}) as Record<string, string>
    const suffix = this.part.state === 'denied' ? ` — ${this.$t('agent.denied')}` : ''
    // Only a finished step reads in the past tense; running, waiting, denied and failed steps did not complete
    const tense = this.part.state === 'done' ? 'done' : 'running'
    let text: string
    const mcpName = parseMCPToolName(this.part.toolName)

    if (mcpName) {
      text = this.$t(`agent.tools.mcp.${tense}`, {
        server: mcpName.server,
        tool: mcpName.tool,
      }) as string
    } else {
      const key = `agent.tools.${this.part.toolName}.${tense}`
      text = this.$t(key, {
        connection: this.connectionName,
        topic: input.topic ?? '',
        name: input.name ?? '',
        skill: input.skill ?? '',
        file: input.path ? this.baseName(input.path) : '',
        title: input.title ?? '',
      }) as string
    }

    // Escape the raw values, then render the ones the label shows as code/light text
    const escaped = escapeHtml(text)
    const withTopic = input.topic
      ? escaped.replace(escapeHtml(input.topic), `<code>${escapeHtml(input.topic)}</code>`)
      : escaped
    const withName = input.name
      ? withTopic.replace(escapeHtml(input.name), `<strong>${escapeHtml(input.name)}</strong>`)
      : withTopic
    const withTitle = input.title
      ? withName.replace(escapeHtml(input.title), `<strong>${escapeHtml(input.title)}</strong>`)
      : withName
    const showsConnectionSuffix = ['subscribe', 'unsubscribe', 'publish'].includes(this.part.toolName)
    const withConnection =
      showsConnectionSuffix && this.connectionName
        ? `${withTitle} <span class="conn">· ${escapeHtml(this.connectionName)}</span>`
        : withTitle
    return withConnection + suffix
  }

  private baseName(value: string): string {
    return value.split(/[\\/]/).pop() ?? value
  }

  private format(value: unknown): string {
    if (typeof value === 'string') return value
    return JSON.stringify(value, null, 2)
  }

  private copyLabel(section: 'input' | 'output' | 'error'): string {
    return String(this.$t(this.copiedSection === section ? 'common.copied' : 'agent.copy'))
  }

  private async copySection(section: 'input' | 'output' | 'error', text: string): Promise<void> {
    if (!text) return
    try {
      await navigator.clipboard?.writeText(text)
      this.copiedSection = section
      if (this.copyTimer !== null) window.clearTimeout(this.copyTimer)
      this.copyTimer = window.setTimeout(() => {
        this.copiedSection = null
        this.copyTimer = null
      }, 1600)
    } catch {
      // Clipboard unavailable
    }
  }

  beforeDestroy(): void {
    if (this.copyTimer !== null) window.clearTimeout(this.copyTimer)
  }
}
</script>
