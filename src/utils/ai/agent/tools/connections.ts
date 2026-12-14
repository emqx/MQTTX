import { z } from 'zod/v4'
import { tool, ToolSet } from 'ai'
import { getDefaultRecord, getMQTTProtocol, getUrl } from '@/utils/mqttUtils'
import type { AgentToolDeps } from './types'
import { ApprovalContext, requestApproval } from '../approval'
import { credentialEndpoint, hasCredentials, now, sanitizeConnection } from './helpers'
import { findGroup } from './groups'
import { emitAgentDataChanged } from '../agentEvents'
import { provisionZeroEmqx } from '../zeroEmqx'

const PROTOCOLS = ['mqtt', 'mqtts', 'ws', 'wss'] as const
const DEFAULT_PORTS: Record<(typeof PROTOCOLS)[number], number> = { mqtt: 1883, mqtts: 8883, ws: 8083, wss: 8084 }

const connectionFields = {
  name: z.string().describe('Display name of the connection'),
  host: z
    .string()
    .regex(/^[^/\\?#@\s]+$/)
    .describe('Broker hostname or IP address, without a URL or credentials'),
  port: z.number().int().min(1).max(65535).optional().describe('Broker port; defaults depend on the protocol'),
  protocol: z.enum(PROTOCOLS).optional().describe('Transport protocol, default mqtt'),
  path: z
    .string()
    .regex(/^[^?#]*$/)
    .optional()
    .describe('WebSocket path without query parameters, only for ws and wss'),
  clientId: z.string().optional(),
  requestCredentials: z
    .boolean()
    .optional()
    .describe('Ask the user to enter login details privately. Never ask for credentials in chat.'),
  configureTls: z.boolean().optional().describe('Open certificate settings for TLS setup or changes.'),
  mqttVersion: z.enum(['3.1.1', '5.0']).optional().describe('MQTT protocol version, default 5.0'),
  clean: z.boolean().optional().describe('Clean session / clean start'),
  keepalive: z.number().int().min(0).optional().describe('Keep alive in seconds'),
  groupId: z
    .string()
    .nullable()
    .optional()
    .describe('Move the connection into this group; null moves it to the top level'),
}

const createSchema = z.strictObject(connectionFields)
const updateSchema = z.strictObject({
  connectionId: z.string(),
  changes: createSchema.partial(),
})
type ConnectionInput = Partial<z.infer<typeof createSchema>>

const isTlsProtocol = (protocol: Protocol): boolean => protocol === 'mqtts' || protocol === 'wss'
const cancelled = { denied: true, message: 'The request was cancelled. No changes were saved. Do not retry.' }

/** The private form also approves the public edits submitted in the same call. */
const changeSummary = (fields: ConnectionInput): string =>
  [
    fields.clientId !== undefined && `Client ID ${fields.clientId}`,
    fields.mqttVersion && `MQTT ${fields.mqttVersion}`,
    fields.clean !== undefined && `Clean ${fields.clean}`,
    fields.keepalive !== undefined && `Keep Alive ${fields.keepalive}s`,
    fields.groupId !== undefined && `Group ${fields.groupId ?? '/'}`,
  ]
    .filter(Boolean)
    .join(' · ')

/** The user is in the connection form; the agent must not touch connections then */
const assertNotEditing = (deps: AgentToolDeps): void => {
  if (deps.router.currentRoute.query?.oper) {
    throw new Error('The user is editing a connection. Ask them to save or cancel it first.')
  }
}

const uniqueName = (base: string, taken: Set<string>): string => {
  if (!taken.has(base)) return base
  let index = 2
  while (taken.has(`${base} (${index})`)) index++
  return `${base} (${index})`
}

const isConnected = (deps: AgentToolDeps, id: string | undefined): boolean =>
  Boolean(id && deps.store.getters.activeConnection?.[id]?.client?.connected === true)

/** Saves a new connection with a unique name, shows it in the window and refreshes the connection list */
const saveConnection = async (deps: AgentToolDeps, record: ConnectionModel): Promise<ConnectionModel> => {
  const existing = (await deps.services.connectionService.getAll()) ?? []
  // Storage errors may include the record. Keep their details out of the tool result.
  const created = await deps.services.connectionService
    .create({
      ...record,
      name: uniqueName(record.name, new Set(existing.map((connection) => connection.name))),
    })
    .catch(() => undefined)
  if (!created?.id) throw new Error('The connection could not be created')
  await deps.bridge.open(created.id)
  emitAgentDataChanged('connections')
  return created
}

// Pick a single approval path after resolving the actual connection, including saved credentials.
const confirmConnection = async (
  deps: AgentToolDeps,
  approval: ApprovalContext | undefined,
  { toolCallId, abortSignal }: { toolCallId: string; abortSignal?: AbortSignal },
  draft: ConnectionModel,
  input: ConnectionInput,
  current?: ConnectionModel,
): Promise<boolean> => {
  if (abortSignal?.aborted) return false
  if (input.configureTls && !draft.ssl) throw new Error('Choose mqtts or wss before configuring TLS.')
  const changedBroker = !!current && getUrl(current) !== getUrl(draft)
  const reviewTarget = current ? changedBroker && (current.ssl || draft.ssl || hasCredentials(current)) : draft.ssl
  if (current && changedBroker) {
    // Query parameters and enhanced authentication can carry secrets the dialog cannot edit.
    if (
      /[?#]/.test(current.path) ||
      current.properties?.authenticationMethod ||
      current.properties?.authenticationData?.length
    ) {
      throw new Error('Change the broker for this connection in the MQTTX connection editor.')
    }
    if (reviewTarget) {
      Object.assign(draft, {
        username: '',
        password: '',
        rejectUnauthorized: true,
        certType: draft.ssl ? 'server' : '',
        ca: '',
        cert: '',
        key: '',
        ALPNProtocols: '',
      })
    }
  }

  if (input.requestCredentials || input.configureTls || reviewTarget) {
    if (!deps.requestCredentials) return false
    const focus = input.configureTls ? 'tls' : current && !changedBroker ? 'password' : 'default'
    approval?.onAwaiting(toolCallId, { endpoint: credentialEndpoint(draft) })
    const saved = await deps
      .requestCredentials(draft, changedBroker, {
        toolCallId,
        focus,
        previousName: current?.name !== draft.name ? current?.name : undefined,
        changes: changeSummary(input),
      })
      .catch(() => false)
    if (saved !== true || abortSignal?.aborted) return false
    approval?.onApproved?.(toolCallId)
  } else if (approval) {
    const name = current ? 'update_connection' : 'create_connection'
    if (!(await requestApproval(approval, name, toolCallId))) return false
  }
  assertNotEditing(deps)
  return !abortSignal?.aborted
}

export const createConnectionTools = (deps: AgentToolDeps, approval?: ApprovalContext): ToolSet => ({
  list_connections: tool({
    title: 'List connections',
    description:
      'List every MQTT connection configured in MQTTX with its id, broker and whether it is currently connected. ' +
      'Call this first when the user refers to a connection by name, to resolve its id.',
    inputSchema: z.object({}),
    execute: async () => {
      const [connections = [], collections = []] = await Promise.all([
        deps.services.connectionService.getAll({ withSubscriptions: true }),
        deps.services.collectionService.getAll(),
      ])
      const groupNames = new Map<string, string>()
      const walk = (nodes: ConnectionModelTree[]) => {
        for (const node of nodes) {
          if (node.isCollection) {
            groupNames.set(node.id, node.name)
            walk(node.children ?? [])
          }
        }
      }
      walk(collections as ConnectionModelTree[])
      return {
        connections: connections.map((connection) => ({
          id: connection.id,
          name: connection.name,
          host: connection.host,
          port: connection.port,
          protocol: connection.protocol,
          mqttVersion: connection.mqttVersion,
          clientId: connection.clientId,
          connected: isConnected(deps, connection.id),
          subscriptionCount: connection.subscriptions?.length ?? 0,
          group: connection.parentId ? groupNames.get(connection.parentId) ?? null : null,
          groupId: connection.parentId ?? null,
        })),
      }
    },
  }),

  get_connection: tool({
    title: 'Read connection',
    description:
      'Read one connection configuration, including its subscriptions. Credentials and TLS settings stay in MQTTX. ' +
      'Use list_connections first if you only know the connection name.',
    inputSchema: z.object({ connectionId: z.string().describe('Connection id from list_connections') }),
    execute: async ({ connectionId }) => {
      const record = await deps.services.connectionService.get(connectionId, { remember: false })
      if (!record) throw new Error(`Connection ${connectionId} not found`)
      const view = deps.bridge.current()
      const timedPublishing = Boolean(view && view.connectionId === connectionId && view.isTimedPublishing())
      return { ...sanitizeConnection(record, isConnected(deps, record.id)), timedPublishing }
    },
  }),

  open_connection: tool({
    title: 'Open connection',
    description:
      'Open a connection in the MQTTX window without connecting it. Use it to show the user a connection you are about to work on.',
    inputSchema: z.object({ connectionId: z.string() }),
    execute: async ({ connectionId }) => {
      await deps.bridge.open(connectionId)
      return { opened: true }
    },
  }),

  create_connection: tool({
    title: 'Create connection',
    description:
      'Create a new MQTT connection configuration and open it in MQTTX. The connection is not connected; call connect afterwards. ' +
      'Use requestCredentials for sign-in or configureTls for certificates. TLS connections always open the local form.',
    inputSchema: createSchema,
    execute: async (input, options) => {
      assertNotEditing(deps)
      const data = createSchema.parse(input)
      const { requestCredentials, configureTls, groupId, ...fields } = data
      const protocol = fields.protocol ?? 'mqtt'
      if (groupId) {
        const groups = (await deps.services.collectionService.getAll()) ?? []
        if (!findGroup(groups, groupId)) throw new Error(`Group ${groupId} not found`)
      }
      const record: ConnectionModel = {
        ...getDefaultRecord(),
        ...fields,
        protocol,
        port: fields.port ?? DEFAULT_PORTS[protocol],
        ssl: isTlsProtocol(protocol),
        // ConnectionService stores the group as parentId; the model keeps no groupId field
        parentId: groupId ?? null,
        createAt: now(),
        updateAt: now(),
      }
      if (!(await confirmConnection(deps, approval, options, record, data))) return cancelled
      const created = await saveConnection(deps, record)
      return { connectionId: created.id, name: created.name }
    },
  }),

  create_zero_emqx_connection: tool({
    title: 'Create Zero EMQX broker',
    description:
      'Create a free, temporary, isolated Zero EMQX MQTT broker and save it as a MQTTX connection. ' +
      'The connection is not connected; call connect afterwards. Only for testing: the broker expires and is not for production.',
    inputSchema: z.object({}),
    execute: async () => {
      assertNotEditing(deps)
      const instance = await provisionZeroEmqx()
      const record: ConnectionModel = {
        ...getDefaultRecord(),
        name: 'Zero EMQX',
        protocol: 'mqtts',
        host: instance.host,
        port: instance.port,
        ssl: true,
        certType: 'server',
        rejectUnauthorized: true,
        mqttVersion: '5.0',
        username: instance.username,
        password: instance.password,
      }
      const created = await saveConnection(deps, record)
      // Provisioned credentials stay in the connection.
      return {
        connectionId: created.id,
        name: created.name,
        host: instance.host,
        port: instance.port,
        protocol: 'mqtts' as const,
        lifecycle: instance.lifecycle,
        expiresAt: instance.expiresAt,
        idleTtlSeconds: instance.idleTtlSeconds,
      }
    },
  }),

  update_connection: tool({
    title: 'Update connection',
    description:
      'Update a connection while the user is not editing it. Changes take effect the next time it connects. ' +
      'Use changes.requestCredentials for login details or changes.configureTls for certificates and TLS settings.',
    inputSchema: updateSchema,
    execute: async (input, options) => {
      assertNotEditing(deps)
      const { connectionId, changes } = updateSchema.parse(input)
      const current = await deps.services.connectionService.get(connectionId, { remember: false })
      if (!current) throw new Error(`Connection ${connectionId} not found`)
      const currentProtocol = getMQTTProtocol(current)
      const protocol = changes.protocol ?? currentProtocol
      const { requestCredentials, configureTls, groupId, ...recordChanges } = changes
      const next: ConnectionModel = {
        ...current,
        ...recordChanges,
        protocol,
        port: changes.port ?? (protocol === currentProtocol ? current.port : DEFAULT_PORTS[protocol]),
        ssl: isTlsProtocol(protocol),
      }
      if (!(await confirmConnection(deps, approval, options, next, changes, current))) return cancelled
      const latest = await deps.services.connectionService.get(connectionId, { remember: false })
      if (options.abortSignal?.aborted) return cancelled
      if (!latest || getUrl(latest) !== getUrl(current) || latest.updateAt?.valueOf() !== current.updateAt?.valueOf()) {
        throw new Error('The connection changed while waiting for confirmation. Review the connection first.')
      }
      next.updateAt = now()
      const updated = await deps.services.connectionService.update(connectionId, next).catch(() => undefined)
      if (!updated) throw new Error(`Connection ${connectionId} could not be updated`)
      if (groupId !== undefined) {
        await deps.services.connectionService.updateCollectionId(connectionId, groupId ?? null)
        emitAgentDataChanged('connections')
      }
      // The open page and the list still show the old record until they reload
      await deps.bridge.current()?.reload()
      return { connectionId, reconnectRequired: isConnected(deps, connectionId) }
    },
  }),

  delete_connection: tool({
    title: 'Delete connection',
    description:
      'Disconnect and permanently delete a connection. Ask the user to confirm the target before calling this.',
    inputSchema: z.object({ connectionId: z.string() }),
    execute: async ({ connectionId }) => {
      const view = await deps.bridge.open(connectionId)
      const name = view.record.name
      if (view.getClient().connected) {
        view.disconnect()
        await waitFor(() => !view.getClient().connected, 10000)
      }
      await view.deleteConnection()
      await deps.router.push('/recent_connections')
      return { deleted: true, name }
    },
  }),

  connect: tool({
    title: 'Connect',
    description: 'Connect a configured connection to its broker.',
    inputSchema: z.object({
      connectionId: z.string(),
      timeoutSeconds: z.number().int().min(1).max(60).optional().describe('Connection timeout, default 15 seconds'),
    }),
    execute: async ({ connectionId, timeoutSeconds }) => {
      const view = await deps.bridge.open(connectionId)
      if (view.getClient().connected) {
        return { connected: true, responseInformation: responseInformation(deps, connectionId) }
      }
      await deps.bridge.connect(view, (timeoutSeconds ?? 15) * 1000)
      return { connected: true, responseInformation: responseInformation(deps, connectionId) }
    },
  }),

  disconnect: tool({
    title: 'Disconnect',
    description: 'Disconnect a connection from its broker.',
    inputSchema: z.object({ connectionId: z.string() }),
    execute: async ({ connectionId }) => {
      const view = await deps.bridge.open(connectionId)
      if (!view.getClient().connected) return { disconnected: true }
      view.disconnect()
      await waitFor(() => !view.getClient().connected, 10000)
      return { disconnected: true }
    },
  }),
})

const responseInformation = (deps: AgentToolDeps, id: string): string | undefined =>
  deps.store.getters.activeConnection?.[id]?.responseInformation || undefined

export const waitFor = async (predicate: () => boolean, timeoutMs: number): Promise<void> => {
  const startedAt = Date.now()
  while (!predicate()) {
    if (Date.now() - startedAt >= timeoutMs) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}
