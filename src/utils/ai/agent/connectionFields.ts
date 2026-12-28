import _ from 'lodash'
import { z } from 'zod/v4'
import { setMQTT5Properties, setWillMQTT5Properties } from '@/utils/mqtt5Properties'
import { payloadTypeOptions, validatePayloadByType } from '@/utils/payloadEncoder'
import { SCRAM_ALGORITHMS } from '@/utils/scramAuth'
import { isValidProxyAddress } from '../../../../cli/src/shared/proxyConfig'
import { QoS } from './tools/publish'

/**
 * The connection settings of MQTTX Agent, one row each. The tool parameters, the private form, what the model reads
 * and what is removed from stored tool steps all come from these two tables, so a new setting is a new row.
 */

const PROTOCOLS = ['mqtt', 'mqtts', 'ws', 'wss'] as const
const DEFAULT_PORTS: Record<Protocol, number> = { mqtt: 1883, mqtts: 8883, ws: 8083, wss: 8084 }

export const isTlsProtocol = (protocol?: Protocol): boolean => protocol === 'mqtts' || protocol === 'wss'

interface AgentField<T extends z.ZodType> {
  /** The parameter, and what the model has to know about it */
  input: T
  description?: string
  /** What changes in the record. By default the field with the same name */
  write?: (value: Exclude<z.infer<T>, undefined>, record: ConnectionModel) => Partial<ConnectionModel>
  /** What the model reads. By default the stored value */
  read?: (record: ConnectionModel) => unknown
  /**
   * The private form also approves the other changes of the call and lists them, by default with name and value.
   * False for a setting that the form always shows
   */
  summary?: false | ((value: Exclude<z.infer<T>, undefined>) => string)
}

const agentField = <T extends z.ZodType>(row: AgentField<T>) => row

const UINT32 = z.number().int().min(0).max(0xffffffff)

export const usesMqtt5 = ({ mqttVersion }: ConnectionModel): boolean => mqttVersion === '5.0'

/** A setting that the client leaves out for MQTT 3.1.1, so the model must not believe that it works there */
const assertMqtt5 = (record: ConnectionModel, name: string): void => {
  if (!usesMqtt5(record)) throw new Error(`${name} needs mqttVersion 5.0.`)
}

/** A row for one of the MQTT 5.0 connection properties. The model reads what the client sends, and null removes it */
const mqtt5Field = <T extends z.ZodType>(
  name: keyof ClientPropertiesModel,
  input: T,
  description: string,
  removed: 0 | null = null,
) => {
  const nullable = input.nullable().optional()
  return agentField<typeof nullable>({
    input: nullable,
    description: `${description}. MQTT 5.0 only`,
    write: (value, record) => {
      if (value !== null) assertMqtt5(record, name)
      return { properties: { ...record.properties, [name]: value ?? removed } }
    },
    read: (record) => (usesMqtt5(record) ? setMQTT5Properties(record)?.[name] : undefined),
  })
}

const WILL_PROPERTIES = {
  willDelayInterval: UINT32.nullable().describe('Seconds that the broker waits before it publishes the will'),
  messageExpiryInterval: UINT32.nullable().describe('Lifetime of the message in seconds'),
  payloadFormatIndicator: z.boolean().describe('True for UTF-8 text'),
  contentType: z.string(),
  responseTopic: z.string(),
  correlationData: z.string(),
}
const willPropertyNames = Object.keys(WILL_PROPERTIES) as (keyof typeof WILL_PROPERTIES)[]

const willInput = z
  .strictObject({
    topic: z
      .string()
      .regex(/^[^+#]+$/)
      .describe('Without wildcards'),
    payload: z.string(),
    payloadType: z.enum(payloadTypeOptions),
    qos: QoS,
    retain: z.boolean(),
    properties: z.strictObject(WILL_PROPERTIES).partial().describe('MQTT 5.0 only'),
  })
  .partial()

// Null instead of a missing value, because the database keeps what is missing
const NO_WILL: WillModel = {
  lastWillTopic: '',
  lastWillPayload: '',
  lastWillPayloadType: 'Plaintext',
  lastWillQos: 0,
  lastWillRetain: false,
  properties: Object.fromEntries(willPropertyNames.map((name) => [name, null])),
}

const writeWill = (value: z.infer<typeof willInput> | null, record: ConnectionModel): Partial<ConnectionModel> => {
  if (!value) return { will: { ...NO_WILL, id: record.will?.id } }
  const { topic, payload, payloadType, qos, retain, properties } = value
  const saved: WillModel = { ...NO_WILL, ...record.will }
  const will: WillModel = {
    ...saved,
    lastWillTopic: topic ?? saved.lastWillTopic,
    lastWillPayload: payload ?? saved.lastWillPayload,
    lastWillPayloadType: payloadType ?? saved.lastWillPayloadType,
    lastWillQos: qos ?? saved.lastWillQos,
    lastWillRetain: retain ?? saved.lastWillRetain,
    properties: { ...saved.properties, ...properties },
  }
  if (!will.lastWillTopic) throw new Error('A will message needs a topic.')
  if (properties) assertMqtt5(record, 'will.properties')
  // The problem quotes the payload, which can be a saved one that the model must not see
  if (validatePayloadByType(will.lastWillPayload, will.lastWillPayloadType)) {
    throw new Error('The will payload does not match its payloadType.')
  }
  return { will }
}

/** The payload and the correlation data can be private, so the model only learns that there is a payload */
const readWill = (record: ConnectionModel) => {
  const { will } = record
  if (!will?.lastWillTopic) return null
  const names = usesMqtt5(record) ? _.without(willPropertyNames, 'correlationData') : []
  return {
    topic: will.lastWillTopic,
    payloadType: will.lastWillPayloadType ?? 'Plaintext',
    qos: will.lastWillQos,
    retain: will.lastWillRetain,
    hasPayload: !!will.lastWillPayload,
    properties: setWillMQTT5Properties(_.pick(will.properties, names)),
  }
}

/** Scheme, host and port of a proxy. A saved password is only valid for this address */
export const proxyAddress = (proxy?: MqttProxyConfig | null): string =>
  proxy ? `${proxy.type ?? 'socks5'}://${proxy.host.includes(':') ? `[${proxy.host}]` : proxy.host}:${proxy.port}` : ''

/** Settings that the model fills in and may read */
const AGENT_FIELDS = {
  name: agentField({ input: z.string(), description: 'Display name of the connection', summary: false }),
  host: agentField({
    input: z.string().regex(/^[^/\\?#@\s]+$/),
    description: 'Broker hostname or IP address, without a URL or credentials',
    summary: false,
  }),
  protocol: agentField({
    input: z.enum(PROTOCOLS).optional(),
    description: 'Transport protocol, default mqtt',
    write: (protocol, record) =>
      protocol === record.protocol ? {} : { protocol, ssl: isTlsProtocol(protocol), port: DEFAULT_PORTS[protocol] },
    summary: false,
  }),
  // After the protocol, which sets the default port
  port: agentField({
    input: z.number().int().min(1).max(65535).optional(),
    description: 'Broker port; defaults depend on the protocol',
    summary: false,
  }),
  path: agentField({
    input: z
      .string()
      .regex(/^[^?#]*$/)
      .optional(),
    description: 'WebSocket path without query parameters, only for ws and wss',
    // WebSocket query strings can contain access tokens.
    read: (record) => record.path?.split(/[?#]/, 1)[0],
    summary: false,
  }),
  clientId: agentField({ input: z.string().optional(), summary: (id) => `Client ID ${id}` }),
  mqttVersion: agentField({
    input: z.enum(['3.1.1', '5.0']).optional(),
    description: 'MQTT protocol version, default 5.0',
    summary: (version) => `MQTT ${version}`,
  }),
  clean: agentField({
    input: z.boolean().optional(),
    description: 'Clean session / clean start',
    summary: (clean) => `Clean ${clean}`,
  }),
  keepalive: agentField({
    input: z.number().int().min(0).optional(),
    description: 'Keep alive in seconds',
    summary: (seconds) => `Keep Alive ${seconds}s`,
  }),
  connectTimeout: agentField({
    input: z.number().int().min(1).max(3600).optional(),
    description: 'Seconds to wait for the broker, default 10',
    summary: (seconds) => `Connect Timeout ${seconds}s`,
  }),
  reconnect: agentField({
    input: z.boolean().optional(),
    description: 'Reconnect automatically after the connection is lost, default true',
    summary: (reconnect) => `Auto Reconnect ${reconnect}`,
  }),
  reconnectPeriod: agentField({
    // A timer holds at most 2^31 - 1 ms
    input: z.number().int().min(1).max(2_147_483_647).optional(),
    description: 'Milliseconds between two attempts',
    summary: (period) => `Reconnect Period ${period}ms`,
  }),
  proxy: agentField({
    input: z
      .strictObject({
        type: z.enum(['socks5', 'http', 'https']),
        host: z.string(),
        port: z.number().int().min(1).max(65535),
      })
      .refine(({ host, port }) => isValidProxyAddress(host, port), 'Enter a valid proxy host and port')
      .nullable()
      .optional(),
    description: 'Reach the broker through this proxy; the host is a hostname or IP address without credentials',
    write: (proxy, { socksProxy: saved }) => ({
      socksProxy: proxy && saved && proxyAddress(saved) === proxyAddress(proxy) ? saved : proxy,
    }),
    read: ({ socksProxy: proxy }) =>
      proxy
        ? { type: proxy.type ?? 'socks5', host: proxy.host, port: proxy.port, hasPassword: !!proxy.encryptedPassword }
        : null,
    // The address of a proxy has its own line
    summary: (proxy) => (proxy ? '' : 'No proxy'),
  }),
  sessionExpiryInterval: mqtt5Field(
    'sessionExpiryInterval',
    UINT32,
    'Seconds that the broker keeps the session after a disconnect; 0 ends it at once, 4294967295 never',
    // MQTTX sends an empty value as "never" when Clean Start is off. Without the property, MQTT 5.0 uses 0.
    0,
  ),
  receiveMaximum: mqtt5Field(
    'receiveMaximum',
    z.number().int().min(1).max(65535),
    'How many QoS 1 and 2 messages the client accepts at a time',
  ),
  maximumPacketSize: mqtt5Field(
    'maximumPacketSize',
    UINT32.min(100),
    'Largest packet in bytes that the client accepts',
  ),
  topicAliasMaximum: mqtt5Field(
    'topicAliasMaximum',
    z.number().int().min(0).max(65535),
    'How many topic aliases the broker may use',
  ),
  requestResponseInformation: mqtt5Field(
    'requestResponseInformation',
    z.boolean(),
    'Ask the broker for response information',
  ),
  requestProblemInformation: mqtt5Field(
    'requestProblemInformation',
    z.boolean(),
    'Ask the broker for reasons of failures',
  ),
  userProperties: agentField({
    input: z.record(z.string(), z.string().nullable()).nullable().optional(),
    description: 'User properties of the CONNECT packet. MQTT 5.0 only',
    write: (value, record) => {
      if (value) assertMqtt5(record, 'userProperties')
      const merged = { ...record.properties?.userProperties, ...value }
      const userProperties = value && (_.omitBy(merged, _.isNull) as Record<string, string | string[]>)
      return { properties: { ...record.properties, userProperties } }
    },
    // The values can hold tokens
    read: (record) => {
      const names = usesMqtt5(record) ? Object.keys(record.properties?.userProperties ?? {}) : []
      return names.length ? { names } : undefined
    },
  }),
  authenticationMethod: mqtt5Field(
    'authenticationMethod',
    z.enum(SCRAM_ALGORITHMS),
    'SCRAM login with username and password',
  ),
  will: agentField({
    input: willInput.nullable().optional(),
    description: 'Last will',
    write: writeWill,
    read: readWill,
    summary: (will) => (will ? `Will ${JSON.stringify(will)}` : 'No will message'),
  }),
}

type AgentFields = typeof AGENT_FIELDS
const agentRows = Object.entries(AGENT_FIELDS) as [keyof AgentFields, AgentField<any>][]

type AgentShape = { [K in keyof AgentFields]: AgentFields[K]['input'] }

/** The tool parameters of all settings */
export const agentFieldShape = _.mapValues(AGENT_FIELDS, 'input') as AgentShape
/** The same with descriptions. One tool carries them, because the model gets every tool with each request */
export const describedFieldShape = _.mapValues(AGENT_FIELDS, ({ input, description }: AgentField<any>) =>
  description ? input.describe(description) : input,
) as AgentShape

type AgentValues = { [K in keyof AgentFields]?: z.infer<AgentFields[K]['input']> }

/** Applies the settings that a tool call contains to the record */
export const writeAgentFields = (record: ConnectionModel, values: AgentValues): ConnectionModel =>
  agentRows.reduce((next, [name, { write }]) => {
    const value = values[name]
    if (value === undefined) return next
    return { ...next, ...(write ? write(value, next) : { [name]: value }) }
  }, record)

export const readAgentFields = (record: ConnectionModel): Record<string, unknown> =>
  Object.fromEntries(agentRows.map(([name, { read }]) => [name, read ? read(record) : record[name as never]]))

const plainText = (value: unknown): string => String(_.isObject(value) ? JSON.stringify(value) : value ?? 'none')

export const summarizeAgentFields = (values: AgentValues): string[] =>
  agentRows
    .filter(([name, { summary }]) => values[name] !== undefined && summary !== false)
    .map(([name, { summary }]) => (summary ? summary(values[name]) : `${_.startCase(name)} ${plainText(values[name])}`))
    .filter(Boolean)

/** The tabs of the private form. The title names the form for screen readers and for a connection without a name */
export const FORM_SECTIONS = {
  login: { label: 'agent.credentials.login', title: 'agent.credentials.title' },
  certificates: { label: 'connections.certificates', title: 'agent.credentials.tlsTitle' },
  advanced: { label: 'settings.advanced', title: 'agent.credentials.tlsTitle' },
  proxy: { label: 'connections.proxy', title: 'connections.proxy' },
}
export type FormSection = keyof typeof FORM_SECTIONS

interface UserField {
  section: FormSection
  control: 'text' | 'password' | 'checkbox' | 'file'
  /** Key of the text, or the text itself when it is the same in every language */
  label: string
  /** For the model, which picks the fields but never sees a value */
  description: string
  /** Spaces around the text are never part of it */
  trim?: boolean
  /** Kind of file for the file picker */
  file?: 'ca' | 'cert' | 'key'
  /** The setting of the connection without which the field has no use */
  requires?: { test: (record: ConnectionModel) => boolean; hint: string }
  /** The stored value, when it is not the field with the same name. Of a password the form only learns if it exists */
  read?: (record: ConnectionModel) => string | boolean | undefined
}

const userFields = <K extends string>(rows: Record<K, UserField>) => rows

const TLS = { test: (record: ConnectionModel) => record.ssl, hint: 'Choose mqtts or wss before configuring TLS.' }
const PROXY = {
  test: (record: ConnectionModel) => !!record.socksProxy,
  hint: 'Set proxy to its type, host and port before asking for its login details.',
}
const HTTPS_PROXY = {
  test: (record: ConnectionModel) => record.socksProxy?.type === 'https',
  hint: 'Only a proxy of type https uses a CA certificate.',
}

const tlsFile = (file: 'ca' | 'cert' | 'key', description: string): UserField => ({
  section: 'certificates',
  control: 'file',
  label: 'agent.credentials.' + file,
  description,
  file,
  requires: TLS,
  read: (record) => (record.certType === 'self' ? record[file] : ''),
})

/** Settings that only the user fills in, on the private form */
export const USER_FIELDS = userFields({
  username: {
    section: 'login',
    control: 'text',
    label: 'connections.username',
    description: 'broker username',
  },
  password: {
    section: 'login',
    control: 'password',
    label: 'connections.password',
    description: 'broker password',
  },
  ca: tlsFile('ca', 'CA certificate of the broker'),
  cert: tlsFile('cert', 'client certificate'),
  key: tlsFile('key', 'private key of the client certificate'),
  ALPNProtocols: {
    section: 'advanced',
    control: 'text',
    label: 'ALPN',
    description: 'ALPN protocols',
    trim: true,
    requires: TLS,
  },
  rejectUnauthorized: {
    section: 'advanced',
    control: 'checkbox',
    label: 'agent.credentials.verifyServer',
    description: 'verification of the broker certificate',
    requires: TLS,
    read: (record) => record.rejectUnauthorized !== false,
  },
  proxyUsername: {
    section: 'proxy',
    control: 'text',
    label: 'connections.username',
    description: 'proxy username, needed together with proxyPassword',
    requires: PROXY,
    read: (record) => record.socksProxy?.username,
  },
  proxyPassword: {
    section: 'proxy',
    control: 'password',
    label: 'connections.password',
    description: 'proxy password',
    requires: PROXY,
    read: (record) => record.socksProxy?.encryptedPassword,
  },
  proxyCa: {
    section: 'proxy',
    control: 'file',
    label: 'agent.credentials.ca',
    description: 'CA certificate of an https proxy',
    file: 'ca',
    requires: HTTPS_PROXY,
    read: (record) => record.socksProxy?.ca,
  },
})
export type UserFieldName = keyof typeof USER_FIELDS
export const USER_FIELD_NAMES = Object.keys(USER_FIELDS) as UserFieldName[]

export const readUserField = (record: ConnectionModel, name: UserFieldName): string | boolean => {
  const { read } = USER_FIELDS[name]
  return (read ? read(record) : (record as unknown as Record<string, string>)[name]) ?? ''
}

/** Everything on the form except the proxy belongs to one broker. For another one a check is on and the rest is empty */
export const blankBrokerFields = (): Partial<ConnectionModel> =>
  Object.fromEntries(
    USER_FIELD_NAMES.filter((name) => USER_FIELDS[name].section !== 'proxy').map((name) => [
      name,
      USER_FIELDS[name].control === 'checkbox' || '',
    ]),
  )

/** Login details and certificates */
export const BROKER_CREDENTIALS = USER_FIELD_NAMES.filter((name) =>
  ['login', 'certificates'].includes(USER_FIELDS[name].section),
)

/** Removed from every stored or displayed tool step, also from steps that older versions wrote */
export const PRIVATE_FIELDS = new Set<string>([
  ...USER_FIELD_NAMES,
  'encryptedPassword',
  'authenticationData',
  'certType',
  'keyPath',
  'certPath',
])
