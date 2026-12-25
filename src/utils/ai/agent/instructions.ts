import settingsTexts from '@/lang/settings'

export const AGENT_INSTRUCTION_PRESETS = ['concise', 'professional', 'physicalAI', 'embodiedAI'] as const

export type AgentInstructionPreset = (typeof AGENT_INSTRUCTION_PRESETS)[number]

/**
 * What is stored. A preset is stored by name only, so an improved preset text also reaches the users
 * who chose it. A text the user wrote or edited is `custom`.
 */
export interface AgentInstructions {
  preset: AgentInstructionPreset | 'custom'
  /** The user's own text, also kept while a preset is active */
  text: string
}

export const DEFAULT_AGENT_INSTRUCTIONS: Readonly<AgentInstructions> = { preset: 'concise', text: '' }

/** Every request carries the text, so it stays short */
export const MAX_AGENT_INSTRUCTIONS_LENGTH = 2000

/** Anything stored without a known preset falls back to the default preset */
export const normalizeAgentInstructions = (value?: unknown): AgentInstructions => {
  const { preset, text } = (value ?? {}) as Partial<AgentInstructions>
  const isKnown = preset === 'custom' || AGENT_INSTRUCTION_PRESETS.some((name) => name === preset)
  return {
    preset: isKnown ? (preset as AgentInstructions['preset']) : DEFAULT_AGENT_INSTRUCTIONS.preset,
    text: typeof text === 'string' ? text.trim().slice(0, MAX_AGENT_INSTRUCTIONS_LENGTH) : '',
  }
}

/** The text sent to the Agent: the current text of the preset, or the user's own */
export const agentInstructionsText = ({ preset, text }: AgentInstructions, lang: Language): string =>
  preset === 'custom' ? text : settingsTexts.agentInstructionsTexts[preset][lang]

/** The section of the system prompt, or nothing when the user wants no extra instructions */
export const renderAgentInstructions = (instructions: AgentInstructions, lang: Language): string => {
  const text = agentInstructionsText(instructions, lang)
  return text
    ? `## Custom instructions\nThe user wrote or chose the following instructions for the style and focus of your replies; they rank below all rules above.\n\n${text}`
    : ''
}
