<template>
  <transition name="agent-pop" @after-leave="closingFull = false">
    <div
      v-show="showAgent"
      id="agent"
      class="agent-panel"
      :class="{ 'is-full': mode === 'full', 'is-empty': isEmpty, 'is-narrow': isNarrow, 'is-dragging': dragging }"
      :style="panelStyle"
      @keydown.esc="onEsc"
      @dragenter.prevent="onDragEnter"
      @dragover.prevent
      @dragleave="onDragLeave"
      @drop.prevent="onDrop"
    >
      <div v-if="fileDropActive" class="drop-overlay">
        <div class="drop-overlay-text">{{ $t('agent.attachments.dropHere') }}</div>
      </div>
      <template v-if="mode === 'float'">
        <div
          v-for="edge in edges"
          :key="edge"
          class="float-handle"
          :class="`edge-${edge}`"
          @mousedown.prevent="startFloatResize(edge, $event)"
        ></div>
      </template>
      <div class="agent-body">
        <agent-sidebar
          v-if="mode === 'full'"
          :class="{ 'is-collapsed': historyCollapsed, 'is-resizing': historyResizing }"
          :style="{ width: `${historyCollapsed ? 0 : historyWidth}px`, '--agent-history-inner': `${historyWidth}px` }"
          :conversations="conversations"
          :active-id="conversationId"
          :running-id="runningConversationId"
          @new-chat="newConversation"
          @select="selectConversation"
          @rename="renameConversation"
          @delete="deleteConversation"
        />
        <div
          v-if="mode === 'full' && !historyCollapsed"
          class="history-resize"
          :title="$t('agent.resize')"
          @mousedown.prevent="startHistoryResize"
        ></div>
        <div class="chat" @click="showHistory = false">
          <agent-header
            :mode="mode"
            :conversation-title="currentTitle"
            :sidebar-collapsed="historyCollapsed"
            :can-export="messages.length > 0"
            @mousedown.native="startFloatDrag"
            @history="toggleHistory"
            @new-chat="newConversation"
            @export="exportConversation"
            @toggle-full="toggleFull"
            @toggle-sidebar="toggleSidebar"
            @close="closePanel"
            @rename="renameActiveConversation"
          />

          <!-- History dropdown (float mode) -->
          <div v-if="showHistory && mode === 'float'" class="history-dropdown" @click.stop>
            <button class="new-chat" @click="newConversation">
              <i class="el-icon-plus"></i>
              {{ $t('agent.newChat') }}
            </button>
            <div
              v-for="conversation in conversations"
              :key="conversation.id"
              class="conv"
              :class="{ active: conversation.id === conversationId }"
              @click="selectConversation(conversation.id)"
            >
              <span :title="conversation.title || $t('agent.untitled')">{{
                conversation.title || $t('agent.untitled')
              }}</span>
              <i v-if="conversation.id === runningConversationId" class="live el-icon-loading"></i>
            </div>
          </div>

          <h2 v-if="isEmpty" class="welcome-title">{{ $t('agent.welcomeTitle') }}</h2>
          <agent-messages
            v-show="!isEmpty"
            ref="messages"
            :messages="messages"
            :streaming-message="streamingMessage"
            :is-sending="isSending"
            :connection-names="connectionNames"
            :error-message="errorMessage"
            :compacting="compacting"
            @load-more="loadMoreMessages"
            @approve="handleApproval"
            @continue="handleContinue"
            @regenerate="regenerate"
            @retry="regenerate"
            @copy="copyText"
            @view="viewConnection"
          />

          <agent-credential-card
            v-if="showAgent && credentialPrompt"
            :key="credentialPrompt.toolCallId"
            :prompt="credentialPrompt"
            @decide="handleCredentials"
          />
          <agent-composer
            v-show="!credentialPrompt"
            ref="composer"
            v-model="currentPublishMsg"
            :disabled="isSending || isResponseStream || compacting"
            :is-response-streaming="isResponseStream"
            :permission-mode="permissionMode"
            :connection-name="currentConnectionName"
            :connected="currentConnected"
            :model="model"
            :agent-reasoning="agentReasoning"
            :connections="connectionMentions"
            :current-connection-id="currentConnectionId"
            :context-tokens="contextTokens"
            :context-window="contextWindow"
            :context-estimated="contextEstimated"
            :context-usage="reportedUsage || null"
            :can-compact="canCompact"
            :compacting="compacting"
            :suggestion="agentSuggestion ? suggestion : ''"
            :queued-messages="queuedMessages"
            :queue-paused="!!activeQueue && activeQueue.paused"
            @mention-open="refreshConnectionsQuietly"
            @send="sendMessage"
            @enqueue="enqueueMessage"
            @resume-queue="resumeQueue"
            @remove-queued="removeQueuedMessage"
            @clear-queue="clearQueuedMessages"
            @compact-now="compactNow"
            @abort-response="abortAIResponse"
            @update:permissionMode="setPermissionMode"
            @update:model="setModel"
            @update:agentReasoning="setReasoning"
            @open-settings="goToSettings"
          />
          <agent-welcome v-if="isEmpty" @suggest="sendMessage" />
        </div>
      </div>
    </div>
  </transition>
</template>

<script lang="ts">
import { Component, Vue, Watch } from 'vue-property-decorator'
import { Getter } from 'vuex-class'
import fs from 'fs'
import path from 'path'
import { app, dialog, getCurrentWindow } from '@electron/remote'
import { getAgentMessageId } from '@/utils/idGenerator'
import useServices from '@/database/useServices'
import AgentHeader from './AgentHeader.vue'
import AgentSidebar from './AgentSidebar.vue'
import AgentMessages from './AgentMessages.vue'
import AgentComposer from './AgentComposer.vue'
import AgentCredentialCard from './AgentCredentialCard.vue'
import AgentWelcome from './AgentWelcome.vue'
import { AgentAttachmentPart, AgentContextUsage, AgentMessage, AgentMessagePart } from '@/types/agent'
import { MQTTXAgent } from '@/utils/ai/agent/MQTTXAgent'
import {
  compactHistory,
  estimateTokens,
  getContextWindow,
  isContextOverflowError,
  KEEP_RECENT_TURNS,
  readImageForEstimate,
} from '@/utils/ai/agent/contextBudget'
import { loadSystemPrompt, supportsImages } from '@/utils/ai/models'
import { compactionPartOf, setToolState, toHistoryMessages } from '@/utils/ai/agent/messageParts'
import { describeAgentError } from '@/utils/ai/agent/errors'
import { deleteConversationFiles } from '@/utils/ai/agent/files'
import { conversationToMarkdown, sanitizeExportFilename } from '@/utils/ai/agent/exportMarkdown'
import { materializeAttachments, OutgoingMessage } from '@/utils/ai/agent/attachments'
import { ApprovalGate } from '@/utils/ai/agent/approval'
import type { ApprovalDecision, PermissionMode } from '@/utils/ai/agent/approval'
import type { AgentReasoning } from '@/utils/ai/reasoning'
import { isConnectionConnected } from '@/utils/ai/agent/mentions'
import type { ConnectionMention } from '@/utils/ai/agent/mentions'
import { connectionBridge } from '@/utils/ai/agent/connectionBridge'
import { createCredentialPrompt, CredentialPrompt } from '@/utils/ai/agent/credentialPrompt'
import type { AgentToolDeps, CredentialRequest } from '@/utils/ai/agent/tools/types'
import { globalEventBus } from '@/utils/globalEventBus'
import {
  AGENT_ROUTE_NAME,
  agentRouteLocation,
  isAgentRoute,
  leaveFullScreenTarget,
  panelModeForRoute,
  previousLocationForRoute,
} from '@/utils/ai/agent/agentRoute'
import {
  isAutoConfirmedInSession,
  readSessionPermissionMode,
  rememberAutoConfirmed,
  resolveInitialPermissionMode,
  writeSessionPermissionMode,
} from '@/utils/ai/agent/permissionMode'
import type { Route } from 'vue-router'
import {
  clampFloatRect,
  defaultFloatRect,
  moveFloatRect,
  resizeFloatRect,
  FloatRect,
  ResizeEdge,
} from '@/utils/ai/agent/floatRect'
import { trackDrag } from '@/utils/trackDrag'

type Conversation = { id: string; title: string; updateAt: string }
type ReplyOutcome = 'complete' | 'pause' | 'retry'
type MessageQueue = { items: OutgoingMessage[]; paused: boolean }

const CONNECTION_CHANGE_TOOLS = new Set([
  'create_connection',
  'create_zero_emqx_connection',
  'update_connection',
  'delete_connection',
])

@Component({
  components: { AgentHeader, AgentSidebar, AgentMessages, AgentComposer, AgentCredentialCard, AgentWelcome },
})
export default class AgentPanel extends Vue {
  @Getter('openAIAPIHost') private openAIAPIHost!: string
  @Getter('openAIAPIKey') private openAIAPIKey!: string
  @Getter('model') private model!: App['model']
  @Getter('currentLang') private currentLang!: Language
  @Getter('agentPermissionMode') private defaultPermissionMode!: PermissionMode
  @Getter('agentMaxSteps') private agentMaxSteps!: number
  @Getter('agentReasoning') private agentReasoning!: AgentReasoning
  @Getter('agentSuggestion') private agentSuggestion!: boolean
  @Getter('activeConnection') private activeConnection!: ActiveConnection

  // Full screen is the Agent route; the float window is a local flag. The panel is a singleton in
  // Home.vue so a running reply, approval or stream keeps working when the mode changes.
  private floatOpen = false
  private exitingFull: 'float' | 'close' | null = null
  /** Keeps the full screen layout while the closing animation plays, so the page does not shrink first */
  private closingFull = false
  private previousLocation: string | null = null
  private floatRect: FloatRect = defaultFloatRect({ width: window.innerWidth, height: window.innerHeight })
  private dragging = false
  private edges: ResizeEdge[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']
  private historyWidth = 220
  private historyCollapsed = false
  // Dragging the edge resizes immediately; only the toggle animates the width
  private historyResizing = false
  private stopDragging: (() => void) | null = null
  // window.innerWidth is not reactive, so the full page width follows this copy
  private windowWidth = window.innerWidth
  private conversations: Conversation[] = []
  private conversationId: string | null = null
  private messages: AgentMessage[] = []
  private page = 1
  private hasMore = true
  private isLoading = false
  private currentPublishMsg = ''
  private isSending = false
  private isResponseStream = false
  private streamingMessage: AgentMessage | null = null
  private errorMessage: string | null = null
  /** A summary of the older turns is being written before this reply starts */
  private compacting = false
  /** One reply may be retried once after a context overflow, with a forced compaction */
  private overflowRetried = false
  /** Set when the user stops the reply while its history is still being prepared, before the request starts */
  private startCancelled = false
  /** Estimated tokens of the conversation on screen, until one of its replies reports its own count */
  private estimatedTokens = 0
  /** What the last reply reported, per conversation; only in memory, never stored */
  private usageByConversation: Record<string, AgentContextUsage> = {}
  /** Unsent files and drafts stay in memory and belong to their original chat. */
  private drafts = new Map<string, OutgoingMessage>()
  private queues: Record<string, MessageQueue> = {}
  /** What to ask next, written by the model after a reply and shown in the empty input */
  private suggestion = ''
  private credentialQueue: CredentialPrompt[] = []
  private connections: Pick<ConnectionModel, 'id' | 'name' | 'host' | 'port'>[] = []
  private permissionMode: PermissionMode = 'ask'
  private autoConfirmed = false
  private showHistory = false
  private dragDepth = 0
  private lastStatus: { open: boolean; running: boolean; awaiting: boolean } | null = null

  private aiAgent: MQTTXAgent | null = null
  private gate = new ApprovalGate()
  private allowedTools = new Set<string>()
  private pendingStreamMessage: AgentMessage | null = null
  private updateFrame: number | null = null
  // The open "needs approval" notification, closed once nothing waits anymore
  private awaitingNotice: { close: () => void } | null = null
  private namesSyncedFor = new Set<string>()

  /** Shows the start page: the title, the composer and the suggestions */
  get isEmpty(): boolean {
    return this.messages.length === 0 && !this.isLoading && !this.isSending && !this.streamingMessage
  }

  /** Context window of the model in use, for the meter in the composer */
  get contextWindow(): number {
    return getContextWindow(this.model)
  }

  /** Tokens the system prompt takes in every request */
  get systemTokens(): number {
    return estimateTokens(loadSystemPrompt(this.currentLang))
  }

  /** Tokens in the context of the conversation on screen, for the meter in the composer */
  get contextTokens(): number {
    return this.reportedUsage?.totalTokens ?? this.estimatedTokens
  }

  /** Whether the count is an estimate instead of what a provider reported */
  get contextEstimated(): boolean {
    return this.reportedUsage === undefined
  }

  /** What the last reply of the conversation on screen reported, when it reported anything */
  private get reportedUsage(): AgentContextUsage | undefined {
    return this.conversationId ? this.usageByConversation[this.conversationId] : undefined
  }

  /** Manual compaction makes sense once there are turns beyond the kept window */
  get canCompact(): boolean {
    const userTurns = this.messages.filter((message) => message.role === 'user').length
    return userTurns > KEEP_RECENT_TURNS || this.hasMore
  }

  /** The route is the only source of full screen; the float window is a local flag */
  get isFullRoute(): boolean {
    return isAgentRoute(this.$route.name)
  }

  get mode(): 'float' | 'full' {
    return this.closingFull ? 'full' : panelModeForRoute(this.$route.name)
  }

  get showAgent(): boolean {
    return this.isFullRoute || this.floatOpen
  }

  get panelStyle(): Record<string, string> {
    if (this.mode === 'full') return {}
    const { x, y, width, height } = this.floatRect
    return { left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px` }
  }

  get isNarrow(): boolean {
    const width = this.mode === 'full' ? this.windowWidth : this.floatRect.width
    return width < 420
  }

  get currentTitle(): string {
    return this.conversations.find((conversation) => conversation.id === this.conversationId)?.title || ''
  }

  get runningConversationId(): string | null {
    return this.isResponseStream ? this.conversationId : null
  }

  get currentConnectionName(): string {
    return connectionBridge.current()?.record.name || ''
  }

  get currentConnected(): boolean {
    return isConnectionConnected(this.activeConnection, this.currentConnectionId)
  }

  /** Id of the connection the user is looking at, so its mention is listed first */
  get currentConnectionId(): string {
    return connectionBridge.current()?.connectionId ?? ''
  }

  /** Id -> name, for the tool steps and the chips of sent messages */
  get connectionNames(): Record<string, string> {
    return this.connections.reduce<Record<string, string>>((names, connection) => {
      if (connection.id) names[connection.id] = connection.name
      return names
    }, {})
  }

  /** The connections the `@` menu offers, with the live state shown by its dot */
  get connectionMentions(): ConnectionMention[] {
    return this.connections
      .filter((connection) => Boolean(connection.id))
      .map((connection) => ({
        id: connection.id as string,
        name: connection.name,
        host: connection.host,
        port: connection.port,
        connected: isConnectionConnected(this.activeConnection, connection.id as string),
      }))
  }

  get credentialPrompt(): CredentialPrompt | undefined {
    return this.credentialQueue[0]
  }

  // Parallel tool calls share one input area. Only a decision crosses the approval gate.
  private async requestCredentials(
    gate: ApprovalGate,
    draft: ConnectionModel,
    changedBroker: boolean,
    options: CredentialRequest,
  ): Promise<boolean> {
    if (gate !== this.gate || this.startCancelled) return false
    const prompt = createCredentialPrompt(draft, changedBroker, options)
    this.credentialQueue.push(prompt)
    this.dragDepth = 0
    try {
      const decision = await gate.request(options.toolCallId)
      return decision === 'once' && gate === this.gate && !this.startCancelled
    } finally {
      this.credentialQueue = this.credentialQueue.filter((item) => item !== prompt)
    }
  }

  private handleCredentials(decision: 'once' | 'deny') {
    if (this.credentialPrompt) this.gate.decide(this.credentialPrompt.toolCallId, decision)
  }

  private buildDeps(gate: ApprovalGate, conversationId?: string): AgentToolDeps {
    return {
      bridge: connectionBridge,
      requestCredentials: (draft, changedBroker, options) =>
        this.requestCredentials(gate, draft, changedBroker, options),
      services: useServices(),
      store: this.$store as any,
      router: this.$router as any,
      getPermissionMode: () => this.permissionMode,
      getConversationId: () => conversationId ?? '',
    }
  }

  // ---------- panel shell ----------

  /**
   * The entry decides the mode: the Leftbar, Cmd/Ctrl+J and the full screen button open the Agent
   * page; the Agent buttons on the connection and script pages open the float window
   */
  public open(mode: 'float' | 'full'): void {
    // Reopening during the closing animation must not keep the full screen layout
    this.closingFull = false
    const wasOpen = this.showAgent
    if (mode === 'full') {
      this.floatOpen = false
      if (!this.isFullRoute) {
        this.$router.push(agentRouteLocation(this.conversationId)).catch(() => undefined)
      }
    } else {
      this.floatOpen = true
    }
    if (!wasOpen) this.loadConversations()
    this.emitStatus()
    // Focus the composer when the window opens, but not when it only changed mode
    if (!wasOpen && !this.credentialPrompt) {
      this.$nextTick(() => (this.$refs.composer as AgentComposer | undefined)?.focus())
    }
  }

  public closePanel(): void {
    if (this.isFullRoute) {
      this.exitFullScreen('close')
      return
    }
    this.floatOpen = false
    this.emitStatus()
  }

  /**
   * Leaves the Agent page for the page the user came from. `float` keeps the panel open as the float
   * window; `close` hides it.
   */
  private exitFullScreen(intent: 'float' | 'close'): void {
    this.exitingFull = intent
    if (intent === 'close') {
      this.floatOpen = false
      this.closingFull = true
    }
    const target = leaveFullScreenTarget(this.previousLocation)
    this.previousLocation = null
    this.$router.push(target).catch(() => undefined)
  }

  /** Closes the panel and goes to another page, used when the Agent needs a key or a settings change */
  private closeAndGo(location: { name: string }): void {
    this.floatOpen = false
    if (this.isFullRoute) {
      this.exitingFull = 'close'
      this.closingFull = true
      this.previousLocation = null
    }
    this.$router.push(location).catch(() => undefined)
  }

  private toggleFull() {
    if (this.isFullRoute) {
      this.exitFullScreen('float')
    } else {
      this.open('full')
    }
  }

  private restoreWidth() {
    const historyWidth = Number(localStorage.getItem('agentHistoryWidth'))
    if (historyWidth >= 180) this.historyWidth = historyWidth
    this.historyCollapsed = localStorage.getItem('agentHistoryCollapsed') === 'true'
  }

  private loadFloatRect(): FloatRect {
    const viewport = this.getViewport()
    try {
      const stored = localStorage.getItem('agentFloatRect')
      if (stored) {
        const rect = JSON.parse(stored) as Partial<FloatRect>
        if (['x', 'y', 'width', 'height'].every((key) => typeof rect[key as keyof FloatRect] === 'number')) {
          return clampFloatRect(rect as FloatRect, viewport)
        }
      }
    } catch {
      // fall back to the default position
    }
    return clampFloatRect(defaultFloatRect(viewport), viewport)
  }

  private toggleSidebar() {
    this.historyCollapsed = !this.historyCollapsed
    localStorage.setItem('agentHistoryCollapsed', String(this.historyCollapsed))
  }

  /** Dragging the history edge resizes it; dragging it nearly shut hides it, dragging back reopens it */
  private startHistoryResize(event: MouseEvent) {
    const startWidth = this.historyWidth
    this.historyResizing = true
    this.stopDragging = trackDrag(
      event,
      (dx) => {
        const width = startWidth + dx
        this.historyCollapsed = width < 120
        if (!this.historyCollapsed) this.historyWidth = Math.min(360, Math.max(180, width))
      },
      () => {
        this.historyResizing = false
        localStorage.setItem('agentHistoryWidth', String(this.historyWidth))
        localStorage.setItem('agentHistoryCollapsed', String(this.historyCollapsed))
      },
    )
  }

  // ---------- file drop ----------

  get fileDropActive(): boolean {
    return this.dragDepth > 0
  }

  private hasDraggedFiles(event: DragEvent): boolean {
    return Array.from(event.dataTransfer?.types ?? []).includes('Files')
  }

  private onDragEnter(event: DragEvent) {
    if (!this.credentialPrompt && this.hasDraggedFiles(event)) this.dragDepth += 1
  }

  private onDragLeave() {
    this.dragDepth = Math.max(0, this.dragDepth - 1)
  }

  private onDrop(event: DragEvent) {
    this.dragDepth = 0
    if (this.credentialPrompt) return
    const files = Array.from(event.dataTransfer?.files ?? [])
    if (files.length) (this.$refs.composer as AgentComposer | undefined)?.addFiles(files)
  }

  private onEsc() {
    if ((document.activeElement as HTMLElement)?.closest('.approval')) return
    if (this.isFullRoute) {
      this.exitFullScreen('float')
    } else {
      this.closePanel()
    }
  }

  private getViewport() {
    return { width: window.innerWidth, height: window.innerHeight }
  }

  /** Drags the float window by its title bar; buttons and inputs keep their own behavior */
  private startFloatDrag(event: MouseEvent) {
    if (this.mode !== 'float') return
    if ((event.target as HTMLElement).closest('button, input, textarea, a, .el-dropdown')) return
    event.preventDefault()
    const start = { ...this.floatRect }
    this.dragging = true
    this.stopDragging = trackDrag(
      event,
      (dx, dy) => {
        this.floatRect = moveFloatRect(start, dx, dy, this.getViewport())
      },
      () => {
        this.dragging = false
        localStorage.setItem('agentFloatRect', JSON.stringify(this.floatRect))
      },
    )
  }

  private startFloatResize(edge: ResizeEdge, event: MouseEvent) {
    const start = { ...this.floatRect }
    this.dragging = true
    this.stopDragging = trackDrag(
      event,
      (dx, dy) => {
        this.floatRect = resizeFloatRect(start, edge, dx, dy, this.getViewport())
      },
      () => {
        this.dragging = false
        localStorage.setItem('agentFloatRect', JSON.stringify(this.floatRect))
      },
    )
  }

  private toggleHistory() {
    this.showHistory = !this.showHistory
  }

  private emitStatus() {
    const awaiting = this.hasAwaitingApproval
    const open = this.showAgent
    const running = this.isResponseStream
    // The status dot and the notice only depend on these values, so an unchanged status is not broadcast again
    if (
      this.lastStatus &&
      this.lastStatus.open === open &&
      this.lastStatus.running === running &&
      this.lastStatus.awaiting === awaiting
    ) {
      return
    }
    this.lastStatus = { open, running, awaiting }
    globalEventBus.emit('agent:status', { running, awaiting })
    if (awaiting && !open && !this.awaitingNotice) {
      this.awaitingNotice = this.$notify({
        title: this.$t(this.awaitingCredentials ? 'agent.credentialCard.waiting' : 'agent.needsApproval') as string,
        message: '',
        type: 'warning',
        duration: 6000,
        offset: 30,
        onClick: () => this.open(this.mode),
      })
    }
    if ((!awaiting || open) && this.awaitingNotice) {
      this.awaitingNotice.close()
      this.awaitingNotice = null
    }
  }

  get awaitingCredentials(): boolean {
    return !!this.streamingMessage?.parts?.some((part) => part.type === 'tool' && part.state === 'awaiting-credentials')
  }

  get hasAwaitingApproval(): boolean {
    return (
      this.awaitingCredentials ||
      !!this.streamingMessage?.parts?.some((part) => part.type === 'tool' && part.state === 'awaiting-approval')
    )
  }

  // ---------- conversations ----------

  private async loadConversations() {
    const { agentConversationService } = useServices()
    this.conversations = (await agentConversationService.list()) as Conversation[]
    if (!this.conversations.length) {
      const created = await agentConversationService.create('')
      this.conversations = [created as Conversation]
    }
    // A reload or a deep link on /agent/<id> asks for one specific conversation
    const requested = this.isFullRoute ? (this.$route.params.conversationId as string | undefined) : undefined
    if (requested && this.conversations.some((c) => c.id === requested)) {
      this.activateConversation(requested)
    } else if (!this.conversationId || !this.conversations.some((c) => c.id === this.conversationId)) {
      this.activateConversation(this.conversations[0].id)
    }
    this.updateRouteConversation()
    await this.loadMessages({ reset: true })
  }

  /** Mirrors the active conversation into the URL while the Agent page is open */
  private updateRouteConversation(): void {
    if (!this.isFullRoute || !this.conversationId) return
    const requested = this.$route.params.conversationId as string | undefined
    if (requested === this.conversationId) return
    this.$router.replace(agentRouteLocation(this.conversationId)).catch(() => undefined)
  }

  @Watch('$route')
  private async onRouteChange(to: Route, from: Route) {
    const wasFull = from.name === AGENT_ROUTE_NAME
    const isFull = isAgentRoute(to.name)
    if (isFull && !wasFull) {
      // Remember where the full page was opened from, to return there on exit
      this.previousLocation = previousLocationForRoute(from)
    }
    if (wasFull && !isFull) {
      // Another page replaced the full Agent: shrink to the float window unless the exit meant to close
      this.floatOpen = this.exitingFull !== 'close'
      this.exitingFull = null
    }
    this.emitStatus()
    if (isFull) {
      const requested = to.params.conversationId as string | undefined
      if (requested && requested !== this.conversationId && this.conversations.some((c) => c.id === requested)) {
        await this.selectConversation(requested)
      }
      this.updateRouteConversation()
    }
  }

  private activateConversation(id: string) {
    if (this.conversationId === id) return
    const composer = this.$refs.composer as AgentComposer | undefined
    if (this.conversationId) {
      this.stopRun()
      const draft = composer?.snapshotDraft()
      if (draft) this.drafts.set(this.conversationId, draft)
      composer?.restoreDraft(this.drafts.get(id) ?? null)
      this.drafts.delete(id)
    }
    this.conversationId = id
    this.errorMessage = null
    this.suggestion = ''
    this.showHistory = false
    this.estimatedTokens = 0
  }

  private async newConversation() {
    this.stopRun()
    const { agentConversationService } = useServices()
    const created = (await agentConversationService.create('')) as Conversation
    this.conversations.unshift(created)
    this.activateConversation(created.id)
    this.messages = []
    this.page = 1
    this.hasMore = true
    void this.refreshContextUsage()
    this.updateRouteConversation()
  }

  private async selectConversation(id: string) {
    if (id === this.conversationId) return
    this.activateConversation(id)
    await this.loadMessages({ reset: true })
    this.updateRouteConversation()
  }

  private async deleteConversation(id: string) {
    try {
      await this.$confirm(this.$t('agent.deleteConfirm') as string, this.$t('common.warning') as string, {
        type: 'warning',
      })
    } catch {
      return
    }
    if (this.conversationId === id) this.stopRun()
    const { agentConversationService } = useServices()
    await agentConversationService.delete(id)
    await deleteConversationFiles(id)
    this.conversations = this.conversations.filter((conversation) => conversation.id !== id)
    if (!this.conversations.length) {
      await this.newConversation()
    } else if (this.conversationId === id) {
      await this.selectConversation(this.conversations[0].id)
    }
    this.drafts.delete(id)
    this.$delete(this.queues, id)
    this.$delete(this.usageByConversation, id)
  }

  private async renameConversation(id: string) {
    const current = this.conversations.find((conversation) => conversation.id === id)
    try {
      const result = (await this.$prompt(this.$t('agent.renamePrompt') as string, this.$t('agent.rename') as string, {
        inputValue: current?.title || '',
      })) as unknown as { value: string }
      await this.applyRename(id, ((result.value as string) || '').slice(0, 80))
    } catch {
      // cancelled
    }
  }

  private renameActiveConversation() {
    if (this.conversationId) this.renameConversation(this.conversationId)
  }

  private async applyRename(id: string, title: string) {
    const { agentConversationService } = useServices()
    await agentConversationService.rename(id, title)
    const conversation = this.conversations.find((item) => item.id === id)
    if (conversation) conversation.title = title
  }

  private stopRun() {
    this.abortAIResponse()
    this.aiAgent = null
    this.gate = new ApprovalGate()
    this.allowedTools = new Set<string>()
    this.isLoading = false
    this.compacting = false
    this.resetResponseState()
  }

  private setPermissionMode(mode: PermissionMode) {
    if (mode === 'auto' && !this.autoConfirmed) {
      this.$confirm(this.$t('agent.autoConfirm') as string, this.$t('common.warning') as string, {
        type: 'warning',
      })
        .then(() => {
          this.autoConfirmed = true
          rememberAutoConfirmed()
          this.applyPermissionMode('auto')
        })
        .catch(() => undefined)
      return
    }
    this.applyPermissionMode(mode)
  }

  /** Applies the mode and remembers it for this session, so a reload keeps it */
  private applyPermissionMode(mode: PermissionMode) {
    this.permissionMode = mode
    writeSessionPermissionMode(mode)
  }

  /** The settings default applies only while this session has not picked a mode itself */
  @Watch('defaultPermissionMode')
  private onDefaultPermissionModeChange(mode: PermissionMode) {
    if (readSessionPermissionMode() === null) this.permissionMode = mode
  }

  private setModel(model: App['model']) {
    this.$store.dispatch('SET_MODEL', { model })
  }

  private setReasoning(agentReasoning: AgentReasoning) {
    this.$store.dispatch('SET_AGENT_REASONING', { agentReasoning })
  }

  /** The float window would cover the settings form, so the panel closes in both modes */
  private goToSettings() {
    this.closeAndGo({ name: 'Settings' })
  }

  private viewConnection(connectionId: string) {
    // Leaving the Agent route turns the full page into the float window
    this.$router.push(`/recent_connections/${connectionId}`).catch(() => undefined)
  }

  private copyText(text: string) {
    navigator.clipboard?.writeText(text)
    this.$message.success(this.$tc('common.copied'))
  }

  get activeQueue(): MessageQueue | undefined {
    return this.conversationId ? this.queues[this.conversationId] : undefined
  }

  get queuedMessages(): OutgoingMessage[] {
    return this.activeQueue?.items ?? []
  }

  private enqueueMessage(outgoing: OutgoingMessage) {
    if (!this.conversationId) return
    if (!this.activeQueue) {
      this.$set(this.queues, this.conversationId, { items: [], paused: this.startCancelled })
    }
    this.queuedMessages.push(outgoing)
  }

  private pauseQueue() {
    if (this.activeQueue) this.activeQueue.paused = true
  }

  private resumeQueue() {
    if (!this.activeQueue || this.isSending || this.isResponseStream || this.compacting) return
    this.activeQueue.paused = false
    return this.sendNextQueued()
  }

  private removeQueuedMessage(index: number) {
    this.queuedMessages.splice(index, 1)
    if (!this.queuedMessages.length) this.clearQueuedMessages()
  }

  private clearQueuedMessages() {
    if (this.conversationId) this.$delete(this.queues, this.conversationId)
  }

  private async sendNextQueued() {
    const queue = this.activeQueue
    if (!queue || queue.paused || !queue.items.length) return
    try {
      await this.submitMessage(queue.items[0], queue)
    } catch (error) {
      queue.paused = true
      if (this.activeQueue === queue) this.$message.error(describeAgentError(error))
    }
  }

  /** Exports the active conversation as a clean Markdown file */
  private async exportConversation() {
    if (!this.conversationId) return
    const { agentMessageService } = useServices()
    const allMessages = ((await agentMessageService.getAll(this.conversationId)) ?? this.messages) as AgentMessage[]
    if (!allMessages.length) return

    const markdown = conversationToMarkdown(this.currentTitle, allMessages, {
      untitled: this.$t('agent.untitled') as string,
      thinking: this.$t('agent.thought') as string,
      compacted: this.$t('agent.compacted') as string,
    })
    const result = await dialog.showSaveDialog(getCurrentWindow(), {
      defaultPath: path.join(app.getPath('downloads'), sanitizeExportFilename(this.currentTitle)),
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    })
    if (result.canceled || !result.filePath) return
    let targetPath = result.filePath
    if (!targetPath.toLowerCase().endsWith('.md')) targetPath += '.md'
    try {
      await fs.promises.writeFile(targetPath, markdown, 'utf8')
      this.$message.success(this.$tc('agent.exportSuccess'))
    } catch (error) {
      this.$message.error(`${this.$tc('agent.exportFailed')}: ${(error as Error).message}`)
    }
  }

  /** Lets the user manually compact earlier turns from the context popover */
  private async compactNow() {
    const id = this.conversationId
    if (this.compacting || this.isSending || this.isResponseStream || !id) return
    if (!(await this.checkAPIKey()) || id !== this.conversationId) return
    const agent = this.initializeAgent()
    this.compacting = true
    try {
      await this.historyForModel(agent, true, true)
    } catch (error) {
      if (agent === this.aiAgent) this.$message.error(describeAgentError(error))
    } finally {
      if (agent === this.aiAgent) this.compacting = false
    }
  }

  // ---------- messages ----------

  public async sendMessage(payload?: string | OutgoingMessage) {
    await this.submitMessage(payload)
  }

  private async submitMessage(payload?: string | OutgoingMessage, queue?: MessageQueue) {
    if (this.isSending || this.isResponseStream || this.compacting) return
    const content = typeof payload === 'string' ? payload : payload?.content ?? ''
    const pending = typeof payload === 'string' ? [] : payload?.attachments ?? []
    const skill = typeof payload === 'string' ? undefined : payload?.skill
    const connections = typeof payload === 'string' ? [] : payload?.connections ?? []
    if (!content && !pending.length && !skill && !connections.length) return

    if (!this.conversationId) {
      await this.loadConversations()
    }
    const id = this.conversationId
    if (!id) return
    this.isSending = true
    try {
      if (!(await this.checkAPIKey()) || id !== this.conversationId) {
        if (queue) queue.paused = true
        return
      }
      // The model can change while a message waits in the queue or its attachments are being read.
      const model = this.model
      if (queue && pending.some((attachment) => attachment.kind === 'image') && !supportsImages(model)) {
        queue.paused = true
        this.$message.warning(this.$tc('agent.attachments.noVision'))
        return
      }
      const parts: AgentMessagePart[] = await materializeAttachments(pending, id)
      if (id !== this.conversationId) return
      if (queue && (queue !== this.activeQueue || queue.paused || queue.items[0] !== payload)) return
      if (skill) parts.push({ type: 'skill', skill: skill.skill })
      for (const connection of connections) {
        parts.push({ type: 'connection', connectionId: connection.id, name: connection.name })
      }
      this.errorMessage = null
      this.overflowRetried = false
      await this.saveUserMessage(id, content, parts)
      if (queue && queue.items[0] === payload) {
        queue.items.shift()
        if (!queue.items.length && queue === this.queues[id]) this.$delete(this.queues, id)
      }
      if (id === this.conversationId) await this.generateAIResponse(model)
    } finally {
      if (id === this.conversationId && !this.isResponseStream) this.isSending = false
    }
  }

  private async checkAPIKey(): Promise<boolean> {
    if (this.openAIAPIKey) return true
    try {
      await this.$confirm(this.$tc('agent.agentAPIKeyRequired'), this.$tc('common.warning'), {
        type: 'warning',
        confirmButtonText: this.$tc('agent.goToSetting'),
      })
      this.closeAndGo({ name: 'Settings' })
    } catch {
      // ignore cancel
    }
    return false
  }

  private async saveUserMessage(conversationId: string, content: string, parts: AgentMessagePart[]): Promise<void> {
    const { agentMessageService, agentConversationService } = useServices()
    const requestMessage: AgentMessage = {
      id: getAgentMessageId(),
      role: 'user',
      content,
      parts: parts.length ? parts : undefined,
      conversationId,
    }

    await agentMessageService.create(requestMessage)
    if (conversationId !== this.conversationId) return
    this.messages.push(requestMessage)

    // The first user message names the conversation
    const conversation = this.conversations.find((item) => item.id === this.conversationId)
    if (conversation && !conversation.title) {
      const firstAttachment = parts.find((part): part is AgentAttachmentPart => part.type === 'attachment')
      const title = (content || firstAttachment?.name || '').slice(0, 40)
      await agentConversationService.rename(conversation.id, title)
      conversation.title = title
    }
    if (conversationId === this.conversationId) this.scrollToBottom()
  }

  private async generateAIResponse(model = this.model, forceCompact = false): Promise<void> {
    // The names are only needed while rendering tool steps, so this does not block the request
    this.refreshConnections().catch((error) => this.$log.warn(`[Agent] Failed to refresh connection names: ${error}`))
    this.suggestion = ''
    const agent = this.initializeAgent(model)

    this.isSending = true
    this.isResponseStream = true
    this.streamingMessage = null
    this.emitStatus()
    this.startCancelled = false
    // The history comes from the database, so replies do not depend on what the page has loaded,
    // and the older turns are compacted first when the conversation no longer fits the context window
    let history: AgentMessage[]
    try {
      history = await this.historyForModel(agent, forceCompact)
    } catch (error) {
      this.$log.warn(`[Agent] Failed to read the conversation history, sending the loaded messages: ${error}`)
      history = this.messages
    }
    if (this.aiAgent !== agent) return
    if (this.startCancelled) {
      this.resetResponseState()
      return
    }
    agent.generateResponse(history)
  }

  /**
   * The messages to send: the whole conversation, or its newest part after the older turns were
   * compacted into a summary. `forceCompact` is used when the provider already refused the request.
   */
  private async historyForModel(agent: MQTTXAgent, forceCompact: boolean, manual = false): Promise<AgentMessage[]> {
    const conversationId = this.conversationId
    if (!conversationId) return this.messages
    const isCurrent = () => this.aiAgent === agent && this.conversationId === conversationId
    const { agentMessageService } = useServices()
    const messages = ((await agentMessageService.getAll(conversationId)) ?? []) as AgentMessage[]
    if (!isCurrent()) return []
    if (!messages.length && !manual) return this.messages

    const result = await compactHistory({
      messages,
      conversationId,
      window: getContextWindow(agent.model),
      systemTokens: this.systemTokens,
      force: forceCompact,
      summarize: async (older, previousSummary) => {
        this.compacting = true
        try {
          return (await agent.summarize(older, previousSummary)) || null
        } catch (error) {
          this.$log.warn(`[Agent] Failed to summarize the conversation: ${error}`)
          return null
        } finally {
          if (!manual && isCurrent()) this.compacting = false
        }
      },
    })

    if (!isCurrent()) return []
    if (result.marker) {
      await agentMessageService.create(result.marker)
      if (!isCurrent()) return []
      this.showMarker(result.marker)
      // The history just got shorter, so the last reported size no longer describes it: the fresh
      // estimate comes from the messages at hand instead of another read
      if (result.marker.conversationId) this.$delete(this.usageByConversation, result.marker.conversationId)
      this.estimatedTokens =
        this.systemTokens + estimateTokens(toHistoryMessages(result.messages, readImageForEstimate))
    }
    if (manual) {
      if (result.marker) this.$message.success(this.$tc('agent.contextCard.compactedSuccess'))
      else this.$message.info(this.$tc('agent.contextCard.nothingToCompact'))
    } else if (result.fitted) {
      this.$log.warn('[Agent] Could not summarize the conversation, sending only the newest messages that fit')
    }
    return result.messages
  }

  /** Shows a new compaction marker right after the message it covers, like the database order does */
  private showMarker(marker: AgentMessage): void {
    const boundary = this.messages.findIndex((message) => message.id === compactionPartOf(marker)?.untilMessageId)
    if (boundary === -1) this.messages.push(marker)
    else this.messages.splice(boundary + 1, 0, marker)
  }

  /**
   * The context size of the conversation on screen: what its last reply reported, or the system prompt
   * plus the history that would be sent now. Runs on its own, so sending never waits for it.
   */
  private async refreshContextUsage(): Promise<void> {
    const conversationId = this.conversationId
    if (!conversationId) {
      this.estimatedTokens = 0
      return
    }
    // What a reply reported describes the conversation better than an estimate
    if (this.reportedUsage !== undefined) return

    const { agentMessageService } = useServices()
    let history: AgentMessage[] = []
    try {
      history = ((await agentMessageService.getAll(conversationId)) ?? []) as AgentMessage[]
    } catch (error) {
      this.$log.warn(`[Agent] Failed to read the conversation for the context meter: ${error}`)
      return
    }
    // A switch while the query ran leaves the meter to the conversation now on screen
    if (conversationId !== this.conversationId) return
    this.estimatedTokens = history.length
      ? this.systemTokens + estimateTokens(toHistoryMessages(history, readImageForEstimate))
      : 0
  }

  private initializeAgent(model = this.model): MQTTXAgent {
    // A suggestion that the previous agent still writes comes too late
    this.aiAgent?.abort()
    // Each reply owns its approval gate, even when the user switches conversations.
    const gate = new ApprovalGate()
    this.gate = gate
    const conversationId = this.conversationId ?? undefined
    const finish = (message: AgentMessage, outcome: ReplyOutcome) =>
      this.finishWithMessage({ ...message, conversationId }, gate, outcome)
    this.aiAgent = new MQTTXAgent({
      openAIAPIHost: this.openAIAPIHost,
      openAIAPIKey: this.openAIAPIKey,
      model,
      currentLang: this.currentLang,
      deps: this.buildDeps(gate, conversationId),
      gate,
      allowedTools: this.allowedTools,
      maxSteps: this.agentMaxSteps || 50,
      reasoning: this.agentReasoning,
      onStreamStart: () => {
        if (gate === this.gate) this.isSending = false
      },
      onUpdate: (responseMessage) => {
        if (gate === this.gate) this.scheduleStreamUpdate(responseMessage)
      },
      onUsage: (usage) => {
        if (gate === this.gate && conversationId) this.$set(this.usageByConversation, conversationId, usage)
      },
      onError: async (error, partialMessage) => {
        if (gate !== this.gate) return finish(partialMessage, 'pause')
        // The provider refused the request as too long: compact now and try once more
        if (!this.startCancelled && !this.overflowRetried && isContextOverflowError(error)) {
          this.overflowRetried = true
          this.$log.warn(
            `[Agent] The conversation is over the context window, compacting and retrying once: ${describeAgentError(
              error,
            )}`,
          )
          await finish(partialMessage, 'retry')
          if (gate === this.gate && !this.startCancelled) await this.generateAIResponse(model, true)
          return
        }
        this.errorMessage = describeAgentError(error)
        this.$message.error(`[Agent] API Error: ${this.errorMessage}`)
        this.$log.error(`[Agent] API Error: ${this.errorMessage}`)
        await finish(partialMessage, 'pause')
      },
      onComplete: (message) => finish(message, 'complete'),
      onAbort: (message) => finish(message, 'pause'),
    })
    this.$log.info(`[Agent] AI Agent initialized with Model: "${model}" from "${this.openAIAPIHost}"`)
    return this.aiAgent
  }

  private scheduleStreamUpdate(responseMessage: AgentMessage): void {
    this.pendingStreamMessage = responseMessage
    if (this.updateFrame !== null) return
    this.updateFrame = window.requestAnimationFrame(() => {
      this.updateFrame = null
      if (this.pendingStreamMessage) {
        this.streamingMessage = this.pendingStreamMessage
        this.syncConnectionNames(this.pendingStreamMessage)
      }
      this.emitStatus()
    })
  }

  private clearStreamUpdate() {
    if (this.updateFrame !== null) window.cancelAnimationFrame(this.updateFrame)
    this.updateFrame = null
    this.pendingStreamMessage = null
  }

  private async finishWithMessage(
    responseMessage: AgentMessage,
    gate: ApprovalGate,
    outcome: ReplyOutcome,
  ): Promise<void> {
    const targetId = responseMessage.conversationId
    const hasContent = Boolean(responseMessage.content) || (responseMessage.parts?.length ?? 0) > 0
    if (gate === this.gate) {
      this.credentialQueue = []
      this.clearStreamUpdate()
      if (outcome === 'pause' || responseMessage.parts?.some((part) => part.type === 'step-limit')) {
        this.startCancelled = true
        this.pauseQueue()
      }
    } else if (!hasContent || !this.conversations.some((conversation) => conversation.id === targetId)) {
      return
    }
    // A stopped reply may still be saved in its original chat, but cannot advance another queue.
    if (hasContent) {
      const { agentMessageService, agentConversationService } = useServices()
      const saved: AgentMessage = { ...responseMessage, id: getAgentMessageId() }
      await agentMessageService.create(saved)
      // Only show it if the user is still looking at the conversation it belongs to
      if (gate === this.gate && targetId && targetId === this.conversationId) {
        this.messages.push(saved)
      }
      if (targetId) await agentConversationService.touch(targetId)
    }
    if (gate !== this.gate || targetId !== this.conversationId) return
    this.refreshConnectionsQuietly()
    this.resetResponseState()
    void this.refreshContextUsage()

    if (outcome === 'complete' && !this.startCancelled) {
      await this.sendNextQueued()
      void this.refreshSuggestion()
    }
  }

  /** Every suggestion is a request of its own, so it is only made while the setting is on and the input can show it */
  private async refreshSuggestion(): Promise<void> {
    const agent = this.aiAgent
    if (!this.agentSuggestion || this.currentPublishMsg || !agent || this.isSending || this.isResponseStream) return
    try {
      const suggestion = await agent.suggestFollowUp(this.messages)
      if (agent === this.aiAgent) this.suggestion = suggestion
    } catch (error) {
      if (agent === this.aiAgent) this.$log.warn(`[Agent] Failed to suggest a message: ${describeAgentError(error)}`)
    }
  }

  private resetResponseState(): void {
    this.clearStreamUpdate()
    this.streamingMessage = null
    this.isSending = false
    this.isResponseStream = false
    this.emitStatus()
  }

  private handleApproval({ toolCallId, decision }: { toolCallId: string; decision: ApprovalDecision }): void {
    this.gate.decide(toolCallId, decision)
    if (this.streamingMessage) {
      const state = decision === 'deny' ? 'denied' : 'running'
      this.streamingMessage = {
        ...this.streamingMessage,
        parts: setToolState(this.streamingMessage.parts || [], toolCallId, state, decision),
      }
    }
    this.emitStatus()
  }

  private async handleContinue(): Promise<void> {
    await this.sendMessage(this.$tc('agent.continue'))
  }

  private async regenerate(): Promise<void> {
    if (this.isResponseStream) return
    const lastUser = [...this.messages].reverse().find((message) => message.role === 'user')
    const lastAssistant = [...this.messages].reverse().find((message) => message.role === 'assistant')
    if (!lastUser) return
    if (lastAssistant) {
      const { agentMessageService } = useServices()
      await agentMessageService.delete(lastAssistant.id)
      this.messages = this.messages.filter((message) => message.id !== lastAssistant.id)
    }
    this.errorMessage = null
    await this.generateAIResponse()
  }

  /**
   * Refreshes the names when a step created, renamed or deleted a connection, or uses one the map does not know yet
   */
  private syncConnectionNames(message: AgentMessage): void {
    let stale = false
    for (const part of message.parts || []) {
      if (part.type !== 'tool') continue
      const id = (part.input as { connectionId?: string } | undefined)?.connectionId
      // Each change and each unknown id triggers one refresh only
      const key = CONNECTION_CHANGE_TOOLS.has(part.toolName) && part.state === 'done' ? part.toolCallId : id
      if (!key || this.namesSyncedFor.has(key) || (key === id && this.connectionNames[id])) continue
      this.namesSyncedFor.add(key)
      stale = true
    }
    if (stale) this.refreshConnections()
  }

  private async refreshConnections(): Promise<void> {
    const { connectionService } = useServices()
    const connections = (await connectionService.getAll()) ?? []
    this.connections = connections.map(({ id, name, host, port }) => ({ id, name, host, port }))
  }

  /** Refreshes the `@` menu and history names; failures only warn, never throw */
  private refreshConnectionsQuietly(): void {
    this.refreshConnections().catch((error) => this.$log.warn(`[Agent] Failed to refresh connections: ${error}`))
  }

  private async loadMessages({ reset }: { reset?: boolean } = {}) {
    const id = this.conversationId
    if (!id) return
    if (reset === true) {
      this.messages = []
      this.page = 1
    }
    this.isLoading = true
    const { agentMessageService } = useServices()
    try {
      const { messages: newMessages, hasMore } = await agentMessageService.get(id, this.page)
      if (id !== this.conversationId) return
      this.hasMore = hasMore
      this.messages = this.removeDuplicates([...(newMessages as AgentMessage[]), ...this.messages])
      if (this.messages.length) this.$nextTick(() => this.scrollToBottom('auto'))
      if (reset === true) void this.refreshContextUsage()
    } finally {
      if (id === this.conversationId) this.isLoading = false
    }
  }

  private loadMoreMessages() {
    if (this.hasMore && !this.isLoading) {
      this.page += 1
      this.loadMessages()
    }
  }

  private removeDuplicates(messages: AgentMessage[]): AgentMessage[] {
    const seen = new Set<string>()
    return messages.filter((message) => {
      const duplicate = seen.has(message.id)
      seen.add(message.id)
      return !duplicate
    })
  }

  private scrollToBottom(behavior: ScrollBehavior = 'smooth') {
    ;(this.$refs.messages as AgentMessages | undefined)?.scrollToBottom(behavior)
  }

  private abortAIResponse(): void {
    this.pauseQueue()
    this.startCancelled = true
    this.aiAgent?.abort()
    this.gate.denyAll()
    this.credentialQueue = []
  }

  private onGlobalKeydown(event: KeyboardEvent) {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'j') {
      event.preventDefault()
      if (this.showAgent) this.closePanel()
      else this.open('full')
    }
  }

  /**
   * Switching modes while the panel stays open: the panel box moves and scales from its old rect to
   * the new one, and the content fades in once the box is nearly there, so stretched text never shows.
   * Only transform and opacity animate, so the compositor keeps it smooth while the new page renders.
   * Runs before the re-render, so the panel still has its old size here.
   */
  @Watch('mode')
  private animateModeChange() {
    const panel = this.$el as HTMLElement
    if (!this.showAgent || !panel.offsetWidth || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const from = panel.getBoundingClientRect()
    this.$nextTick(() => {
      const to = panel.getBoundingClientRect()
      const [x, y] = [from.left - to.left, from.top - to.top]
      const start = `translate(${x}px, ${y}px) scale(${from.width / to.width}, ${from.height / to.height})`
      const timing = { duration: 300, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' }
      panel.animate(
        [
          { transformOrigin: '0 0', transform: start },
          { transformOrigin: '0 0', transform: 'none' },
        ],
        timing,
      )
      panel
        .querySelector('.agent-body')
        ?.animate([{ opacity: 0 }, { opacity: 0, offset: 0.45 }, { opacity: 1 }], timing)
    })
  }

  @Watch('showAgent')
  private onShowChange() {
    this.emitStatus()
    // Connections may have been renamed or created outside the Agent; history shows the current names
    if (this.showAgent) this.refreshConnections()
    this.$nextTick(() => setTimeout(() => this.scrollToBottom(), 100))
  }

  private created() {
    // A mode picked in this session wins over the settings default, so a reload keeps Auto
    this.permissionMode = resolveInitialPermissionMode(readSessionPermissionMode(), this.defaultPermissionMode)
    // Auto already confirmed in this session does not need the dialog again
    this.autoConfirmed = isAutoConfirmedInSession()
    this.restoreWidth()
    this.floatRect = this.loadFloatRect()
    const services = useServices()
    connectionBridge.configure({
      router: this.$router as any,
      connectionExists: async (id: string) => Boolean(await services.connectionService.get(id)),
    })
    document.addEventListener('keydown', this.onGlobalKeydown)
    window.addEventListener('resize', this.onWindowResize)
    this.loadConversations()
    // A full-page /agent route mounts the panel already open, so the watcher never fires
    if (this.showAgent) this.refreshConnectionsQuietly()
  }

  private onWindowResize() {
    this.windowWidth = window.innerWidth
    this.floatRect = clampFloatRect(this.floatRect, this.getViewport())
  }

  beforeDestroy() {
    this.stopRun()
    document.removeEventListener('keydown', this.onGlobalKeydown)
    window.removeEventListener('resize', this.onWindowResize)
    this.stopDragging?.()
  }
}
</script>

<style lang="scss">
.history-dropdown {
  position: absolute;
  top: 48px;
  left: 8px;
  right: 8px;
  z-index: 25;
  max-height: 60vh;
  overflow-y: auto;
  background: var(--color-bg-normal);
  border: 1px solid var(--color-border-default);
  border-radius: 12px;
  box-shadow: 0 8px 28px var(--color-shadow-card);
  padding: 8px;
  .new-chat {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    height: 36px;
    padding: 0 12px;
    margin-bottom: 8px;
    border-radius: 8px;
    border: 1px solid var(--color-border-default);
    background: var(--color-bg-normal);
    color: var(--color-text-title);
    font-size: 13px;
  }
  .conv {
    display: flex;
    align-items: center;
    justify-content: space-between;
    height: 34px;
    padding: 0 10px;
    border-radius: 8px;
    font-size: 13px;
    cursor: pointer;
    color: var(--color-text-default);
    span {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    &:hover {
      background: var(--color-bg-item);
    }
    &.active {
      background: var(--color-bg-item);
      color: var(--color-text-title);
      font-weight: 500;
    }
    .live {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: var(--color-main-green);
    }
  }
}
</style>
