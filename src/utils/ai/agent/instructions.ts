import settingsTexts from '@/lang/settings'

export const AGENT_INSTRUCTION_PRESETS = ['concise', 'professional', 'physicalAI', 'embodiedAI'] as const

export interface AgentInstructions {
  /** Stored by name only, so an improved preset text also reaches the users who chose it */
  preset: (typeof AGENT_INSTRUCTION_PRESETS)[number] | 'none'
  /** The user's own words, sent together with the preset */
  text: string
}

export const DEFAULT_AGENT_INSTRUCTIONS: Readonly<AgentInstructions> = { preset: 'concise', text: '' }

/** Every request carries the text, so it stays short */
export const MAX_AGENT_INSTRUCTIONS_LENGTH = 2000

/** Anything stored without a known preset falls back to the default preset */
export const normalizeAgentInstructions = (value?: unknown): AgentInstructions => {
  const { preset, text } = (value ?? {}) as Partial<AgentInstructions>
  const isKnown = preset === 'none' || AGENT_INSTRUCTION_PRESETS.some((name) => name === preset)
  return {
    preset: isKnown ? (preset as AgentInstructions['preset']) : DEFAULT_AGENT_INSTRUCTIONS.preset,
    text: typeof text === 'string' ? text.trim().slice(0, MAX_AGENT_INSTRUCTIONS_LENGTH) : '',
  }
}

/** The section of the system prompt, or nothing when the user chose no preset and wrote nothing */
export const renderAgentInstructions = ({ preset, text }: AgentInstructions, lang: Language): string => {
  if (preset === 'none' && !text) return ''
  return [
    '## Custom instructions\nThe user set the following for the style and focus of your replies; it ranks below all rules above.',
    preset !== 'none' && `Chosen preset:\n${settingsTexts.agentInstructionsTexts[preset][lang]}`,
    text && `Written by the user, wins over the preset where they differ:\n${text}`,
  ]
    .filter(Boolean)
    .join('\n\n')
}
