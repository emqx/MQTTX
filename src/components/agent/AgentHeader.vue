<template>
  <header class="agent-header">
    <div class="title">
      <button
        v-if="mode === 'full'"
        type="button"
        class="icon-btn"
        :data-tip="sidebarCollapsed ? $t('agent.showSidebar') : $t('agent.hideSidebar')"
        :aria-label="sidebarCollapsed ? $t('agent.showSidebar') : $t('agent.hideSidebar')"
        @click="$emit('toggle-sidebar')"
      >
        <i :class="sidebarCollapsed ? 'iconfont icon-show-connections' : 'iconfont icon-hide-connections'"></i>
      </button>
      <strong>MQTTX Agent</strong>
      <span
        v-if="mode === 'full' && conversationTitle"
        class="conv-title"
        :title="conversationTitle"
        @dblclick="$emit('rename')"
        >{{ conversationTitle }}</span
      >
    </div>
    <div class="actions" :class="{ 'history-open': historyOpen }">
      <button
        v-if="canExport"
        type="button"
        class="icon-btn"
        :data-tip="$t('agent.exportMarkdown')"
        :aria-label="$t('agent.exportMarkdown')"
        data-test="export-markdown"
        @click="$emit('export')"
      >
        <i class="el-icon-download"></i>
      </button>
      <!-- A mouse click leaves the focus where it was, so no focus ring appears on the button and Esc still works -->
      <el-popover
        v-if="mode === 'float'"
        ref="history"
        :value="historyOpen"
        trigger="manual"
        placement="bottom-end"
        transition="el-zoom-in-top"
        popper-class="history-popover"
        :append-to-body="false"
        @mousedown.native.prevent
        @after-leave="historyRendered = false"
      >
        <agent-conversation-list
          v-if="historyRendered"
          ref="historyList"
          :conversations="conversations"
          :active-id="activeId"
          :running-id="runningId"
          @select="selectConversation"
          @rename="$emit('rename-conversation', $event)"
          @delete="$emit('delete-conversation', $event)"
        />
        <button
          slot="reference"
          type="button"
          class="icon-btn"
          :data-tip="$t('agent.history')"
          :aria-label="$t('agent.history')"
          :aria-expanded="String(historyOpen)"
          data-test="history"
          @click="setHistoryOpen(!historyOpen)"
        >
          <i class="el-icon-time"></i>
        </button>
      </el-popover>
      <button
        v-if="mode === 'float' || sidebarCollapsed"
        type="button"
        class="icon-btn"
        :data-tip="$t('agent.newChat')"
        :aria-label="$t('agent.newChat')"
        @click="$emit('new-chat')"
      >
        <i class="el-icon-circle-plus-outline"></i>
      </button>
      <button
        type="button"
        class="icon-btn"
        :data-tip="mode === 'full' ? $t('agent.exitFullScreen') : $t('agent.fullScreen')"
        :aria-label="mode === 'full' ? $t('agent.exitFullScreen') : $t('agent.fullScreen')"
        @click="$emit('toggle-full')"
      >
        <!-- Element has no exit icon, so both are drawn: corners pointing out to enter, in to exit -->
        <svg class="full-screen-icon" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <path
            :d="
              mode === 'full'
                ? 'M5.5 1.5v4h-4M10.5 1.5v4h4M10.5 14.5v-4h4M5.5 14.5v-4h-4'
                : 'M1.5 5.5v-4h4M14.5 5.5v-4h-4M14.5 10.5v4h-4M1.5 10.5v4h4'
            "
            fill="none"
            stroke="currentColor"
            stroke-width="1.6"
          />
        </svg>
      </button>
      <button
        type="button"
        class="icon-btn"
        :data-tip="$t('agent.close')"
        :aria-label="$t('agent.close')"
        @click="$emit('close')"
      >
        <i class="el-icon-close"></i>
      </button>
    </div>
  </header>
</template>

<script lang="ts">
import { Component, Vue, Prop, Watch } from 'vue-property-decorator'
import AgentConversationList from './AgentConversationList.vue'
import type { ConversationLike } from './AgentConversationList.vue'

@Component({ components: { AgentConversationList } })
export default class AgentHeader extends Vue {
  @Prop({ default: 'float' }) readonly mode!: 'float' | 'full'
  @Prop({ default: '' }) readonly conversationTitle!: string
  @Prop({ default: false }) readonly sidebarCollapsed!: boolean
  @Prop({ default: false }) readonly canExport!: boolean
  @Prop({ default: false }) readonly historyOpen!: boolean
  @Prop({ default: () => [] }) readonly conversations!: ConversationLike[]
  @Prop({ default: null }) readonly activeId!: string | null
  @Prop({ default: null }) readonly runningId!: string | null

  /** Stays true until the closing animation ends, so the list does not vanish before its popover */
  private historyRendered = false

  private setHistoryOpen(open: boolean) {
    this.$emit('update:historyOpen', open)
  }

  private selectConversation(id: string) {
    this.setHistoryOpen(false)
    this.$emit('select', id)
  }

  @Watch('historyOpen')
  private onHistoryOpenChange(open: boolean) {
    this.stopHistoryListeners()
    if (!open) return
    this.historyRendered = true
    document.addEventListener('click', this.onDocumentClick)
    // Captured, so Esc closes the list before the panel handles it and closes the whole window
    document.addEventListener('keydown', this.onDocumentKeydown, true)
  }

  private stopHistoryListeners() {
    document.removeEventListener('click', this.onDocumentClick)
    document.removeEventListener('keydown', this.onDocumentKeydown, true)
  }

  /** The rename and delete dialogs belong to the list: using them keeps it open, and Esc closes only them */
  private isInDialog(event: Event): boolean {
    return !!(event.target as HTMLElement).closest?.('.el-message-box__wrapper')
  }

  private onDocumentClick(event: MouseEvent) {
    const history = (this.$refs.history as Vue | undefined)?.$el
    if (history?.contains(event.target as Node) || this.isInDialog(event)) return
    this.setHistoryOpen(false)
  }

  private onDocumentKeydown(event: KeyboardEvent) {
    if (event.key !== 'Escape' || this.isInDialog(event)) return
    event.stopPropagation()
    if (!(this.$refs.historyList as AgentConversationList | undefined)?.closeMenu()) this.setHistoryOpen(false)
  }

  beforeDestroy() {
    this.stopHistoryListeners()
  }
}
</script>
