<template>
  <div class="reasoning-slider" :style="{ '--count': levels.length }">
    <span
      v-for="(level, index) in levels"
      :key="level"
      :class="{ filled: index <= position, selected: index === position }"
      aria-hidden="true"
      v-text="label(level)"
    ></span>
    <input
      id="agent-reasoning"
      type="range"
      min="0"
      :max="levels.length - 1"
      :value="position"
      :aria-valuetext="label(levels[position])"
      :disabled="disabled"
      @input="preview = levels[$event.target.value]"
      @change="select(levels[$event.target.value])"
      @blur="preview = null"
    />
  </div>
</template>

<script lang="ts">
import { Component, Prop, Vue } from 'vue-property-decorator'
import { getReasoningEfforts } from '@/utils/ai/models'
import { effectiveReasoning, reasoningLabelKey, reasoningLevelsFor, type AgentReasoning } from '@/utils/ai/reasoning'

@Component
export default class AgentReasoningSlider extends Vue {
  @Prop({ required: true }) readonly model!: string
  @Prop({ required: true }) readonly value!: AgentReasoning
  @Prop(Boolean) readonly disabled!: boolean

  private preview: AgentReasoning | null = null

  get efforts() {
    return getReasoningEfforts(this.model)
  }

  get levels(): AgentReasoning[] {
    return reasoningLevelsFor(this.efforts)
  }

  get position(): number {
    return this.levels.indexOf(effectiveReasoning(this.preview ?? this.value, this.efforts))
  }

  private label(level: AgentReasoning) {
    return this.$t(reasoningLabelKey(level, this.efforts))
  }

  private select(level: AgentReasoning) {
    this.preview = null
    this.$emit('change', level)
  }
}
</script>

<style lang="scss" scoped>
.reasoning-slider {
  isolation: isolate;
  position: relative;
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: 1fr;
  text-align: center;
  font-size: 12px;

  span {
    position: relative;
    min-width: 36px;
    padding: 0 4px;
    white-space: nowrap;
  }

  span::before {
    content: '';
    display: block;
    width: 6px;
    height: 6px;
    margin: 5px auto 6px;
    border-radius: 50%;
    background: var(--color-text-light);
  }

  span + span::after {
    content: '';
    position: absolute;
    top: 7px;
    right: 50%;
    width: 100%;
    height: 2px;
    background: color-mix(in srgb, var(--color-text-light) 35%, var(--color-border-default));
    z-index: -1;
  }

  .filled::before,
  .filled::after {
    background: var(--color-main-green);
  }

  .selected {
    color: var(--color-main-green);
    -webkit-text-stroke: 0.3px;
  }

  .selected::before {
    box-shadow: 0 0 0 2px var(--color-bg-normal), 0 0 0 4px var(--color-main-green);
  }

  // Match the native thumb to one column so that clicking a label selects its stop.
  input {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    margin: 0;
    appearance: none;
    opacity: 0;
    cursor: pointer;
  }

  input::-webkit-slider-thumb {
    appearance: none;
    width: calc(100% / var(--count));
    height: 100%;
  }

  &:has(:focus-visible) {
    outline: 2px solid var(--color-main-green);
    outline-offset: 3px;
    border-radius: 4px;
  }

  &:has(:disabled) {
    opacity: 0.5;
    input {
      cursor: not-allowed;
    }
  }
}
</style>
