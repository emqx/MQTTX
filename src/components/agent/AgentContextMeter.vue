<template>
  <el-popover
    v-if="tokens > 0"
    v-model="visible"
    class="context-meter-wrap"
    placement="top-end"
    trigger="hover"
    :open-delay="180"
    :close-delay="160"
    popper-class="agent-context-popover"
  >
    <div class="ctx-card" data-test="context-card">
      <div class="ctx-card-head">
        <div class="ctx-card-title">
          <span class="ctx-card-pct">{{ percent }}%</span>
          <span v-if="estimated" class="ctx-card-badge">{{ $t('agent.contextCard.estimated') }}</span>
        </div>
        <span class="ctx-card-total">{{ formattedTotal }}</span>
      </div>
      <div class="ctx-progress">
        <div
          class="ctx-progress-bar"
          :class="{ 'is-warn': percent >= compactPercent, 'is-danger': percent >= 85 }"
          :style="{ width: `${percent}%` }"
        ></div>
        <span
          class="ctx-progress-mark"
          :style="{ left: `${compactPercent}%` }"
          :title="$t('agent.contextAutoCompact', { percent: compactPercent })"
        ></span>
      </div>
      <div v-if="breakdownRows.length" class="ctx-breakdown">
        <div v-for="row in breakdownRows" :key="row.key" class="ctx-row">
          <span class="ctx-row-label">{{ $t(row.labelKey) }}</span>
          <span class="ctx-row-value">{{ row.value }}</span>
        </div>
      </div>
      <div class="ctx-card-foot">
        <span class="ctx-foot-hint">{{ $t('agent.contextAutoCompact', { percent: compactPercent }) }}</span>
        <button
          v-if="canCompact"
          type="button"
          class="ctx-compact-btn"
          :disabled="compacting || busy"
          data-test="compact-now"
          @click="compactNow"
        >
          <i v-if="compacting" class="el-icon-loading"></i>
          <span>{{ $t('agent.contextCard.compactNow') }}</span>
        </button>
      </div>
    </div>

    <button
      slot="reference"
      type="button"
      class="context-meter"
      :aria-label="contextUsageText"
      data-test="context-meter"
    >
      <svg class="context-ring" width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
        <circle class="ring-track" cx="7" cy="7" r="5.5"></circle>
        <circle
          class="ring-value"
          :class="{ 'ring-warn': percent >= compactPercent, 'ring-danger': percent >= 85 }"
          cx="7"
          cy="7"
          r="5.5"
          :stroke-dasharray="ringDash"
        ></circle>
      </svg>
      <span class="context-percent">{{ percent }}%</span>
    </button>
  </el-popover>
</template>

<script lang="ts">
import { Component, Vue, Prop } from 'vue-property-decorator'
import type { AgentContextUsage } from '@/types/agent'
import { COMPACT_THRESHOLD, contextPercent, formatTokens } from '@/utils/ai/agent/contextBudget'

const COMPACT_PERCENT = Math.round(COMPACT_THRESHOLD * 100)
const RING_LENGTH = 2 * Math.PI * 5.5

interface BreakdownRow {
  key: string
  labelKey: string
  value: string
}

@Component
export default class AgentContextMeter extends Vue {
  @Prop({ default: 0 }) readonly tokens!: number
  @Prop({ default: 0 }) readonly window!: number
  @Prop({ default: true }) readonly estimated!: boolean
  @Prop({ default: null, type: Object }) readonly usage!: AgentContextUsage | null
  @Prop({ default: false }) readonly canCompact!: boolean
  @Prop({ default: false }) readonly compacting!: boolean
  @Prop({ default: false }) readonly busy!: boolean

  private readonly compactPercent = COMPACT_PERCENT
  private visible = false

  get percent(): number {
    return contextPercent(this.tokens, this.window)
  }

  get ringDash(): string {
    return `${(this.percent / 100) * RING_LENGTH} ${RING_LENGTH}`
  }

  get formattedTotal(): string {
    const approx = this.estimated ? (this.$t('agent.contextApprox') as string) : ''
    return `${approx}${formatTokens(this.tokens)} / ${formatTokens(this.window)}`
  }

  get contextUsageText(): string {
    const approx = this.estimated ? (this.$t('agent.contextApprox') as string) : ''
    return this.$t('agent.contextUsage', {
      used: `${approx}${formatTokens(this.tokens)}`,
      total: formatTokens(this.window),
      percent: this.percent,
    }) as string
  }

  get breakdownRows(): BreakdownRow[] {
    if (!this.usage || this.estimated) return []
    const rows: BreakdownRow[] = []
    if (typeof this.usage.inputTokens === 'number') {
      rows.push({
        key: 'input',
        labelKey: 'agent.contextCard.input',
        value: formatTokens(this.usage.inputTokens),
      })
    }
    if (typeof this.usage.outputTokens === 'number') {
      rows.push({
        key: 'output',
        labelKey: 'agent.contextCard.output',
        value: formatTokens(this.usage.outputTokens),
      })
    }
    if (typeof this.usage.reasoningTokens === 'number' && this.usage.reasoningTokens > 0) {
      rows.push({
        key: 'reasoning',
        labelKey: 'agent.contextCard.reasoning',
        value: formatTokens(this.usage.reasoningTokens),
      })
    }
    if (typeof this.usage.cachedInputTokens === 'number' && this.usage.cachedInputTokens > 0) {
      rows.push({
        key: 'cached',
        labelKey: 'agent.contextCard.cached',
        value: formatTokens(this.usage.cachedInputTokens),
      })
    }
    return rows
  }

  private compactNow(): void {
    this.visible = false
    this.$emit('compact-now')
  }
}
</script>
