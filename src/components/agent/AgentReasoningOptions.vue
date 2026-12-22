<template>
  <el-select
    :key="model"
    class="reasoning-options"
    size="mini"
    v-bind="$attrs"
    :value="current"
    :disabled="disabled"
    @change="$emit('change', $event)"
  >
    <el-option v-for="level in levels" :key="level" :value="level" :label="label(level)" />
  </el-select>
</template>

<script lang="ts">
import { Component, Prop, Vue } from 'vue-property-decorator'
import { getReasoningEfforts } from '@/utils/ai/models'
import { effectiveReasoning, reasoningLabelKey, reasoningLevelsFor, type AgentReasoning } from '@/utils/ai/reasoning'

@Component({ inheritAttrs: false })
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
.reasoning-options ::v-deep .el-input__inner {
  field-sizing: content;
  width: auto;
  min-width: 84px;
}
</style>
