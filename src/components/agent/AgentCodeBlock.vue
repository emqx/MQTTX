<template>
  <div
    class="agent-code-block"
    :class="{
      'is-terminal': isTerminal,
      'is-wrapped': wrapped,
      'is-collapsed': isCollapsed,
      'is-streaming': !closed,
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
          :title="expanded ? t('agent.codeBlock.collapse', 'Collapse') : t('agent.codeBlock.expand', 'Expand')"
          :aria-label="expanded ? t('agent.codeBlock.collapse', 'Collapse') : t('agent.codeBlock.expand', 'Expand')"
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
          <span>{{
            inserted ? t('agent.codeBlock.inserted', 'Inserted') : t('agent.insertCodeToEditor', 'Insert')
          }}</span>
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
      <pre :class="preClass"><code :class="codeClass" v-html="highlightedHtml"></code></pre>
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
  private copyTimer: number | null = null
  private insertTimer: number | null = null

  private t(key: string, fallback: string, params?: Record<string, unknown>): string {
    const translator = (this as any).$t
    if (typeof translator !== 'function') return fallback
    const result = String(translator.call(this, key, params))
    return result === key ? fallback : result
  }

  get normalizedLanguage(): string {
    return normalizeLanguage(this.language)
  }

  get languageLabel(): string {
    return formatLanguageLabel(this.language)
  }

  get isTerminal(): boolean {
    return isTerminalLanguage(this.language)
  }

  get lineCount(): number {
    if (!this.code) return 0
    return this.code.split('\n').length
  }

  get collapsible(): boolean {
    return this.closed && this.lineCount > COLLAPSE_THRESHOLD_LINES
  }

  get isCollapsed(): boolean {
    return this.collapsible && !this.expanded
  }

  get expandLabel(): string {
    const fallback = `Show all ${this.lineCount} lines`
    return this.t('agent.codeBlock.showAllLines', fallback, { n: this.lineCount })
  }

  get preClass(): string {
    return this.normalizedLanguage ? `language-${this.normalizedLanguage}` : 'language-none'
  }

  get codeClass(): string {
    return this.normalizedLanguage ? `language-${this.normalizedLanguage}` : ''
  }

  get highlightedHtml(): string {
    return highlightCode(this.code, this.language)
  }

  private async copyCode(): Promise<void> {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(this.code)
      } else {
        const textarea = document.createElement('textarea')
        textarea.value = this.code
        textarea.style.position = 'fixed'
        textarea.style.opacity = '0'
        document.body.appendChild(textarea)
        textarea.select()
        document.execCommand('copy')
        document.body.removeChild(textarea)
      }
      this.copied = true
      if (this.copyTimer !== null) window.clearTimeout(this.copyTimer)
      this.copyTimer = window.setTimeout(() => {
        this.copied = false
        this.copyTimer = null
      }, 1800)
    } catch {
      this.$emit('copy-failed')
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
    this.inserted = true
    if (this.insertTimer !== null) window.clearTimeout(this.insertTimer)
    this.insertTimer = window.setTimeout(() => {
      this.inserted = false
      this.insertTimer = null
    }, 1800)
  }

  beforeDestroy(): void {
    if (this.copyTimer !== null) window.clearTimeout(this.copyTimer)
    if (this.insertTimer !== null) window.clearTimeout(this.insertTimer)
  }
}
</script>
