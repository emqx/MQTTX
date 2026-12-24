<template>
  <div class="welcome">
    <div class="suggestions">
      <button
        v-for="s in suggestions"
        :key="s.skill"
        type="button"
        class="suggestion"
        @click="$emit('suggest', message(s))"
      >
        <span class="s-head">
          <i class="s-ico" :class="skillIcons[s.skill]"></i>
          <span class="s-try">{{ $t('agent.trySuggestion') }}</span>
        </span>
        <span class="s-title">{{ $t(`agent.suggestions.${s.key}`) }}</span>
        <span class="s-desc">{{ $t(`agent.suggestionDetails.${s.key}`) }}</span>
      </button>
    </div>
    <div class="composer-hint">{{ $t('agent.disclaimer') }}</div>
  </div>
</template>

<script lang="ts">
import { Component, Vue } from 'vue-property-decorator'
import type { OutgoingMessage } from '@/utils/ai/agent/attachments'
import { AgentSkillName, SKILL_ICONS } from '@/utils/ai/agent/skills'

interface Suggestion {
  /** Its texts in `agent.suggestions` and `agent.suggestionDetails` */
  key: string
  prompt: string
  /** Sent with the Skill attached, as if picked from the `/` menu */
  skill: AgentSkillName
}

@Component
export default class AgentWelcome extends Vue {
  /** The icon of the Skill, so a suggestion and the `/` menu show the same glyph */
  private readonly skillIcons = SKILL_ICONS

  private suggestions: Suggestion[] = [
    {
      key: 'zeroEmqx',
      prompt: 'Create a free Zero EMQX Cloud broker, connect to it and subscribe to demo/#',
      skill: 'zero_emqx',
    },
    {
      key: 'cli',
      prompt: 'Give me the MQTTX CLI command to subscribe with my current connection',
      skill: 'mqttx_cli',
    },
    {
      key: 'diagnose',
      prompt: 'Find out why my connection fails to connect',
      skill: 'mqttx_diagnostics',
    },
    {
      key: 'clientCode',
      prompt: 'Write Python client code for my current connection',
      skill: 'client_code',
    },
  ]

  private message(s: Suggestion): OutgoingMessage {
    return { content: s.prompt, attachments: [], skill: { skill: s.skill } }
  }
}
</script>
