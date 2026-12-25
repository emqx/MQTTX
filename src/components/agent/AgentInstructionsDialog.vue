<template>
  <my-dialog
    class="agent-instructions-dialog"
    :title="$t('settings.agentInstructions')"
    :visible="visible"
    @update:visible="$emit('update:visible', $event)"
    @open="load"
    @confirm="save"
  >
    <el-form label-position="top" size="small" @submit.native.prevent>
      <el-form-item :label="$t('settings.agentInstructionsPreset')">
        <el-select v-model="preset">
          <el-option
            v-for="name in presets"
            :key="name"
            :value="name"
            :label="$t(`settings.agentInstructionsPresets.${name}`)"
          />
        </el-select>
      </el-form-item>
      <el-form-item>
        <el-input
          type="textarea"
          resize="none"
          show-word-limit
          :rows="10"
          :maxlength="maxLength"
          :value="text"
          :placeholder="$t('settings.agentInstructionsPlaceholder')"
          :aria-label="$t('settings.agentInstructions')"
          @input="edit"
        />
      </el-form-item>
    </el-form>
  </my-dialog>
</template>

<script lang="ts">
import { Component, Prop, Vue } from 'vue-property-decorator'
import { Action, Getter } from 'vuex-class'
import MyDialog from '@/components/MyDialog.vue'
import {
  AGENT_INSTRUCTION_PRESETS,
  DEFAULT_AGENT_INSTRUCTIONS,
  MAX_AGENT_INSTRUCTIONS_LENGTH,
  agentInstructionsText,
  type AgentInstructions,
} from '@/utils/ai/agent/instructions'

@Component({ components: { MyDialog } })
export default class AgentInstructionsDialog extends Vue {
  @Prop(Boolean) readonly visible!: boolean

  @Getter('currentLang') private currentLang!: Language
  @Getter('agentInstructions') private saved!: AgentInstructions
  @Action('SET_AGENT_INSTRUCTIONS') private saveInstructions!: (payload: {
    agentInstructions: AgentInstructions
  }) => void

  private readonly presets = [...AGENT_INSTRUCTION_PRESETS, 'custom']
  private readonly maxLength = MAX_AGENT_INSTRUCTIONS_LENGTH
  private preset = DEFAULT_AGENT_INSTRUCTIONS.preset
  /** The user's own text; choosing a preset leaves it alone */
  private ownText = DEFAULT_AGENT_INSTRUCTIONS.text

  get text(): string {
    return this.textOf(this.preset)
  }

  private textOf(preset: AgentInstructions['preset']): string {
    return agentInstructionsText({ preset, text: this.ownText }, this.currentLang)
  }

  private load(): void {
    this.preset = this.saved.preset
    this.ownText = this.saved.text
  }

  /** An edited preset becomes the user's own text, and undoing the edit gives the preset back */
  private edit(value: string): void {
    const unedited = AGENT_INSTRUCTION_PRESETS.find((name) => this.textOf(name) === value)
    this.preset = unedited ?? 'custom'
    this.ownText = unedited ? this.saved.text : value
  }

  private save(): void {
    this.saveInstructions({ agentInstructions: { preset: this.preset, text: this.ownText } })
    this.$emit('update:visible', false)
  }
}
</script>

<style lang="scss" scoped>
.agent-instructions-dialog {
  ::v-deep .el-textarea__inner {
    word-break: break-word;
  }
  // Below the field, so it never covers the text
  ::v-deep .el-textarea .el-input__count {
    right: 0;
    bottom: -32px;
    background: transparent;
  }
}
</style>
