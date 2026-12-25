<template>
  <aside class="history">
    <div class="history-topbar">
      <h1 class="history-title">{{ $t('agent.chats') }}</h1>
      <button
        class="history-new"
        type="button"
        :title="$t('agent.newChat')"
        :aria-label="$t('agent.newChat')"
        @click="$emit('new-chat')"
      >
        <i class="iconfont icon-create-new"></i>
      </button>
    </div>
    <agent-conversation-list
      :conversations="conversations"
      :active-id="activeId"
      :running-id="runningId"
      @select="$emit('select', $event)"
      @rename="$emit('rename', $event)"
      @delete="$emit('delete', $event)"
    />
  </aside>
</template>

<script lang="ts">
import { Component, Vue, Prop } from 'vue-property-decorator'
import AgentConversationList from './AgentConversationList.vue'
import type { ConversationLike } from './AgentConversationList.vue'

@Component({ components: { AgentConversationList } })
export default class AgentSidebar extends Vue {
  @Prop({ default: () => [] }) readonly conversations!: ConversationLike[]
  @Prop({ default: null }) readonly activeId!: string | null
  @Prop({ default: null }) readonly runningId!: string | null
}
</script>
