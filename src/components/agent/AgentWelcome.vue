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
        <span class="s-title">{{ $t(`agent.suggestions.${s.skill}`) }}</span>
        <span class="s-desc">{{ $t(`agent.suggestionDetails.${s.skill}`) }}</span>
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
  /** Sent with the prompt, as if picked from the `/` menu; also names its texts in `agent.suggestions` */
  skill: AgentSkillName
  prompt: string
}

@Component
export default class AgentWelcome extends Vue {
  /** The icon of the Skill, so a suggestion and the `/` menu show the same glyph */
  private readonly skillIcons = SKILL_ICONS

  private suggestions: Suggestion[] = [
    {
      skill: 'zero_emqx',
      prompt: 'Create a free Zero EMQX Cloud broker, connect to it and subscribe to demo/#',
    },
    {
      skill: 'mqttx_diagnostics',
      prompt: 'Find out why my connection fails to connect: check its settings and logs, then suggest a fix',
    },
    {
      skill: 'client_code',
      prompt:
        'Write complete C client code for my current connection: connect, subscribe, publish and reconnect automatically',
    },
  ]

  private message(s: Suggestion): OutgoingMessage {
    return { content: s.prompt, attachments: [], skill: { skill: s.skill } }
  }
}
</script>
