<template>
  <div
    v-if="state === 'awaiting-credentials'"
    class="approval"
    role="group"
    :aria-label="$t('agent.credentialCard.waiting')"
    @keydown.esc.stop.prevent="$emit('action', 'cancel')"
  >
    <div class="approval-head">
      <i class="dot" aria-hidden="true"></i>
      <strong class="text">{{ $t('agent.credentialCard.waiting') }}</strong>
    </div>
    <div>
      <code dir="ltr">{{ endpoint }}</code>
    </div>
    <div class="approval-meta">
      <span><i class="el-icon-lock" aria-hidden="true"></i> {{ $t('agent.credentialCard.private') }}</span>
    </div>
    <div class="approval-actions">
      <button type="button" class="btn text" @click="$emit('action', 'cancel')">{{ $t('common.cancel') }}</button>
      <button type="button" class="btn primary" @click="$emit('action', 'open')">
        {{ $t('agent.credentialCard.open') }}
      </button>
    </div>
  </div>
  <div v-else class="credential-status">
    <span class="st" :class="state" aria-hidden="true">
      <i v-if="state === 'done'" class="el-icon-check"></i>
      <i v-else-if="state === 'denied'" class="el-icon-circle-close"></i>
      <i v-else-if="state === 'running'" class="el-icon-loading"></i>
      <i v-else class="el-icon-close"></i>
    </span>
    {{ $t('agent.credentialCard.' + state) }}
  </div>
</template>

<script lang="ts">
import { Component, Prop, Vue } from 'vue-property-decorator'
import type { AgentToolState } from '@/types/agent'

@Component
export default class AgentCredentialCard extends Vue {
  @Prop({ required: true }) readonly state!: AgentToolState
  @Prop({ default: '' }) readonly endpoint!: string
}
</script>
