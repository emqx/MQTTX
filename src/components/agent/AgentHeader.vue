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
    <div class="actions">
      <button
        v-if="canExport"
        type="button"
        class="icon-btn"
        :data-tip="$t('agent.exportMarkdown')"
        :aria-label="$t('agent.exportMarkdown')"
        data-test="export-markdown"
        @click="$emit('export')"
      >
        <svg class="header-icon" viewBox="0 0 16 16" aria-hidden="true"><path :d="icons.export" /></svg>
      </button>
      <button
        v-if="mode === 'float'"
        type="button"
        class="icon-btn"
        :data-tip="$t('agent.history')"
        :aria-label="$t('agent.history')"
        @click.stop="$emit('history')"
      >
        <svg class="header-icon" viewBox="0 0 16 16" aria-hidden="true"><path :d="icons.history" /></svg>
      </button>
      <button
        v-if="mode === 'float' || sidebarCollapsed"
        type="button"
        class="icon-btn"
        :data-tip="$t('agent.newChat')"
        :aria-label="$t('agent.newChat')"
        @click="$emit('new-chat')"
      >
        <svg class="header-icon" viewBox="0 0 16 16" aria-hidden="true"><path :d="icons.newChat" /></svg>
      </button>
      <button
        type="button"
        class="icon-btn"
        :data-tip="mode === 'full' ? $t('agent.exitFullScreen') : $t('agent.fullScreen')"
        :aria-label="mode === 'full' ? $t('agent.exitFullScreen') : $t('agent.fullScreen')"
        @click="$emit('toggle-full')"
      >
        <svg class="header-icon" viewBox="0 0 16 16" aria-hidden="true">
          <path :d="mode === 'full' ? icons.exitFullScreen : icons.fullScreen" />
        </svg>
      </button>
      <button
        type="button"
        class="icon-btn"
        :data-tip="$t('agent.close')"
        :aria-label="$t('agent.close')"
        @click="$emit('close')"
      >
        <svg class="header-icon" viewBox="0 0 16 16" aria-hidden="true"><path :d="icons.close" /></svg>
      </button>
    </div>
  </header>
</template>

<script lang="ts">
import { Component, Vue, Prop } from 'vue-property-decorator'

const CIRCLE = 'M14 8A6 6 0 1 1 2 8a6 6 0 0 1 12 0z'
/** Drawn as one set: icon fonts come out bolder on macOS, so next to a drawn icon the lines never match */
const ICONS = {
  export: 'M8 2v8.2M4.6 6.9L8 10.2l3.4-3.3M2.5 13.6h11',
  history: `${CIRCLE}M8 4.7v3.6h2.8`,
  newChat: `${CIRCLE}M8 5.4v5.2M5.4 8h5.2`,
  fullScreen: 'M9.6 2H14v4.4M14 2L9.2 6.8M6.4 14H2V9.6M2 14l4.8-4.8',
  exitFullScreen: 'M13.6 6.8H9.2V2.4M9.2 6.8L14 2M2.4 9.2h4.4v4.4M6.8 9.2L2 14',
  close: 'M3.2 3.2l9.6 9.6M12.8 3.2l-9.6 9.6',
}

@Component
export default class AgentHeader extends Vue {
  @Prop({ default: 'float' }) readonly mode!: 'float' | 'full'
  @Prop({ default: '' }) readonly conversationTitle!: string
  @Prop({ default: false }) readonly sidebarCollapsed!: boolean
  @Prop({ default: false }) readonly canExport!: boolean

  private readonly icons = ICONS
}
</script>
