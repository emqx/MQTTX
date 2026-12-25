<template>
  <div v-if="reasoning" class="reasoning" :class="{ 'is-open': isOpen }">
    <button
      type="button"
      class="reasoning-trigger"
      :aria-expanded="String(isOpen)"
      data-test="reasoning-trigger"
      @click="toggle"
    >
      <span v-if="isStreaming" class="reasoning-icon" aria-hidden="true">
        <i class="el-icon-loading"></i>
      </span>
      <span class="reasoning-label" :class="{ shimmer: isStreaming }">{{ triggerLabel }}</span>
      <i class="reasoning-chev el-icon-arrow-right" aria-hidden="true"></i>
    </button>
    <div class="reasoning-collapse">
      <div class="reasoning-collapse-inner">
        <div
          v-if="hasOpened"
          ref="body"
          class="reasoning-body"
          @scroll.passive="onBodyScroll"
          v-html="renderedReasoning"
        ></div>
      </div>
    </div>
  </div>
  <div v-else class="thinking">
    <span class="thinking-pulse" aria-hidden="true"></span>
    <span class="shimmer">{{ t('agent.thinking', 'Thinking...') }}</span>
  </div>
</template>

<script lang="ts">
import { Component, Vue, Prop, Watch } from 'vue-property-decorator'
import { Getter } from 'vuex-class'
import { renderSafeMarkdown } from '@/utils/ai/agent/markdown'

@Component
export default class AgentThinking extends Vue {
  @Prop({ default: '' }) readonly reasoning!: string
  @Prop({ default: false }) readonly isStreaming!: boolean
  // Times recorded on the reasoning part while it streamed; legacy reasoning has none
  @Prop({ default: null }) readonly startedAt!: number | null
  @Prop({ default: null }) readonly finishedAt!: number | null

  @Getter('agentThinkingDisplay') private display?: App['agentThinkingDisplay']

  /** What the user chose for this block, which wins over the setting */
  private toggled: boolean | null = null
  /** The Markdown of a block is not rendered before it is first open */
  private hasOpened = false
  private stickToBottom = true
  private now = Date.now()
  private tickTimer: number | null = null

  get isOpen(): boolean {
    return this.toggled ?? this.display === 'verbose'
  }

  @Watch('isOpen', { immediate: true })
  onOpenChange(isOpen: boolean): void {
    if (isOpen) this.hasOpened = true
  }

  private t(key: string, fallback: string, params?: Record<string, unknown>): string {
    const translator = (this as any).$t
    if (typeof translator !== 'function') return fallback
    const result = String(translator.call(this, key, params))
    return result === key ? fallback : result
  }

  get hasDuration(): boolean {
    return typeof this.startedAt === 'number' && typeof this.finishedAt === 'number'
  }

  get durationSeconds(): number {
    if (!this.hasDuration) return 0
    return Math.max(1, Math.round((this.finishedAt! - this.startedAt!) / 1000))
  }

  get liveElapsedSeconds(): number {
    if (!this.isStreaming || typeof this.startedAt !== 'number') return 0
    return Math.max(0, Math.floor((this.now - this.startedAt) / 1000))
  }

  get triggerLabel(): string {
    if (this.isStreaming) {
      const base = this.t('agent.thinking', 'Thinking...')
      return this.liveElapsedSeconds > 0 ? `${base} ${this.liveElapsedSeconds}s` : base
    }
    if (this.hasDuration) {
      return this.t('agent.thoughtFor', `Thought for ${this.durationSeconds}s`, { s: this.durationSeconds })
    }
    return this.t('agent.thought', 'Thought')
  }

  get renderedReasoning(): string {
    return this.hasOpened ? renderSafeMarkdown(this.reasoning, this.isStreaming) : ''
  }

  private toggle(): void {
    this.toggled = !this.isOpen
  }

  private startTick(): void {
    if (this.tickTimer !== null) return
    this.now = Date.now()
    this.tickTimer = window.setInterval(() => {
      this.now = Date.now()
    }, 1000)
  }

  private stopTick(): void {
    if (this.tickTimer !== null) {
      window.clearInterval(this.tickTimer)
      this.tickTimer = null
    }
  }

  @Watch('isStreaming', { immediate: true })
  onStreamingChange(streaming: boolean): void {
    if (streaming) this.startTick()
    else this.stopTick()
  }

  @Watch('reasoning')
  onReasoningChange(): void {
    if (!this.isStreaming || !this.stickToBottom) return
    this.$nextTick(() => this.scrollToLatest())
  }

  private onBodyScroll(): void {
    const body = this.$refs.body as HTMLElement | undefined
    if (!body) return
    this.stickToBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 24
  }

  /** Follow the latest thinking unless the user scrolled up inside the block */
  private scrollToLatest(): void {
    const body = this.$refs.body as HTMLElement | undefined
    if (!body) return
    body.scrollTop = body.scrollHeight
  }

  beforeDestroy(): void {
    this.stopTick()
  }
}
</script>
