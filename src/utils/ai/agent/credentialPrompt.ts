import { getUrl } from '@/utils/mqttUtils'
import { hasCredentials } from './tools/helpers'
import type { CredentialRequest } from './tools/types'

interface CredentialForm extends SSLPath {
  username: string
  password: string
  removePassword: boolean
  rejectUnauthorized: boolean
  ALPNProtocols: string
}

export interface CredentialPrompt extends CredentialRequest {
  initial: CredentialForm
  hasPassword: boolean
  hasSavedCredentials: boolean
  changedBroker: boolean
  editing: boolean
  name: string
  endpoint: string
  tls: boolean
  mqttVersion: string
  save(form: CredentialForm, filesChanged: boolean): void
}

// Only the live panel owns the prompt. The message and approval gate carry no form data.
export const createCredentialPrompt = (
  draft: ConnectionModel,
  changedBroker: boolean,
  options: CredentialRequest,
): CredentialPrompt => {
  const editing = !!draft.id
  const useFiles = !changedBroker && draft.ssl && draft.certType === 'self'
  const initial = {
    username: changedBroker ? '' : draft.username,
    password: '',
    removePassword: false,
    rejectUnauthorized: changedBroker || draft.rejectUnauthorized !== false,
    ca: useFiles ? draft.ca : '',
    cert: useFiles ? draft.cert : '',
    key: useFiles ? draft.key : '',
    ALPNProtocols: changedBroker ? '' : draft.ALPNProtocols ?? '',
  }
  const hasPassword = !changedBroker && !!draft.password
  return Object.freeze({
    ...options,
    initial,
    hasPassword,
    hasSavedCredentials: editing && !changedBroker && (hasCredentials(draft) || /[?#]/.test(draft.path)),
    changedBroker,
    editing,
    name: options.previousName ? `${options.previousName} → ${draft.name}` : draft.name,
    endpoint: getUrl(draft)
      .split(/[?#]/, 1)[0]
      .replace(/^(\w+:\/\/)[^/]*@/, '$1'),
    tls: draft.ssl,
    mqttVersion: draft.mqttVersion,
    // A blank password keeps the saved value without ever putting that value in an input.
    save(form: CredentialForm, filesChanged: boolean) {
      draft.username = form.username
      if (form.removePassword) draft.password = ''
      else if (!hasPassword || form.password) draft.password = form.password
      if (!draft.ssl) return
      draft.rejectUnauthorized = form.rejectUnauthorized
      draft.ALPNProtocols = form.ALPNProtocols
      if (filesChanged || changedBroker || !editing) {
        const { ca, cert, key } = form
        Object.assign(draft, { ca, cert, key, certType: ca || cert ? 'self' : 'server' })
      }
    },
  })
}
