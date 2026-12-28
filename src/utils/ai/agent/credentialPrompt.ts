import crypto from 'crypto'
import { ipcRenderer } from 'electron'
import { getUrl } from '@/utils/mqttUtils'
import { readProxyCa, validateProxy } from '../../../../cli/src/shared/proxyConfig'
import { readCertificateFile, readCertificates } from './certificateFile'
import {
  blankBrokerFields,
  FormSection,
  proxyAddress,
  readUserField,
  UserFieldName,
  USER_FIELDS,
  USER_FIELD_NAMES,
  usesMqtt5,
} from './connectionFields'
import { hasPrivateWill, hasUserProperties, sendsSecrets } from './tools/helpers'
import type { CredentialRequest } from './tools/types'

export interface CredentialForm {
  values: Record<UserFieldName, any>
  /** Saved passwords that the user wants to clear */
  removed: Partial<Record<UserFieldName, boolean>>
}

/** What the user has to correct: the text key and the tab that shows the field */
interface CredentialProblem {
  section: FormSection
  message: string
}

export interface CredentialPrompt extends CredentialRequest {
  initial: CredentialForm['values']
  /** The tabs with the fields that this connection can use */
  sections: Partial<Record<FormSection, UserFieldName[]>>
  /** Password fields with a saved value, which never reaches the form */
  savedPasswords: UserFieldName[]
  /** The field that gets the focus */
  focus: UserFieldName
  /** Show only this password instead of the whole tab */
  passwordOnly: boolean
  /** Text keys of what the user should know before saving */
  warnings: string[]
  /** The call already changes something, so the form can be saved as it is */
  hasChanges: boolean
  hasSavedCredentials: boolean
  editing: boolean
  name: string
  endpoint: string
  proxy: string
  /** Checks the form and writes it to the draft */
  save(form: CredentialForm): Promise<CredentialProblem | undefined>
}

const checkCertificates = ({ ca, cert, key }: CredentialForm['values']): string => {
  if (Boolean(cert) !== Boolean(key)) return 'agent.credentials.pairRequired'
  try {
    if (ca) readCertificates(readCertificateFile(ca))
    if (!cert) return ''
    const [leaf] = readCertificates(readCertificateFile(cert))
    if (!leaf.checkPrivateKey(crypto.createPrivateKey(readCertificateFile(key)))) {
      return 'agent.credentials.pairRequired'
    }
  } catch {
    return 'agent.credentials.fileError'
  }
  return ''
}

// Only the live panel owns the prompt. The message and approval gate carry no form data.
export const createCredentialPrompt = (
  draft: ConnectionModel,
  changedBroker: boolean,
  options: CredentialRequest,
): CredentialPrompt => {
  const editing = !!draft.id
  const names = USER_FIELD_NAMES.filter((name) => USER_FIELDS[name].requires?.test(draft) ?? true)
  const saved = changedBroker ? { ...draft, ...blankBrokerFields() } : draft

  const initial = {} as CredentialForm['values']
  const savedPasswords: UserFieldName[] = []
  const sections: CredentialPrompt['sections'] = {}
  for (const name of names) {
    const { section, control } = USER_FIELDS[name]
    const value = readUserField(saved, name)
    initial[name] = control === 'password' ? '' : value
    if (control === 'password' && value) savedPasswords.push(name)
    sections[section] = [...(sections[section] ?? []), name]
  }

  // A blank password keeps the saved value without ever putting that value in an input.
  const passwordOf = ({ values, removed }: CredentialForm, name: UserFieldName) => {
    if (removed[name]) return { entered: '', kept: false }
    return { entered: values[name] as string, kept: !values[name] && savedPasswords.includes(name) }
  }

  const focus = options.fields[0] ?? 'username'
  const { resetCredentials, newProxy, previousName, changes } = options

  const saveProxy = async (form: CredentialForm): Promise<CredentialProblem | undefined> => {
    if (!draft.socksProxy) return undefined
    const { type, host, port, encryptedPassword: savedPassword } = draft.socksProxy
    const { proxyUsername: username, proxyCa: ca } = form.values
    const { entered, kept } = passwordOf(form, 'proxyPassword')
    const proxy: MqttProxyConfig = {
      type,
      host,
      port,
      ...(username && { username }),
      ...(kept && { encryptedPassword: savedPassword }),
      ...(ca && { ca }),
    }
    const error = validateProxy(proxy, entered)
    if (error) return { section: 'proxy', message: `connections.${error}` }
    try {
      if (ca && ca !== initial.proxyCa) readProxyCa(ca)
    } catch {
      return { section: 'proxy', message: 'agent.credentials.fileError' }
    }
    if (entered) {
      const encrypted = await ipcRenderer.invoke('proxy:encrypt', entered).catch(() => null)
      if (!encrypted) return { section: 'proxy', message: 'cloud.errors.STORAGE_UNAVAILABLE' }
      proxy.encryptedPassword = encrypted
    }
    draft.socksProxy = proxy
    return undefined
  }

  return Object.freeze({
    ...options,
    initial,
    sections,
    savedPasswords,
    focus,
    passwordOnly: options.fields.length === 1 && savedPasswords.includes(focus),
    warnings: [
      resetCredentials && 'agent.credentials.changedBroker',
      changedBroker && hasUserProperties(draft) && 'agent.credentials.sendsUserProperties',
      changedBroker && hasPrivateWill(draft) && 'agent.credentials.sendsWill',
      newProxy === 'replaced' && 'agent.credentials.changedProxy',
    ].filter((key): key is string => !!key),
    hasChanges: !!(changedBroker || newProxy || previousName || changes),
    hasSavedCredentials: editing && !changedBroker && sendsSecrets(draft),
    editing,
    name: previousName ? `${previousName} → ${draft.name}` : draft.name,
    endpoint: getUrl(draft)
      .split(/[?#]/, 1)[0]
      .replace(/^(\w+:\/\/)[^/]*@/, '$1'),
    proxy: proxyAddress(draft.socksProxy),
    async save(form: CredentialForm): Promise<CredentialProblem | undefined> {
      const { values } = form
      const { entered, kept } = passwordOf(form, 'password')
      if (!usesMqtt5(draft) && (entered || kept) && !values.username) {
        return { section: 'login', message: 'agent.credentials.usernameRequired' }
      }
      const usesScram = usesMqtt5(draft) && draft.properties?.authenticationMethod
      if (usesScram && !(values.username && (entered || kept))) {
        return { section: 'login', message: 'agent.credentials.scramRequired' }
      }
      const { ca, cert, key } = values
      const filesChanged = ca !== initial.ca || cert !== initial.cert || key !== initial.key
      const fileError = filesChanged && checkCertificates(values)
      if (fileError) return { section: 'certificates', message: fileError }
      const proxyProblem = await saveProxy(form)
      if (proxyProblem) return proxyProblem

      for (const name of names) {
        const { section, control, trim } = USER_FIELDS[name]
        // The proxy and the files are saved as a whole
        if (section === 'proxy' || control === 'file') continue
        const password = control === 'password' ? passwordOf(form, name) : undefined
        if (!password?.kept)
          Object.assign(draft, { [name]: password?.entered ?? (trim ? values[name].trim() : values[name]) })
      }
      if (draft.ssl && (filesChanged || changedBroker || !editing)) {
        Object.assign(draft, { ca, cert, key, certType: ca || cert ? 'self' : 'server' })
      }
      return undefined
    },
  })
}
