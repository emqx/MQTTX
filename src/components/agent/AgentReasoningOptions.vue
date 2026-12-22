<template>
  <div class="reasoning-options" role="radiogroup">
    <label v-for="level in levels" :key="level">
      <input
        type="radio"
        name="agent-reasoning"
        :value="level"
        :checked="level === current"
        :disabled="disabled"
        @change="$emit('change', level)"
      />
      <span>{{ label(level) }}</span>
    </label>
  </div>
</template>

<script lang="ts">
import { Component, Prop, Vue } from 'vue-property-decorator'
import { getReasoningEfforts } from '@/utils/ai/models'
import { effectiveReasoning, reasoningLabelKey, reasoningLevelsFor, type AgentReasoning } from '@/utils/ai/reasoning'

@Component
export default class AgentReasoningOptions extends Vue {
  @Prop({ required: true }) readonly model!: string
  @Prop({ required: true }) readonly value!: AgentReasoning
  @Prop(Boolean) readonly disabled!: boolean

  get efforts() {
    return getReasoningEfforts(this.model)
  }

  get levels(): AgentReasoning[] {
    return reasoningLevelsFor(this.efforts)
  }

  get current(): AgentReasoning {
    return effectiveReasoning(this.value, this.efforts)
  }

  private label(level: AgentReasoning) {
    return this.$t(reasoningLabelKey(level, this.efforts))
  }
}
</script>

<style lang="scss" scoped>
.reasoning-options {
  display: inline-flex;
  padding: 2px;
  border: 1px solid var(--color-border-default);
  border-radius: 6px;
  background: color-mix(in srgb, var(--color-text-title) 4%, var(--color-bg-primary));

  label {
    position: relative;
  }

  input {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    margin: 0;
    cursor: pointer;
    appearance: none;
    border-radius: 4px;
  }

  span {
    display: block;
    min-width: 32px;
    padding: 0 8px;
    border-radius: 4px;
    font-size: 12px;
    line-height: 22px;
    text-align: center;
    white-space: nowrap;
    color: var(--color-text-default);
  }

  input:enabled:hover + span,
  input:checked + span {
    color: var(--color-main-green);
  }

  input:checked + span {
    background: color-mix(in srgb, var(--color-bg-normal) 90%, var(--color-main-white));
    box-shadow: 0 1px 3px var(--color-shadow-card);
  }

  input:focus-visible {
    outline: 2px solid var(--color-main-green);
  }

  input:disabled {
    cursor: not-allowed;
  }

  input:disabled + span {
    opacity: 0.5;
  }
}
</style>
