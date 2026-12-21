<template>
  <agent-step-group
    v-if="block.kind === 'steps'"
    :steps="block.steps"
    :connection-names="connectionNames"
    @view="$emit('view', $event)"
  />
  <div v-else-if="block.kind === 'credentials'" class="credential-status">
    <span class="st" :class="block.state" aria-hidden="true">
      <i v-if="block.state === 'done'" class="el-icon-check"></i>
      <i v-else-if="block.state === 'denied'" class="el-icon-circle-close"></i>
      <i v-else-if="block.state === 'running'" class="el-icon-loading"></i>
      <i v-else class="el-icon-close"></i>
    </span>
    {{ $t('agent.credentialCard.' + block.state) }}
  </div>
  <agent-approval-card
    v-else-if="block.kind === 'approval'"
    :part="block.part"
    :connection-names="connectionNames"
    :pending-count="block.pendingCount || 1"
    @view="$emit('view', $event)"
    @decide="$emit('approve', { toolCallId: block.part.toolCallId, decision: $event })"
  />
  <div v-else-if="block.kind === 'stepLimit'" class="notice">
    <i class="el-icon-video-pause"></i>
    {{ $t('agent.pausedAfterSteps', { n: block.steps }) }}
    <button class="btn" type="button" @click="$emit('continue')">{{ $t('agent.continue') }}</button>
  </div>
  <agent-thinking
    v-else-if="block.kind === 'reasoning'"
    :reasoning="block.part.text"
    :is-streaming="block.streaming"
    :started-at="block.part.startedAt"
    :finished-at="block.part.finishedAt"
  />
  <agent-file-card v-else-if="block.kind === 'file'" :part="block.part" />
  <message-render
    v-else
    :content="block.content"
    :streaming="Boolean(block.streaming)"
    :copy-text="$t('common.copy')"
    :copied-text="$t('common.copied')"
  />
</template>

<script lang="ts">
import { Component, Vue, Prop } from 'vue-property-decorator'
import AgentStepGroup from './AgentStepGroup.vue'
import AgentApprovalCard from './AgentApprovalCard.vue'
import AgentThinking from './AgentThinking.vue'
import AgentFileCard from './AgentFileCard.vue'
import MessageRender from './MessageRender.vue'

@Component({
  components: { AgentStepGroup, AgentApprovalCard, AgentThinking, AgentFileCard, MessageRender },
})
export default class BlockRender extends Vue {
  @Prop({ required: true }) readonly block!: any
  @Prop({ default: () => ({}) }) readonly connectionNames!: Record<string, string>
}
</script>
