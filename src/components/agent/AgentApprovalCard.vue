<template>
  <div
    ref="card"
    class="approval"
    role="alertdialog"
    :aria-labelledby="'approval-' + part.toolCallId"
    tabindex="-1"
    @keydown.enter.self.prevent="decide('once')"
    @keydown.esc.prevent="decide('deny')"
  >
    <div class="approval-head">
      <div :id="'approval-' + part.toolCallId" class="text">
        <i18n v-if="part.toolName === 'connect' && input.connectionId" path="agent.approval.connect" tag="span">
          <template #connection>
            <button
              class="approval-connection"
              type="button"
              :title="input.connectionId"
              :aria-label="$t('agent.view') + ' ' + connectionName"
              @click="$emit('view', input.connectionId)"
            >
              {{ connectionName }}
            </button>
          </template>
        </i18n>
        <span v-else v-html="headline"></span>
      </div>
      <span v-if="pendingCount > 1" class="approval-queue-badge">
        {{ $t('agent.approval.pendingQueue', { current: 1, total: pendingCount }) }}
      </span>
    </div>
    <div v-if="meta.length" class="approval-meta">
      <span v-for="item in meta" :key="item.label">{{ item.label }} {{ item.value }}</span>
    </div>
    <pre
      v-if="preview"
      class="code"
      :class="preview.className"
    ><code :class="preview.className" v-html="preview.html"></code></pre>
    <div class="approval-actions">
      <button class="btn" type="button" title="Esc" @click="decide('deny')">
        {{ $t('agent.approval.deny') }}
      </button>
      <button
        v-if="!isAlwaysAsk"
        class="btn"
        type="button"
        :title="$t('agent.approval.alwaysAllowTip', { action })"
        @click="decide('always')"
      >
        {{ $t('agent.approval.alwaysAllow') }}
      </button>
      <button class="btn primary" type="button" @click="decide('once')">
        {{ $t('agent.approval.allowOnce') }}
      </button>
    </div>
  </div>
</template>

<script lang="ts">
import { Component, Vue, Prop } from 'vue-property-decorator'
import { AgentMessagePart } from '@/types/agent'
import { ApprovalDecision } from '@/utils/ai/agent/approval'
import { MASKED } from '@/utils/ai/agent/tools/helpers'
import { escapeHtml } from '@/utils/highlightSearch'
import { AGENT_ALWAYS_ASK_TOOLS } from '@/utils/ai/agent/tools'
import { parseMCPToolName } from '@/utils/ai/mcp/MCPUtils'
import { highlightCode } from '@/utils/ai/agent/markdown'

/** Tools that publish show their options as a line and all of what they send as it is, not as JSON */
const PUBLISHED_CONTENT: Record<string, (input: Record<string, any>) => string | undefined> = {
  publish: ({ payload }) => payload,
  publish_batch: ({ messages }) => messages?.join('\n'),
}
const HEADLINE_FIELDS = new Set(['connectionId', 'topic', 'name'])
const SECRET_FIELD = /password|secret|token|apikey|^key$|^cert$|^ca$/i
const PREVIEW_LIMIT = 600

const renderPreview = (text: string, language: string) => {
  if (!text) return null
  return {
    className: language ? `language-${language}` : '',
    html: highlightCode(text, language),
  }
}

@Component
export default class AgentApprovalCard extends Vue {
  @Prop({ required: true }) readonly part!: Extract<AgentMessagePart, { type: 'tool' }>
  @Prop({ default: () => ({}) }) readonly connectionNames!: Record<string, string>
  @Prop({ default: 1 }) readonly pendingCount!: number

  /** Takes the focus without scrolling: the message list itself brings the card into view */
  mounted() {
    if (document.activeElement?.closest('.credential-prompt')) return
    ;(this.$refs.card as HTMLElement)?.focus({ preventScroll: true })
  }

  get input(): Record<string, any> {
    return (this.part.input ?? {}) as Record<string, any>
  }

  get connectionName(): string {
    const id = this.input.connectionId as string | undefined
    if (!id) return ''
    return this.connectionNames[id] || id.slice(0, 8)
  }

  get action(): string {
    const key = `agent.approvalAction.${this.part.toolName}`
    const translated = this.$t(key) as string
    return translated === key ? (this.$t('agent.approvalAction.generic') as string) : translated
  }

  /** Tools that must never run unattended cannot be remembered, so they hide "always allow" */
  get isAlwaysAsk(): boolean {
    return AGENT_ALWAYS_ASK_TOOLS.has(this.part.toolName)
  }

  get headline(): string {
    const mcpName = parseMCPToolName(this.part.toolName)
    const params = {
      topic: escapeHtml(this.input.topic ?? ''),
      connection: escapeHtml(this.connectionName),
      name: escapeHtml(this.input.name ?? ''),
      count: this.input.messages?.length,
      server: escapeHtml(mcpName?.server ?? ''),
      tool: escapeHtml(mcpName?.tool ?? this.part.toolName),
    }
    if (mcpName) {
      return this.$t('agent.approval.mcp', params) as string
    }
    const key = `agent.approval.${this.part.toolName}`
    const translated = this.$t(key, params) as string
    return translated === key
      ? (this.$t('agent.approval.generic', { tool: escapeHtml(this.part.toolName) }) as string)
      : translated
  }

  get meta(): { label: string; value: string }[] {
    if (!PUBLISHED_CONTENT[this.part.toolName]) return []
    const items = [
      { label: this.$t('agent.approvalQos') as string, value: String(this.input.qos ?? 0) },
      { label: this.$t('agent.approvalRetain') as string, value: String(this.input.retain ?? false) },
      { label: this.$t('agent.approvalFormat') as string, value: String(this.input.payloadType ?? 'Plaintext') },
    ]
    // A publish with an interval repeats until it is stopped, which the user must see before allowing it
    if (this.input.intervalSeconds !== undefined) {
      items.push({ label: this.$t('agent.approvalInterval') as string, value: `${this.input.intervalSeconds}s` })
    }
    return items
  }

  get preview() {
    const { toolName } = this.part
    const { payloadType, script } = this.input
    if (PUBLISHED_CONTENT[toolName]) {
      const content = PUBLISHED_CONTENT[toolName](this.input)
      if (typeof content !== 'string') return null
      const isJson = String(payloadType ?? '').toLowerCase() === 'json'
      return renderPreview(content, isJson ? 'json' : '')
    }
    // Inline scripts must be shown in full. A script called by id uses the generic preview below.
    if ((toolName === 'test_script' || toolName === 'save_script') && typeof script === 'string') {
      return renderPreview(script, 'javascript')
    }
    // Only the top-level headline fields are redundant. Mask secrets at every depth.
    const fields = Object.entries(this.input).filter(([key, value]) => !HEADLINE_FIELDS.has(key) && value !== undefined)
    if (!fields.length) return null
    const text = JSON.stringify(
      Object.fromEntries(fields),
      (key, value) => (SECRET_FIELD.test(key) && value ? MASKED : value),
      2,
    )
    return renderPreview(text.length > PREVIEW_LIMIT ? text.slice(0, PREVIEW_LIMIT) + '…' : text, 'json')
  }

  private decide(decision: ApprovalDecision) {
    this.$emit('decide', decision)
  }
}
</script>
