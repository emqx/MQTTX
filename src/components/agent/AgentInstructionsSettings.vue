<template>
  <div>
    <el-row class="settings-item" type="flex" justify="space-between" align="middle">
      <el-col :span="18">
        <label>{{ $t('settings.agentReplyPreset') }}</label>
        <el-tooltip
          placement="top"
          :effect="currentTheme !== 'light' ? 'light' : 'dark'"
          :open-delay="500"
          :content="$t('settings.agentReplyPresetDesc')"
        >
          <a href="javascript:;" class="icon-oper"><i class="el-icon-warning-outline"></i></a>
        </el-tooltip>
      </el-col>
      <el-col :span="6">
        <el-select
          class="settings-options"
          size="mini"
          :value="agentInstructions.preset"
          :disabled="disabled"
          @change="save({ preset: $event })"
        >
          <el-option
            v-for="name in presets"
            :key="name"
            :value="name"
            :label="$t(`settings.agentReplyPresets.${name}`)"
          >
            <span class="preset">
              {{ $t(`settings.agentReplyPresets.${name}`) }}
              <span class="preset-hint">{{ $t(`settings.agentReplyPresetHints.${name}`) }}</span>
            </span>
          </el-option>
        </el-select>
      </el-col>
    </el-row>
    <el-divider></el-divider>

    <div class="settings-item">
      <label for="agent-instructions">{{ $t('settings.agentInstructions') }}</label>
      <el-tooltip
        placement="top"
        :effect="currentTheme !== 'light' ? 'light' : 'dark'"
        :open-delay="500"
        :content="$t('settings.agentInstructionsDesc')"
      >
        <a href="javascript:;" class="icon-oper"><i class="el-icon-warning-outline"></i></a>
      </el-tooltip>
      <el-input
        id="agent-instructions"
        v-model="text"
        class="instructions"
        type="textarea"
        resize="none"
        show-word-limit
        :autosize="{ minRows: 3, maxRows: 10 }"
        :maxlength="maxLength"
        :placeholder="$t('settings.agentInstructionsPlaceholder')"
        :disabled="disabled"
        @change="saveText"
      />
    </div>
    <el-divider></el-divider>
  </div>
</template>

<script lang="ts">
import { Component, Prop, Vue } from 'vue-property-decorator'
import { Action, Getter } from 'vuex-class'
import {
  AGENT_INSTRUCTION_PRESETS,
  MAX_AGENT_INSTRUCTIONS_LENGTH,
  type AgentInstructions,
} from '@/utils/ai/agent/instructions'

/** The two rows of the settings page for the preset and the user's own instructions */
@Component
export default class AgentInstructionsSettings extends Vue {
  @Prop(Boolean) readonly disabled!: boolean

  @Getter('currentTheme') private currentTheme!: Theme
  @Getter('agentInstructions') private agentInstructions!: AgentInstructions
  @Action('SET_AGENT_INSTRUCTIONS') private saveInstructions!: (payload: {
    agentInstructions: AgentInstructions
  }) => void

  private readonly presets = AGENT_INSTRUCTION_PRESETS
  private readonly maxLength = MAX_AGENT_INSTRUCTIONS_LENGTH
  private text = ''

  private save(change: Partial<AgentInstructions>): void {
    this.saveInstructions({ agentInstructions: { ...this.agentInstructions, ...change } })
  }

  /** The store keeps the text without the spaces around it */
  private saveText(): void {
    if (this.text.trim() !== this.agentInstructions.text) this.save({ text: this.text })
  }

  private created(): void {
    this.text = this.agentInstructions.text
  }

  /** A shortcut can leave the page while the field still has the focus */
  private beforeDestroy(): void {
    this.saveText()
  }
}
</script>

<style lang="scss" scoped>
.preset {
  display: flex;
  justify-content: space-between;
  gap: 24px;
}
.preset-hint {
  color: var(--color-text-light);
  font-size: 12px;
  font-weight: normal;
}
.instructions {
  margin: 10px 0 20px;
  ::v-deep .el-textarea__inner {
    padding: 8px 12px;
    word-break: break-word;
  }
  // Below the field, so it never covers the text
  ::v-deep .el-input__count {
    right: 0;
    bottom: -24px;
    background: transparent;
  }
}
</style>
