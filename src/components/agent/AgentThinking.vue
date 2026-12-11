<template>
  <div v-if="reasoning" class="reasoning" :class="{ 'is-open': isOpen, 'is-streaming': isStreaming }">
    <button
      type="button"
      class="reasoning-trigger"
      :aria-expanded="String(isOpen)"
      data-test="reasoning-trigger"
      @click="toggle"
    >
      <span class="reasoning-icon" aria-hidden="true">
        <i :class="isStreaming ? 'el-icon-loading' : 'el-icon-cpu'"></i>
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
import { renderSafeMarkdown } from '@/utils/ai/agent/markdown'

/** Matches Shadcn AI Elements Reasoning: pause briefly after thinking finishes before auto-collapsing */
export const REASONING_AUTO_CLOSE_DELAY = 1000

@Component
export default class AgentThinking extends Vue {
  @Prop({ default: '' }) readonly reasoning!: string
  @Prop({ default: false }) readonly isStreaming!: boolean
  // Times recorded on the reasoning part while it streamed; legacy reasoning has none
  @Prop({ default: null }) readonly startedAt!: number | null
  @Prop({ default: null }) readonly finishedAt!: number | null

  private isOpen = false
  /** Defers Markdown rendering of historical reasoning blocks until first expanded */
  private hasOpened = false
  private userToggled = false
  private hasAutoClosed = false
  private hasEverStreamed = false
  private stickToBottom = true
  private now = Date.now()
  private closeTimer: number | null = null
  private tickTimer: number | null = null

  created() {
    this.isOpen = this.isStreaming
    this.hasOpened = this.isStreaming
    if (this.isStreaming) {
      this.hasEverStreamed = true
      this.startTick()
    }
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
    this.clearCloseTimer()
    this.userToggled = true
    this.isOpen = !this.isOpen
    if (this.isOpen) this.hasOpened = true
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

  private clearCloseTimer(): void {
    if (this.closeTimer !== null) {
      window.clearTimeout(this.closeTimer)
      this.closeTimer = null
    }
  }

  @Watch('isStreaming')
  onStreamingChange(streaming: boolean): void {
    if (streaming) {
      this.hasEverStreamed = true
      this.hasAutoClosed = false
      this.clearCloseTimer()
      this.startTick()
      if (!this.userToggled) {
        this.isOpen = true
        this.hasOpened = true
      }
      return
    }
    this.stopTick()
    if (this.hasEverStreamed && !this.userToggled && this.isOpen && !this.hasAutoClosed) {
      this.clearCloseTimer()
      this.closeTimer = window.setTimeout(() => {
        this.isOpen = false
        this.hasAutoClosed = true
        this.closeTimer = null
      }, REASONING_AUTO_CLOSE_DELAY)
    }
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
    this.clearCloseTimer()
    this.stopTick()
  }
}
</script>
