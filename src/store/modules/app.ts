import Vue from 'vue'
import {
  DEFAULT_AGENT_MAX_STEPS,
  DEFAULT_AI_API_HOST,
  DEFAULT_AI_MODEL,
  DEFAULT_MAX_PAYLOAD_DISPLAY_SIZE,
  normalizeAgentMaxSteps,
  normalizeBatchMaxBytes,
  normalizeBatchMaxItems,
  normalizeBatchStorageMode,
  normalizeMaxPayloadDisplaySize,
} from '@/utils/data'
import log4js from 'log4js'
import useServices from '@/database/useServices'
import { getGlobal } from '@electron/remote'
import { ipcRenderer } from 'electron'
import { DEFAULT_AGENT_REASONING, migrateLegacyThinkingModel, normalizeAgentReasoning } from '@/utils/ai/reasoning'
import type { AgentReasoning } from '@/utils/ai/reasoning'
import { normalizeAgentInstructions } from '@/utils/ai/agent/instructions'
import { ENABLE_HARDWARE_ACCELERATION_SETTING_KEY, getEnableHardwareAccelerationSetting } from '@/utils/settings'

const Store = require('electron-store')
const electronStore = new Store()

const TOGGLE_THEME = 'TOGGLE_THEME'
const TOGGLE_LANG = 'TOGGLE_LANG'
const TOGGLE_AUTO_CHECK = 'TOGGLE_AUTO_CHECK'
const TOGGLE_AUTO_RESUB = 'TOGGLE_AUTO_RESUB'
const SET_MAX_RECONNECT_TIMES = 'SET_MAX_RECONNECT_TIMES'
const CHANGE_ACTIVE_CONNECTION = 'CHANGE_ACTIVE_CONNECTION'
const REMOVE_ACTIVE_CONNECTION = 'REMOVE_ACTIVE_CONNECTION'
const CHANGE_SUBSCRIPTIONS = 'CHANGE_SUBSCRIPTIONS'
const SHOW_CLIENT_INFO = 'SHOW_CLIENT_INFO'
const UNREAD_MESSAGE_COUNT_INCREMENT = 'UNREAD_MESSAGE_COUNT_INCREMENT'
const SET_CONNECTIONS_TREE = 'SET_CONNECTIONS_TREE'
const TOGGLE_WILL_MESSAGE_VISIBLE = 'TOGGLE_WILL_MESSAGE_VISIBLE'
const TOGGLE_ADVANCED_VISIBLE = 'TOGGLE_ADVANCED_VISIBLE'
const SET_SCRIPT = 'SET_SCRIPT'
const SET_CURRENT_CONNECTION_ID = 'SET_CURRENT_CONNECTION_ID'
const TOGGLE_SYNC_OS_THEME = 'TOGGLE_SYNC_OS_THEME'
const TOGGLE_MULTI_TOPICS = 'TOGGLE_MULTI_TOPICS'
const TOGGLE_JSON_HIGHLIGHT = 'TOGGLE_JSON_HIGHLIGHT'
const SET_OPEN_AI_HOST = 'SET_OPEN_AI_HOST'
const SET_OPEN_AI_API_KEY = 'SET_OPEN_AI_API_KEY'
const SET_MODEL = 'SET_MODEL'
const TOGGLE_ENABLE_AGENT = 'TOGGLE_ENABLE_AGENT'
const SET_LOG_LEVEL = 'SET_LOG_LEVEL'
const TOGGLE_SHOW_CONNECTION_LIST = 'TOGGLE_SHOW_CONNECTION_LIST'
const SET_DATABASE_FAIL_MESSAGE = 'SET_DATABASE_FAIL_MESSAGE'
const TOGGLE_IGNORE_QOS0_MESSAGE = 'TOGGLE_IGNORE_QOS0_MESSAGE'
const TOGGLE_TOPIC_WHITESPACE_DETECTION = 'TOGGLE_TOPIC_WHITESPACE_DETECTION'
const TOGGLE_DECOMPRESS_GZIP = 'TOGGLE_DECOMPRESS_GZIP'
const SET_MAX_PAYLOAD_DISPLAY_SIZE = 'SET_MAX_PAYLOAD_DISPLAY_SIZE'
const TOGGLE_ENABLE_HARDWARE_ACCELERATION = 'TOGGLE_ENABLE_HARDWARE_ACCELERATION'
const SET_AGENT_PERMISSION_MODE = 'SET_AGENT_PERMISSION_MODE'
const SET_AGENT_MAX_STEPS = 'SET_AGENT_MAX_STEPS'
const SET_AGENT_REASONING = 'SET_AGENT_REASONING'
const SET_AGENT_THINKING_DISPLAY = 'SET_AGENT_THINKING_DISPLAY'
const SET_AGENT_SUGGESTION = 'SET_AGENT_SUGGESTION'
const SET_AGENT_INSTRUCTIONS = 'SET_AGENT_INSTRUCTIONS'
const SET_BATCH_PUBLISH_ENABLED = 'SET_BATCH_PUBLISH_ENABLED'
const SET_BATCH_STORAGE_MODE = 'SET_BATCH_STORAGE_MODE'
const SET_BATCH_MAX_ITEMS = 'SET_BATCH_MAX_ITEMS'
const SET_BATCH_MAX_BYTES = 'SET_BATCH_MAX_BYTES'

const getShowConnectionList = (): boolean => {
  const _showConnectionList: string | null = localStorage.getItem('showConnectionList')
  if (!_showConnectionList) {
    return true
  }
  return JSON.parse(_showConnectionList)
}

const getEnableHardwareAcceleration = (): boolean => {
  return getEnableHardwareAccelerationSetting(electronStore)
}

// Read values in one IPC; keep the remote handle for live writes back to main.
const initialSettings = ipcRenderer.sendSync('get-shared-data')
const settingData = getGlobal('sharedData')
const initialAIHost = initialSettings.openAIAPIHost?.trim()
// A saved key with no host used the OpenAI endpoint before the default changed.
const fallbackAIHost = initialSettings.openAIAPIKey?.trim() ? 'https://api.openai.com/v1' : DEFAULT_AI_API_HOST

const app = {
  state: {
    currentTheme: initialSettings.currentTheme || 'light',
    currentLang: initialSettings.currentLang || 'en',
    autoCheck: initialSettings.autoCheck,
    autoResub: initialSettings.autoResub,
    syncOsTheme: initialSettings.syncOsTheme,
    multiTopics: initialSettings.multiTopics,
    jsonHighlight: initialSettings.jsonHighlight,
    maxReconnectTimes: initialSettings.maxReconnectTimes || 10,
    showClientInfo: {},
    unreadMessageCount: {},
    connectionTreeState: {},
    activeConnection: {},
    advancedVisible: true,
    willMessageVisible: true,
    currentScript: null,
    currentConnectionId: null,
    enableAgent: initialSettings.enableAgent,
    openAIAPIHost: initialAIHost || fallbackAIHost,
    openAIAPIKey: initialSettings.openAIAPIKey || '',
    model: initialSettings.model || DEFAULT_AI_MODEL,
    logLevel: initialSettings.logLevel || 'info',
    showConnectionList: getShowConnectionList(),
    connectDatabaseFailMessage: initialSettings.connectDatabaseFailMessage || '',
    ignoreQoS0Message: initialSettings.ignoreQoS0Message || false,
    topicWhitespaceDetection: initialSettings.topicWhitespaceDetection || false,
    decompressGzip: initialSettings.decompressGzip || false,
    maxPayloadDisplaySize: normalizeMaxPayloadDisplaySize(
      electronStore.get('settings.maxPayloadDisplaySize', DEFAULT_MAX_PAYLOAD_DISPLAY_SIZE),
    ),
    enableHardwareAcceleration: getEnableHardwareAcceleration(),
    agentPermissionMode: electronStore.get('settings.agentPermissionMode', 'ask'),
    agentMaxSteps: normalizeAgentMaxSteps(electronStore.get('settings.agentMaxSteps', DEFAULT_AGENT_MAX_STEPS)),
    agentReasoning: normalizeAgentReasoning(electronStore.get('settings.agentReasoning', DEFAULT_AGENT_REASONING)),
    agentThinkingDisplay: electronStore.get('settings.agentThinkingDisplay', 'normal'),
    agentSuggestion: electronStore.get('settings.agentSuggestion', true) === true,
    agentInstructions: normalizeAgentInstructions(electronStore.get('settings.agentInstructions')),
    batchPublishEnabled: electronStore.get('settings.batchPublishEnabled', false) === true,
    batchStorageMode: normalizeBatchStorageMode(electronStore.get('settings.batchStorageMode')),
    batchMaxItems: normalizeBatchMaxItems(electronStore.get('settings.batchMaxItems')),
    batchMaxBytes: normalizeBatchMaxBytes(electronStore.get('settings.batchMaxBytes')),
  },
  mutations: {
    [TOGGLE_THEME](state: App, currentTheme: Theme) {
      state.currentTheme = currentTheme
    },
    [TOGGLE_LANG](state: App, currentLang: Language) {
      state.currentLang = currentLang
    },
    [TOGGLE_AUTO_CHECK](state: App, autoCheck: boolean) {
      state.autoCheck = autoCheck
    },
    [TOGGLE_AUTO_RESUB](state: App, autoResub: boolean) {
      state.autoResub = autoResub
    },
    [TOGGLE_SYNC_OS_THEME](state: App, syncOsTheme: boolean) {
      state.syncOsTheme = syncOsTheme
    },
    [TOGGLE_MULTI_TOPICS](state: App, multiTopics: boolean) {
      state.multiTopics = multiTopics
    },
    [SET_MAX_RECONNECT_TIMES](state: App, maxReconnectTimes: number) {
      state.maxReconnectTimes = maxReconnectTimes
    },
    [TOGGLE_JSON_HIGHLIGHT](state: App, jsonHighlight: boolean) {
      state.jsonHighlight = jsonHighlight
    },
    [CHANGE_ACTIVE_CONNECTION](state: App, payload: Client) {
      const { id, client, ...connection } = payload
      const connected = connection.connected ?? Boolean(client.connected)
      if (state.activeConnection[id]) {
        const current = state.activeConnection[id]
        if (current.client !== client) current.client = client as ActiveConnection[string]['client']
        Object.entries({ ...connection, connected }).forEach(([key, value]) => {
          Vue.set(current, key, value)
        })
      } else {
        // Observe the replaceable holder, never the live client or its socket internals.
        const reference = Vue.observable({ value: Object.freeze({ client }) })
        const current = { ...connection, connected }
        Object.defineProperty(current, 'client', {
          get: () => reference.value.client,
          set: (client: Partial<ActiveConnection[string]['client']>) => {
            reference.value = Object.freeze({ client })
          },
        })
        Vue.set(state.activeConnection, id, current)
      }
    },
    [REMOVE_ACTIVE_CONNECTION](state: App, id: string) {
      delete state.activeConnection[id]
      delete state.unreadMessageCount[id]
      delete state.showClientInfo[id]
    },
    [CHANGE_SUBSCRIPTIONS](state: App, payload: Subscriptions) {
      // A connection that has not connected yet has no activeConnection entry
      if (state.activeConnection[payload.id]) {
        state.activeConnection[payload.id].subscriptions = payload.subscriptions
      }
    },
    [SHOW_CLIENT_INFO](state: App, payload: ClientInfo) {
      state.showClientInfo[payload.id] = payload.showClientInfo
    },
    [SET_CONNECTIONS_TREE](state: App, payload: ConnectionTreeState) {
      const { id } = payload
      state.connectionTreeState[id] = { expanded: payload.expanded }
    },
    [UNREAD_MESSAGE_COUNT_INCREMENT](state: App, payload: UnreadMessage) {
      if (payload.unreadMessageCount !== undefined) {
        Vue.set(state.unreadMessageCount, payload.id, payload.unreadMessageCount)
      } else {
        const currentCount: number | undefined = state.unreadMessageCount[payload.id]
        let count = 0
        if (currentCount !== undefined) {
          count = currentCount + (payload.increasedCount ?? 1)
        } else {
          count += payload.increasedCount ?? 1
        }
        Vue.set(state.unreadMessageCount, payload.id, count)
      }
    },
    [TOGGLE_ADVANCED_VISIBLE](state: App, advancedVisible: boolean) {
      state.advancedVisible = advancedVisible
    },
    [TOGGLE_WILL_MESSAGE_VISIBLE](state: App, willMessageVisible: boolean) {
      state.willMessageVisible = willMessageVisible
    },
    [SET_SCRIPT](state: App, currentScript: ScriptState) {
      state.currentScript = currentScript
    },
    [SET_CURRENT_CONNECTION_ID](state: App, currentConnectionId: string) {
      state.currentConnectionId = currentConnectionId
    },
    [SET_OPEN_AI_HOST](state: App, openAIHost: string) {
      state.openAIAPIHost = openAIHost
    },
    [SET_OPEN_AI_API_KEY](state: App, openAIAPIKey: string) {
      state.openAIAPIKey = openAIAPIKey
    },
    [SET_MODEL](state: App, model: App['model']) {
      state.model = model
    },
    [TOGGLE_ENABLE_AGENT](state: App, enableAgent: boolean) {
      state.enableAgent = enableAgent
    },
    [SET_LOG_LEVEL](state: App, logLevel: LogLevel) {
      state.logLevel = logLevel
    },
    [TOGGLE_SHOW_CONNECTION_LIST](state: App, showConnectionList: boolean) {
      state.showConnectionList = showConnectionList
      localStorage.setItem('showConnectionList', JSON.stringify(state.showConnectionList))
    },
    [SET_DATABASE_FAIL_MESSAGE](state: App, connectDatabaseFailMessage: string) {
      state.connectDatabaseFailMessage = connectDatabaseFailMessage
    },
    [TOGGLE_IGNORE_QOS0_MESSAGE](state: App, ignoreQoS0Message: boolean) {
      state.ignoreQoS0Message = ignoreQoS0Message
    },
    [TOGGLE_TOPIC_WHITESPACE_DETECTION](state: App, topicWhitespaceDetection: boolean) {
      state.topicWhitespaceDetection = topicWhitespaceDetection
    },
    [TOGGLE_DECOMPRESS_GZIP](state: App, decompressGzip: boolean) {
      state.decompressGzip = decompressGzip
    },
    [SET_MAX_PAYLOAD_DISPLAY_SIZE](state: App, maxPayloadDisplaySize: number) {
      state.maxPayloadDisplaySize = maxPayloadDisplaySize
    },
    [TOGGLE_ENABLE_HARDWARE_ACCELERATION](state: App, enableHardwareAcceleration: boolean) {
      state.enableHardwareAcceleration = enableHardwareAcceleration
    },
    [SET_AGENT_PERMISSION_MODE](state: App, agentPermissionMode: 'ask' | 'auto') {
      state.agentPermissionMode = agentPermissionMode
    },
    [SET_AGENT_MAX_STEPS](state: App, agentMaxSteps: number) {
      state.agentMaxSteps = agentMaxSteps
    },
    [SET_AGENT_REASONING](state: App, agentReasoning: AgentReasoning) {
      state.agentReasoning = agentReasoning
    },
    [SET_AGENT_THINKING_DISPLAY](state: App, value: App['agentThinkingDisplay']): void {
      state.agentThinkingDisplay = value
    },
    [SET_AGENT_SUGGESTION](state: App, value: boolean): void {
      state.agentSuggestion = value
    },
    [SET_AGENT_INSTRUCTIONS](state: App, value: App['agentInstructions']): void {
      state.agentInstructions = value
    },
    [SET_BATCH_PUBLISH_ENABLED](state: App, value: boolean): void {
      state.batchPublishEnabled = value
    },
    [SET_BATCH_STORAGE_MODE](state: App, mode: App['batchStorageMode']): void {
      state.batchStorageMode = mode
    },
    [SET_BATCH_MAX_ITEMS](state: App, value: number): void {
      state.batchMaxItems = value
    },
    [SET_BATCH_MAX_BYTES](state: App, value: number): void {
      state.batchMaxBytes = value
    },
  },
  actions: {
    async TOGGLE_THEME({ commit }: any, payload: App) {
      const { settingService } = useServices()
      commit(TOGGLE_THEME, payload.currentTheme)
      settingData.currentTheme = payload.currentTheme
      await settingService.update(payload)
    },
    async TOGGLE_LANG({ commit }: any, payload: App) {
      const { settingService } = useServices()
      commit(TOGGLE_LANG, payload.currentLang)
      settingData.currentLang = payload.currentLang
      await settingService.update(payload)
    },
    async TOGGLE_AUTO_CHECK({ commit }: any, payload: App) {
      const { settingService } = useServices()
      commit(TOGGLE_AUTO_CHECK, payload.autoCheck)
      settingData.autoCheck = payload.autoCheck
      await settingService.update(payload)
    },
    async TOGGLE_AUTO_RESUB({ commit }: any, payload: App) {
      const { settingService } = useServices()
      commit(TOGGLE_AUTO_RESUB, payload.autoResub)
      settingData.autoResub = payload.autoResub
      await settingService.update(payload)
    },
    async TOGGLE_SYNC_OS_THEME({ commit }: any, payload: App) {
      const { settingService } = useServices()
      commit(TOGGLE_SYNC_OS_THEME, payload.syncOsTheme)
      settingData.syncOsTheme = payload.syncOsTheme
      await settingService.update(payload)
    },
    async TOGGLE_MULTI_TOPICS({ commit }: any, payload: App) {
      const { settingService } = useServices()
      commit(TOGGLE_MULTI_TOPICS, payload.multiTopics)
      settingData.multiTopics = payload.multiTopics
      await settingService.update(payload)
    },
    async TOGGLE_JSON_HIGHLIGHT({ commit }: any, payload: App) {
      const { settingService } = useServices()
      commit(TOGGLE_JSON_HIGHLIGHT, payload.jsonHighlight)
      settingData.jsonHighlight = payload.jsonHighlight
      await settingService.update(payload)
    },
    async SET_MAX_RECONNECT_TIMES({ commit }: any, payload: App) {
      const { settingService } = useServices()
      commit(SET_MAX_RECONNECT_TIMES, payload.maxReconnectTimes)
      settingData.maxReconnectTimes = payload.maxReconnectTimes
      await settingService.update(payload)
    },
    async CHANGE_ACTIVE_CONNECTION({ commit }: any, payload: App) {
      commit(CHANGE_ACTIVE_CONNECTION, payload)
    },
    async REMOVE_ACTIVE_CONNECTION({ commit }: any, { id }: { id: string }) {
      commit(REMOVE_ACTIVE_CONNECTION, id)
    },
    async CHANGE_SUBSCRIPTIONS({ commit }: any, payload: App) {
      commit(CHANGE_SUBSCRIPTIONS, payload)
    },
    async SHOW_CLIENT_INFO({ commit }: any, payload: App) {
      commit(SHOW_CLIENT_INFO, payload)
    },
    async SET_CONNECTIONS_TREE({ commit }: any, payload: App) {
      commit(SET_CONNECTIONS_TREE, payload)
    },
    async UNREAD_MESSAGE_COUNT_INCREMENT({ commit }: any, payload: App) {
      commit(UNREAD_MESSAGE_COUNT_INCREMENT, payload)
    },
    async TOGGLE_ADVANCED_VISIBLE({ commit }: any, payload: App) {
      commit(TOGGLE_ADVANCED_VISIBLE, payload.advancedVisible)
    },
    async TOGGLE_WILL_MESSAGE_VISIBLE({ commit }: any, payload: App) {
      commit(TOGGLE_WILL_MESSAGE_VISIBLE, payload.willMessageVisible)
    },
    async SET_SCRIPT({ commit }: any, payload: App) {
      commit(SET_SCRIPT, payload.currentScript)
    },
    async SET_CURRENT_CONNECTION_ID({ commit }: any, currentConnectionId: string) {
      commit(SET_CURRENT_CONNECTION_ID, currentConnectionId)
    },
    async TOGGLE_ENABLE_AGENT({ commit }: any, payload: App) {
      const { settingService } = useServices()
      commit(TOGGLE_ENABLE_AGENT, payload.enableAgent)
      settingData.enableAgent = payload.enableAgent
      await settingService.update(payload)
    },
    async SET_OPEN_AI_HOST({ commit }: any, payload: App) {
      const { settingService } = useServices()
      commit(SET_OPEN_AI_HOST, payload.openAIAPIHost)
      settingData.openAIAPIHost = payload.openAIAPIHost
      await settingService.update(payload)
    },
    async SET_OPEN_AI_API_KEY({ commit, state }: any, payload: App) {
      const { settingService } = useServices()
      commit(SET_OPEN_AI_API_KEY, payload.openAIAPIKey)
      settingData.openAIAPIKey = payload.openAIAPIKey
      // Persist the effective host so changing the key cannot change the fallback on restart.
      if (!initialAIHost) {
        settingData.openAIAPIHost = state.openAIAPIHost
        payload = { ...payload, openAIAPIHost: state.openAIAPIHost }
      }
      await settingService.update(payload)
    },
    async SET_MODEL({ commit }: any, payload: App) {
      const { settingService } = useServices()
      commit(SET_MODEL, payload.model)
      settingData.model = payload.model
      await settingService.update(payload)
    },
    async SET_LOG_LEVEL({ commit }: any, payload: App) {
      const { settingService } = useServices()
      commit(SET_LOG_LEVEL, payload.logLevel)
      settingData.logLevel = payload.logLevel
      // Apply the level to the running logger too, so the change takes effect immediately
      log4js.getLogger().level = payload.logLevel
      await settingService.update(payload)
    },
    TOGGLE_SHOW_CONNECTION_LIST({ commit }: any, payload: App) {
      commit(TOGGLE_SHOW_CONNECTION_LIST, payload.showConnectionList)
    },
    SET_DATABASE_FAIL_MESSAGE({ commit }: any, payload: App) {
      commit(SET_DATABASE_FAIL_MESSAGE, payload.connectDatabaseFailMessage)
    },
    async TOGGLE_IGNORE_QOS0_MESSAGE({ commit }: any, payload: App) {
      const { settingService } = useServices()
      commit(TOGGLE_IGNORE_QOS0_MESSAGE, payload.ignoreQoS0Message)
      settingData.ignoreQoS0Message = payload.ignoreQoS0Message
      await settingService.update(payload)
    },
    TOGGLE_TOPIC_WHITESPACE_DETECTION({ commit }: any, payload: App) {
      commit(TOGGLE_TOPIC_WHITESPACE_DETECTION, payload.topicWhitespaceDetection)
      settingData.topicWhitespaceDetection = payload.topicWhitespaceDetection
      electronStore.set('settings.topicWhitespaceDetection', payload.topicWhitespaceDetection)
    },
    TOGGLE_DECOMPRESS_GZIP({ commit }: any, payload: App) {
      commit(TOGGLE_DECOMPRESS_GZIP, payload.decompressGzip)
      settingData.decompressGzip = payload.decompressGzip
      electronStore.set('settings.decompressGzip', payload.decompressGzip)
    },
    SET_MAX_PAYLOAD_DISPLAY_SIZE({ commit }: any, payload: App) {
      const normalizedValue = normalizeMaxPayloadDisplaySize(payload.maxPayloadDisplaySize)
      commit(SET_MAX_PAYLOAD_DISPLAY_SIZE, normalizedValue)
      electronStore.set('settings.maxPayloadDisplaySize', normalizedValue)
    },
    TOGGLE_ENABLE_HARDWARE_ACCELERATION({ commit }: any, payload: App) {
      commit(TOGGLE_ENABLE_HARDWARE_ACCELERATION, payload.enableHardwareAcceleration)
      settingData.enableHardwareAcceleration = payload.enableHardwareAcceleration
      electronStore.set(ENABLE_HARDWARE_ACCELERATION_SETTING_KEY, payload.enableHardwareAcceleration)
    },
    SET_AGENT_PERMISSION_MODE({ commit }: any, payload: App) {
      commit(SET_AGENT_PERMISSION_MODE, payload.agentPermissionMode)
      electronStore.set('settings.agentPermissionMode', payload.agentPermissionMode)
    },
    SET_AGENT_MAX_STEPS({ commit }: any, payload: App) {
      const normalizedValue = normalizeAgentMaxSteps(payload.agentMaxSteps)
      commit(SET_AGENT_MAX_STEPS, normalizedValue)
      electronStore.set('settings.agentMaxSteps', normalizedValue)
    },
    SET_AGENT_REASONING({ commit }: any, payload: App) {
      const normalizedValue = normalizeAgentReasoning(payload.agentReasoning)
      commit(SET_AGENT_REASONING, normalizedValue)
      electronStore.set('settings.agentReasoning', normalizedValue)
    },
    /**
     * One-off startup fix-up: model ids saved before reasoning became a setting carried a `-thinking`
     * suffix. The suffix is dropped, and thinking stays on (High) unless the user picked a level.
     * Dispatched once from `main.ts`, before the UI mounts.
     */
    async MIGRATE_LEGACY_AGENT_REASONING({ state, dispatch }: any) {
      const migration = migrateLegacyThinkingModel(state.model, electronStore.get('settings.agentReasoning'))
      if (!migration.migrated) return

      await dispatch('SET_MODEL', { model: migration.model })
      if (migration.agentReasoning) await dispatch('SET_AGENT_REASONING', { agentReasoning: migration.agentReasoning })
    },
    // eslint-disable-next-line @typescript-eslint/explicit-module-boundary-types
    [SET_AGENT_THINKING_DISPLAY]({ commit }: any, payload: App): void {
      commit(SET_AGENT_THINKING_DISPLAY, payload.agentThinkingDisplay)
      electronStore.set('settings.agentThinkingDisplay', payload.agentThinkingDisplay)
    },
    // eslint-disable-next-line @typescript-eslint/explicit-module-boundary-types
    [SET_AGENT_SUGGESTION]({ commit }: any, payload: App): void {
      commit(SET_AGENT_SUGGESTION, payload.agentSuggestion)
      electronStore.set('settings.agentSuggestion', payload.agentSuggestion)
    },
    // eslint-disable-next-line @typescript-eslint/explicit-module-boundary-types
    [SET_AGENT_INSTRUCTIONS]({ commit }: any, payload: App): void {
      const normalizedValue = normalizeAgentInstructions(payload.agentInstructions)
      commit(SET_AGENT_INSTRUCTIONS, normalizedValue)
      electronStore.set('settings.agentInstructions', normalizedValue)
    },
    // eslint-disable-next-line @typescript-eslint/explicit-module-boundary-types
    [SET_BATCH_PUBLISH_ENABLED]({ commit }: any, payload: App): void {
      commit(SET_BATCH_PUBLISH_ENABLED, payload.batchPublishEnabled)
      electronStore.set('settings.batchPublishEnabled', payload.batchPublishEnabled)
    },
    // eslint-disable-next-line @typescript-eslint/explicit-module-boundary-types
    [SET_BATCH_STORAGE_MODE]({ commit }: any, payload: App): void {
      const normalizedValue = normalizeBatchStorageMode(payload.batchStorageMode)
      if (normalizedValue !== payload.batchStorageMode) return
      commit(SET_BATCH_STORAGE_MODE, normalizedValue)
      electronStore.set('settings.batchStorageMode', normalizedValue)
    },
    // eslint-disable-next-line @typescript-eslint/explicit-module-boundary-types
    [SET_BATCH_MAX_ITEMS]({ commit }: any, payload: App): void {
      const normalizedValue = normalizeBatchMaxItems(payload.batchMaxItems)
      if (normalizedValue !== payload.batchMaxItems) return
      commit(SET_BATCH_MAX_ITEMS, normalizedValue)
      electronStore.set('settings.batchMaxItems', normalizedValue)
    },
    // eslint-disable-next-line @typescript-eslint/explicit-module-boundary-types
    [SET_BATCH_MAX_BYTES]({ commit }: any, payload: App): void {
      const normalizedValue = normalizeBatchMaxBytes(payload.batchMaxBytes)
      if (normalizedValue !== payload.batchMaxBytes) return
      commit(SET_BATCH_MAX_BYTES, normalizedValue)
      electronStore.set('settings.batchMaxBytes', normalizedValue)
    },
  },
}

export default app
