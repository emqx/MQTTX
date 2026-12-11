<template>
  <div
    class="agent-code-block"
    :class="{
      'is-terminal': isTerminal,
      'is-wrapped': wrapped,
      'is-collapsed': isCollapsed,
    }"
    data-test="code-block"
  >
    <div class="code-head">
      <div class="code-lang">
        <span v-if="isTerminal" class="code-term-prefix" aria-hidden="true">&gt;_</span>
        <span v-else class="code-lang-dot" aria-hidden="true"></span>
        <span class="code-lang-label">{{ filename || languageLabel }}</span>
        <span v-if="lineCount > 1" class="code-lines">{{ lineCount }}L</span>
      </div>
      <div class="code-actions">
        <button
          v-if="collapsible"
          type="button"
          class="code-btn"
          :title="collapseLabel"
          :aria-label="collapseLabel"
          @click="expanded = !expanded"
        >
          <i :class="expanded ? 'el-icon-arrow-up' : 'el-icon-arrow-down'"></i>
        </button>
        <button
          type="button"
          class="code-btn"
          :class="{ active: wrapped }"
          :title="t('agent.codeBlock.toggleWrap', 'Toggle word wrap')"
          :aria-label="t('agent.codeBlock.toggleWrap', 'Toggle word wrap')"
          :aria-pressed="String(wrapped)"
          @click="wrapped = !wrapped"
        >
          <i class="el-icon-s-fold"></i>
        </button>
        <button
          v-if="showInsert"
          type="button"
          class="code-btn code-btn-text"
          :class="{ done: inserted }"
          :title="t('agent.insertCodeToEditor', 'Insert')"
          :aria-label="t('agent.insertCodeToEditor', 'Insert')"
          data-test="code-insert"
          @click="insertToEditor"
        >
          <i :class="inserted ? 'el-icon-check' : 'el-icon-document-add'"></i>
          <span>{{ insertLabel }}</span>
        </button>
        <button
          type="button"
          class="code-btn code-btn-text"
          :class="{ done: copied }"
          :title="copied ? copiedText : copyText"
          :aria-label="copied ? copiedText : copyText"
          data-test="code-copy"
          @click="copyCode"
        >
          <i :class="copied ? 'el-icon-check' : 'el-icon-document-copy'"></i>
          <span>{{ copied ? copiedText : copyText }}</span>
        </button>
      </div>
    </div>
    <div class="code-body">
      <pre :class="languageClass || 'language-none'"><code :class="languageClass" v-html="highlightedHtml"></code></pre>
      <div v-if="isCollapsed" class="code-fade">
        <button type="button" class="code-expand-btn" @click="expanded = true">
          <i class="el-icon-arrow-down"></i>
          <span>{{ expandLabel }}</span>
        </button>
      </div>
    </div>
  </div>
</template>

<script lang="ts">
import { Component, Vue, Prop } from 'vue-property-decorator'
import { formatLanguageLabel, highlightCode, isTerminalLanguage, normalizeLanguage } from '@/utils/ai/agent/markdown'

const COLLAPSE_THRESHOLD_LINES = 36
const FEEDBACK_RESET_MS = 1800

@Component
export default class AgentCodeBlock extends Vue {
  @Prop({ required: true }) readonly code!: string
  @Prop({ default: '' }) readonly language!: string
  @Prop({ default: '' }) readonly filename!: string
  @Prop({ default: true }) readonly closed!: boolean
  @Prop({ default: true }) readonly showInsert!: boolean
  @Prop({ default: 'Copy' }) readonly copyText!: string
  @Prop({ default: 'Copied' }) readonly copiedText!: string

  private wrapped = false
  private expanded = false
  private copied = false
  private inserted = false
  private timers: Partial<Record<'copied' | 'inserted', number>> = {}

  private t(key: string, fallback: string, params?: Record<string, unknown>): string {
    const translator = (this as any).$t
    if (typeof translator !== 'function') return fallback
    const result = String(translator.call(this, key, params))
    return result === key ? fallback : result
  }

  get languageClass(): string {
    const normalized = normalizeLanguage(this.language)
    return normalized ? `language-${normalized}` : ''
  }

  get languageLabel(): string {
    return formatLanguageLabel(this.language)
  }

  get isTerminal(): boolean {
    return isTerminalLanguage(this.language)
  }

  get lineCount(): number {
    return this.code ? this.code.split('\n').length : 0
  }

  get collapsible(): boolean {
    return this.closed && this.lineCount > COLLAPSE_THRESHOLD_LINES
  }

  get isCollapsed(): boolean {
    return this.collapsible && !this.expanded
  }

  get collapseLabel(): string {
    return this.expanded ? this.t('agent.codeBlock.collapse', 'Collapse') : this.t('agent.codeBlock.expand', 'Expand')
  }

  get insertLabel(): string {
    return this.inserted ? this.t('agent.codeBlock.inserted', 'Inserted') : this.t('agent.insertCodeToEditor', 'Insert')
  }

  get expandLabel(): string {
    return this.t('agent.codeBlock.showAllLines', `Show all ${this.lineCount} lines`, { n: this.lineCount })
  }

  get highlightedHtml(): string {
    return highlightCode(this.code, this.language)
  }

  private flashFlag(flag: 'copied' | 'inserted'): void {
    this[flag] = true
    const existing = this.timers[flag]
    if (existing !== undefined) window.clearTimeout(existing)
    this.timers[flag] = window.setTimeout(() => {
      this[flag] = false
      delete this.timers[flag]
    }, FEEDBACK_RESET_MS)
  }

  private async copyCode(): Promise<void> {
    if (!navigator.clipboard?.writeText) return
    try {
      await navigator.clipboard.writeText(this.code)
      this.flashFlag('copied')
    } catch {
      // Clipboard unavailable
    }
  }

  private insertToEditor(): void {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { ipcRenderer } = require('electron')
      ipcRenderer?.send('insertCodeToEditor', this.code)
    } catch {
      // Outside Electron (e.g. unit tests) rely on the emitted event
    }
    this.$emit('insert', this.code)
    this.flashFlag('inserted')
  }

  beforeDestroy(): void {
    for (const timer of Object.values(this.timers)) {
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }
}
</script>
