import crypto from 'crypto'
import { ipcRenderer } from 'electron'
import { getUrl } from '@/utils/mqttUtils'
import { readProxyCa, validateProxy } from '../../../../cli/src/shared/proxyConfig'
import { readCertificateFile, readCertificates } from './certificateFile'
import {
  FORM_SECTIONS,
  FormSection,
  proxyAddress,
  readUserField,
  UserFieldName,
  USER_FIELDS,
  USER_FIELD_NAMES,
} from './connectionFields'
import { hasCredentials } from './tools/helpers'
import type { CredentialRequest } from './tools/types'

export interface CredentialForm {
  values: Record<UserFieldName, any>
  /** Saved passwords that the user wants to clear */
  removed: Partial<Record<UserFieldName, boolean>>
}

/** What the user has to correct: the text key and the tab that shows the field */
export interface CredentialProblem {
  section: FormSection
  message: string
}

export interface CredentialPrompt extends CredentialRequest {
  initial: CredentialForm['values']
  /** The tabs with the fields that this connection can use */
  sections: Partial<Record<FormSection, UserFieldName[]>>
  /** Password fields with a saved value, which never reaches the form */
  savedPasswords: UserFieldName[]
  /** Show only this password instead of the whole tab */
  onlyPassword?: UserFieldName
  hasSavedCredentials: boolean
  changedBroker: boolean
  editing: boolean
  name: string
  endpoint: string
  proxy: string
  tls: boolean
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

const isReadableProxyCa = (path: string): boolean => {
  try {
    readProxyCa(path)
    return true
  } catch {
    return false
  }
}

// Only the live panel owns the prompt. The message and approval gate carry no form data.
export const createCredentialPrompt = (
  draft: ConnectionModel,
  changedBroker: boolean,
  options: CredentialRequest,
): CredentialPrompt => {
  const editing = !!draft.id
  const names = USER_FIELD_NAMES.filter((name) => USER_FIELDS[name].requires?.test(draft) ?? true)
  const isKept = (name: UserFieldName) => !changedBroker || USER_FIELDS[name].section === 'proxy'
  const read = (name: UserFieldName) => readUserField(draft, name)

  const initial = {} as CredentialForm['values']
  const savedPasswords: UserFieldName[] = []
  const sections: CredentialPrompt['sections'] = {}
  for (const name of USER_FIELD_NAMES) {
    const { control } = USER_FIELDS[name]
    // Without a value to keep, a check starts out turned on
    initial[name] = control === 'checkbox' ? true : ''
    if (!names.includes(name) || !isKept(name)) continue
    if (control !== 'password') initial[name] = read(name)
    else if (read(name)) savedPasswords.push(name)
  }
  for (const section of Object.keys(FORM_SECTIONS) as FormSection[]) {
    const fields = names.filter((name) => USER_FIELDS[name].section === section)
    if (fields.length) sections[section] = fields
  }

  // A blank password keeps the saved value without ever putting that value in an input.
  const passwordOf = ({ values, removed }: CredentialForm, name: UserFieldName) => {
    if (removed[name]) return { entered: '', kept: false }
    return { entered: values[name] as string, kept: !values[name] && savedPasswords.includes(name) }
  }

  const [first, ...others] = options.fields
  const hasUsername =
    first === 'proxyPassword' ? initial.proxyUsername : initial.username || draft.mqttVersion === '5.0'
  const asksOnlyPassword =
    editing && first && !others.length && USER_FIELDS[first].control === 'password' && isKept(first) && hasUsername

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
    if (ca && ca !== initial.proxyCa && !isReadableProxyCa(ca)) {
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
    onlyPassword: asksOnlyPassword ? first : undefined,
    hasSavedCredentials: editing && !changedBroker && (hasCredentials(draft) || /[?#]/.test(draft.path)),
    changedBroker,
    editing,
    name: options.previousName ? `${options.previousName} → ${draft.name}` : draft.name,
    endpoint: getUrl(draft)
      .split(/[?#]/, 1)[0]
      .replace(/^(\w+:\/\/)[^/]*@/, '$1'),
    proxy: proxyAddress(draft.socksProxy),
    tls: draft.ssl,
    async save(form: CredentialForm): Promise<CredentialProblem | undefined> {
      const { values } = form
      const { entered, kept } = passwordOf(form, 'password')
      if (draft.mqttVersion !== '5.0' && (entered || kept) && !values.username) {
        return { section: 'login', message: 'agent.credentials.usernameRequired' }
      }
      const usesScram = draft.mqttVersion === '5.0' && draft.properties?.authenticationMethod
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
