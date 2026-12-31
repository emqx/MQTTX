import type { AgentMessage } from '@/types/agent'

/** The suggestion only has to fit the last turns, and a short request costs few tokens */
const RECENT_MESSAGES = 6
const MESSAGE_LIMIT = 1500
/** Anything longer is not a suggestion but an answer or an explanation */
const SUGGESTION_LIMIT = 80

/** The end of the chat as plain text, with the names and states of the tools but not their data */
export const followUpTranscript = (messages: AgentMessage[]): string =>
  messages
    .filter(({ role }) => role === 'user' || role === 'assistant')
    .slice(-RECENT_MESSAGES)
    .map(({ role, content, parts }) => {
      // Null, not missing, in messages read from the database
      const tools = (parts ?? []).flatMap((part) => (part.type === 'tool' ? [`${part.toolName} (${part.state})`] : []))
      return [
        role === 'user' ? '[User]' : '[Agent]',
        ...(tools.length ? [`Tools used: ${tools.join(', ')}`] : []),
        content.slice(-MESSAGE_LIMIT),
      ].join('\n')
    })
    .join('\n\n')

/** The message in the model's answer; empty when it has nothing to suggest */
export const cleanFollowUp = (answer: string): string => {
  // The last line, because some models think aloud before it
  const line = answer.trim().split('\n').pop() ?? ''
  const text = line.trim().replace(/^["'“‘「](.*)["'”’」]$/, '$1')
  return /^none\W*$/i.test(text) || text.length > SUGGESTION_LIMIT ? '' : text
}
