<template>
  <div class="composer-wrap" @keydown.esc="onEsc">
    <div class="menu" :class="{ show: showModeMenu }">
      <button
        v-for="option in permissionModes"
        :key="option.mode"
        class="opt"
        :class="{ sel: permissionMode === option.mode }"
        @click="chooseMode(option.mode)"
      >
        <i class="perm-ico" :class="option.icon" :style="option.color ? { color: option.color } : null"></i>
        <div>
          <div class="t">{{ $t(`agent.permission.${option.mode}`) }}</div>
          <div class="d">{{ $t(`agent.permission.${option.mode}Description`) }}</div>
        </div>
        <i class="check el-icon-check"></i>
      </button>
    </div>

    <div class="menu model-menu" :class="{ show: showModelMenu }" data-test="model-menu" @click.stop>
      <div v-if="modelProvider" class="menu-title">
        <ai-provider-icon :provider="modelProvider.value" />
        <span>{{ modelProvider.value }}</span>
      </div>
      <div v-if="modelOptions.length > 5" class="model-search">
        <i class="el-icon-search" aria-hidden="true"></i>
        <input
          ref="modelSearchInput"
          v-model="modelSearch"
          type="text"
          :placeholder="$t('agent.modelSelector.searchPlaceholder')"
          :aria-label="$t('agent.modelSelector.searchPlaceholder')"
          @keydown.esc.stop="closeMenus"
        />
      </div>
      <div class="model-list">
        <button
          v-for="option in filteredModelOptions"
          :key="option.value"
          type="button"
          class="opt"
          :class="{ sel: option.value === model }"
          @click="chooseModel(option.value)"
        >
          <ai-provider-icon :provider="modelProvider ? modelProvider.value : ''" :model="option.value" />
          <span class="t">{{ option.label }}</span>
          <span class="model-caps">
            <span
              v-if="option.contextWindow"
              class="model-cap-ctx"
              :title="$t('agent.modelSelector.contextWindow', { size: formatContextSize(option.contextWindow) })"
              >{{ formatContextSize(option.contextWindow) }}</span
            >
            <i
              v-if="option.vision !== false"
              class="el-icon-picture-outline model-cap-ico"
              :title="$t('agent.modelSelector.vision')"
            ></i>
            <i
              v-if="option.reasoning !== false"
              class="el-icon-cpu model-cap-ico"
              :title="$t('agent.modelSelector.reasoning')"
            ></i>
          </span>
          <i class="check el-icon-check"></i>
        </button>
        <div v-if="modelSearch && !filteredModelOptions.length" class="model-empty">
          {{ $t('agent.modelSelector.noMatch') }}
        </div>
      </div>
      <label v-if="showReasoning" class="reasoning" @click.stop>
        <span class="t">{{ $t('agent.reasoningTitle') }}</span>
        <span class="reasoning-select">
          <select
            :value="currentReasoning"
            :aria-label="$t('agent.reasoningTitle')"
            data-test="reasoning-select"
            @change="chooseReasoning($event.target.value)"
          >
            <option v-for="level in reasoningLevels" :key="level" :value="level">{{ $t(levelLabel(level)) }}</option>
          </select>
          <i class="el-icon-arrow-down"></i>
        </span>
      </label>
      <button type="button" class="opt settings" @click="$emit('open-settings')">
        <span class="t">{{ $t('agent.modelSettings') }}</span>
      </button>
    </div>

    <div class="menu skill-menu" :class="{ show: skillMenuOpen }" data-test="skill-menu" @click.stop>
      <button
        v-for="(skill, index) in filteredSkills"
        :key="skill.name"
        class="opt"
        :class="{ sel: index === skillMenuIndex }"
        :data-skill="skill.name"
        @mousedown.prevent
        @mousemove="skillMenuIndex = index"
        @click="applySkill(skill.name)"
      >
        <i class="skill-ico" :class="skillIcon(skill.name)"></i>
        <div>
          <div class="t">{{ skillLabel(skill.name) }}</div>
          <div class="d">{{ skillDescription(skill.name) }}</div>
        </div>
      </button>
    </div>

    <!-- Reuses the Skill menu styles: same shell, same rows, one row per connection -->
    <div
      ref="mentionMenu"
      class="menu skill-menu mention-menu"
      :class="{ show: mentionMenuOpen }"
      data-test="mention-menu"
      @click.stop
    >
      <div class="menu-title">{{ $t('agent.mentions.title') }}</div>
      <button
        v-for="(connection, index) in filteredConnections"
        :key="connection.id"
        class="opt"
        :class="{ sel: index === mentionMenuIndex }"
        :data-connection="connection.id"
        @mousedown.prevent
        @mousemove="mentionMenuIndex = index"
        @click="applyConnection(connection)"
      >
        <i class="mention-dot" :class="{ off: !connection.connected }"></i>
        <span class="mention-name" :title="connection.name">
          <span
            v-for="(piece, pieceIndex) in highlightPieces(connection.name)"
            :key="pieceIndex"
            :class="{ hit: piece.hit }"
            >{{ piece.text }}</span
          >
        </span>
        <span v-if="connection.id === currentConnectionId" class="mention-current">{{
          $t('agent.mentions.currentBadge')
        }}</span>
        <span class="mention-endpoint" :title="connectionEndpointOf(connection)">
          <span
            v-for="(piece, pieceIndex) in highlightPieces(connectionEndpointOf(connection))"
            :key="pieceIndex"
            :class="{ hit: piece.hit }"
            >{{ piece.text }}</span
          >
        </span>
      </button>
      <div v-if="mentionMenuOpen && !filteredConnections.length" class="empty" data-test="mention-empty">
        {{ $t('agent.mentions.empty') }}
      </div>
    </div>

    <div v-if="queuedMessages.length" class="composer-queue" data-test="composer-queue">
      <div class="queue-head">
        <i class="el-icon-s-operation" aria-hidden="true"></i>
        <span>{{ $t(queuePaused ? 'agent.queue.paused' : 'agent.queue.title', { n: queuedMessages.length }) }}</span>
        <button
          v-if="queuePaused"
          type="button"
          class="queue-resume"
          :disabled="disabled || compacting"
          @click="$emit('resume-queue')"
        >
          {{ $t('agent.queue.resume') }}
        </button>
        <button type="button" class="queue-clear" :title="$t('agent.queue.clear')" @click="$emit('clear-queue')">
          {{ $t('agent.queue.clear') }}
        </button>
      </div>
      <ul class="queue-list">
        <li v-for="(item, idx) in queuedMessages" :key="idx" class="queue-item">
          <span class="queue-dot" aria-hidden="true"></span>
          <span class="queue-text" :title="queueItemPreview(item)">{{ queueItemPreview(item) }}</span>
          <button
            type="button"
            class="queue-act"
            :title="$t('agent.queue.edit')"
            :aria-label="$t('agent.queue.edit')"
            @click="editQueued(idx)"
          >
            <i class="el-icon-edit"></i>
          </button>
          <button
            type="button"
            class="queue-act"
            :title="$t('agent.queue.remove')"
            :aria-label="$t('agent.queue.remove')"
            @click="$emit('remove-queued', idx)"
          >
            <i class="el-icon-close"></i>
          </button>
        </li>
      </ul>
    </div>

    <div v-if="showFollowUps" class="follow-ups" role="list" data-test="follow-ups">
      <button
        v-for="item in followUps"
        :key="item.id"
        type="button"
        class="follow-up-pill"
        role="listitem"
        @click="pickFollowUp(item)"
      >
        <i :class="item.icon" aria-hidden="true"></i>
        <span>{{ $t(item.labelKey) }}</span>
      </button>
      <button
        type="button"
        class="follow-up-dismiss"
        :title="$t('agent.close')"
        :aria-label="$t('agent.close')"
        @click="$emit('dismiss-follow-ups')"
      >
        <i class="el-icon-close"></i>
      </button>
    </div>

    <div class="composer">
      <div v-if="selectedSkill || selectedConnections.length || attachments.length" class="composer-tray">
        <div v-if="selectedSkill" class="skill-chip" data-test="skill-chip">
          <i class="chip-ico" :class="skillIcon(selectedSkill.skill)"></i>
          <span class="chip-name" :title="skillChipLabel">{{ skillChipLabel }}</span>
          <button class="chip-remove" type="button" :aria-label="$t('agent.skills.remove')" @click="clearSkill">
            <i class="el-icon-close"></i>
          </button>
        </div>
        <div
          v-for="connection in selectedConnections"
          :key="connection.id"
          class="mention-chip"
          data-test="connection-chip"
        >
          <span class="chip-dot" :class="{ off: !connectionState(connection.id) }"></span>
          <span class="chip-name" :title="connection.name"><span class="chip-at">@</span>{{ connection.name }}</span>
          <button
            class="chip-remove"
            type="button"
            :aria-label="$t('agent.mentions.remove')"
            @click="removeConnection(connection.id)"
          >
            <i class="el-icon-close"></i>
          </button>
        </div>
        <div v-if="attachments.length" class="attachments">
          <div v-for="attachment in attachments" :key="attachment.id" class="attachment">
            <img
              v-if="attachment.kind === 'image' && attachment.previewUrl"
              class="attachment-thumb"
              :src="attachment.previewUrl"
              :alt="attachment.name"
            />
            <span v-else class="attachment-ico">
              <i :class="attachmentIcon(attachment.kind)"></i>
            </span>
            <span class="attachment-text">
              <span class="attachment-name" :title="attachment.name">{{ attachment.name }}</span>
              <span class="attachment-meta"
                >{{ attachmentKindLabel(attachment.kind) }} · {{ formatSize(attachment.size) }}</span
              >
            </span>
            <button
              class="attachment-remove"
              type="button"
              :aria-label="$t('agent.attachments.remove')"
              @click="removeAttachment(attachment.id)"
            >
              <i class="el-icon-close"></i>
            </button>
          </div>
        </div>
      </div>

      <textarea
        ref="textarea"
        v-model="message"
        rows="1"
        :placeholder="$t('agent.composerPlaceholder')"
        @input="onInput"
        @keydown="onKeydown"
        @keyup="onKeyup"
        @click="onCaretMoved"
        @paste="onPaste"
        @compositionstart="composing = true"
        @compositionend="onCompositionEnd"
      ></textarea>
      <div class="composer-bar">
        <button
          class="pill attach"
          :title="$t('agent.attachments.add')"
          :aria-label="$t('agent.attachments.add')"
          @click="openFilePicker"
        >
          <i class="el-icon-paperclip"></i>
        </button>
        <button
          class="pill mode"
          :class="{ 'mode-auto': permissionMode === 'auto' }"
          :title="modeLabel"
          @click.stop="toggleModeMenu"
        >
          <i class="mode-ico" :class="activePermission.icon"></i>
          <span class="mode-label">{{ modeLabel }}</span>
          <i class="caret el-icon-arrow-down"></i>
        </button>
        <button
          v-if="connectionName"
          class="pill ctx"
          :title="$t('agent.mentions.current')"
          @click="mentionCurrentConnection"
        >
          <i class="on-dot" :class="{ off: !connected }"></i>
          <span class="ctx-name" :title="connectionName"><span class="ctx-at">@</span>{{ connectionName }}</span>
        </button>
        <agent-context-meter
          :tokens="contextTokens"
          :window="contextWindow"
          :estimated="contextEstimated"
          :usage="contextUsage"
          :can-compact="canCompact"
          :compacting="compacting"
          :busy="disabled || isResponseStreaming"
          @compact-now="$emit('compact-now')"
        />
        <button type="button" class="model" :title="$t('agent.changeModel')" @click.stop="toggleModelMenu">
          <ai-provider-icon :provider="modelProvider ? modelProvider.value : ''" :model="model" />
          <span class="model-label">{{ modelLabel }}</span>
          <span v-if="showModelLevel" class="model-level">· {{ $t(levelLabel(currentReasoning)) }}</span>
          <i class="caret el-icon-arrow-down"></i>
        </button>
        <button
          v-if="isResponseStreaming && hasDraft"
          type="button"
          class="send queue-btn"
          :aria-label="$t(queuePaused ? 'agent.queue.pausedAdd' : 'agent.queue.add')"
          :title="$t(queuePaused ? 'agent.queue.pausedAdd' : 'agent.queue.add')"
          data-test="queue-send"
          @click="enqueue"
        >
          <i class="el-icon-plus"></i>
        </button>
        <button
          v-if="isResponseStreaming"
          type="button"
          class="send stop"
          :aria-label="$t('agent.stop')"
          :title="$t('agent.stop')"
          @click="$emit('abort-response')"
        >
          <i></i>
        </button>
        <button
          v-else
          type="button"
          class="send"
          :disabled="!hasDraft || disabled"
          :aria-label="$t('agent.send')"
          :title="$t('agent.send')"
          @click="send"
        >
          <i class="el-icon-position"></i>
        </button>
      </div>
    </div>
    <input ref="fileInput" class="attachment-input" type="file" multiple @change="onFileInput" />
    <div class="composer-hint">{{ $t('agent.disclaimer') }}</div>
  </div>
</template>

<script lang="ts">
import { Component, Vue, Prop, Watch, Emit } from 'vue-property-decorator'
import type { PermissionMode } from '@/utils/ai/agent/approval'
import {
  findModelEntry,
  getModelLabel,
  getReasoningEfforts,
  supportsImages,
  supportsReasoning,
} from '@/utils/ai/models'
import {
  DEFAULT_AGENT_REASONING,
  effectiveReasoning,
  reasoningLabelKey,
  reasoningLevelsFor,
  type AgentReasoning,
} from '@/utils/ai/reasoning'
import { formatBytes } from '@/utils/formatter'
import { formatTokens } from '@/utils/ai/agent/contextBudget'
import {
  ATTACHMENT_HEAD_BYTES,
  AttachmentLimitError,
  OutgoingMessage,
  PendingAttachment,
  attachmentLimitError,
  classifyAttachment,
  imageMediaType,
} from '@/utils/ai/agent/attachments'
import type { AgentAttachmentKind, AgentContextUsage } from '@/types/agent'
import AiProviderIcon from '@/components/AiProviderIcon.vue'
import AgentContextMeter from './AgentContextMeter.vue'
import type { FollowUpSuggestion } from '@/utils/ai/agent/followUps'
import {
  AGENT_SKILLS,
  AgentSkill,
  AgentSkillName,
  SKILL_ICONS,
  filterSkills,
  renderSkillChip,
} from '@/utils/ai/agent/skills'
import {
  ConnectionMention,
  MentionQuery,
  connectionEndpoint,
  filterConnections,
  findMentionQuery,
  highlightMention,
} from '@/utils/ai/agent/mentions'

interface ComposerAttachment extends PendingAttachment {
  id: string
  previewUrl?: string
}

const KIND_KEYS: Record<AgentAttachmentKind, string> = {
  image: 'agent.attachments.kindImage',
  certificate: 'agent.attachments.kindCertificate',
  'private-key': 'agent.attachments.kindPrivateKey',
  bundle: 'agent.attachments.kindBundle',
  text: 'agent.attachments.kindText',
}

const LIMIT_KEYS: Record<AttachmentLimitError, string> = {
  'too-many-attachments': 'agent.attachments.tooManyAttachments',
  'too-many-images': 'agent.attachments.tooManyImages',
  'too-large': 'agent.attachments.tooLarge',
}

/** Electron 39 File objects have no .path; this is the supported way to get it */
const getFilePath = (file: File): string => {
  try {
    const { webUtils } = require('electron')
    return webUtils?.getPathForFile(file) || ''
  } catch {
    return ''
  }
}

@Component({ components: { AiProviderIcon, AgentContextMeter } })
export default class AgentComposer extends Vue {
  @Prop({ default: '' }) readonly value!: string
  @Prop({ default: false }) readonly disabled!: boolean
  @Prop({ default: false }) readonly isResponseStreaming!: boolean
  @Prop({ default: 'ask' }) readonly permissionMode!: PermissionMode
  @Prop({ default: '' }) readonly connectionName!: string
  @Prop({ default: false }) readonly connected!: boolean
  @Prop({ default: '' }) readonly model!: string
  @Prop({ default: DEFAULT_AGENT_REASONING }) readonly agentReasoning!: AgentReasoning
  /** Connections offered by the `@` menu */
  @Prop({ default: () => [] }) readonly connections!: ConnectionMention[]
  /** Id of the connection the user is looking at; its mention is listed first */
  @Prop({ default: '' }) readonly currentConnectionId!: string
  /** Tokens in the context of the conversation on screen; 0 hides the meter */
  @Prop({ default: 0 }) readonly contextTokens!: number
  /** Context window of the model in use, in tokens */
  @Prop({ default: 0 }) readonly contextWindow!: number
  /** The token count is an estimate, not what a provider reported */
  @Prop({ default: true }) readonly contextEstimated!: boolean
  /** Detailed usage snapshot reported by the provider on the last finished step */
  @Prop({ default: null, type: Object }) readonly contextUsage!: AgentContextUsage | null
  /** Whether the conversation has enough turns to compact on demand */
  @Prop({ default: false }) readonly canCompact!: boolean
  /** A compaction summary is currently being generated */
  @Prop({ default: false }) readonly compacting!: boolean
  /** Contextual follow-up suggestion pills shown above the composer when idle */
  @Prop({ default: () => [] }) readonly followUps!: FollowUpSuggestion[]
  /** Messages queued while the agent is replying */
  @Prop({ default: () => [] }) readonly queuedMessages!: OutgoingMessage[]
  @Prop({ default: false }) readonly queuePaused!: boolean

  private message = ''
  private composing = false
  private showModeMenu = false
  private permissionModes: Array<{ mode: PermissionMode; icon: string; color?: string }> = [
    { mode: 'ask', icon: 'el-icon-lock' },
    { mode: 'auto', icon: 'el-icon-lightning', color: 'var(--agent-amber)' },
  ]
  private showModelMenu = false
  private modelSearch = ''
  private attachments: ComposerAttachment[] = []
  private nextAttachmentId = 0
  private selectedSkill: { skill: string } | null = null
  private skillMenuOpen = false
  private skillMenuIndex = 0
  private skillMenuQuery = ''
  private mentionMenuOpen = false
  private mentionMenuIndex = 0
  private mentionQuery: MentionQuery | null = null
  private mentionDismissed = false
  private selectedConnections: Array<{ id: string; name: string }> = []

  get modelLabel(): string {
    return getModelLabel(this.model)
  }

  get hasDraft(): boolean {
    return Boolean(
      this.message.trim() || this.attachments.length > 0 || this.selectedSkill || this.selectedConnections.length,
    )
  }

  get showFollowUps(): boolean {
    return (
      this.followUps.length > 0 &&
      !this.isResponseStreaming &&
      !this.disabled &&
      !this.hasDraft &&
      !this.queuedMessages.length
    )
  }

  /** The levels the current model offers */
  get reasoningLevels(): AgentReasoning[] {
    return reasoningLevelsFor(getReasoningEfforts(this.model))
  }

  /** The stored level as it applies to the current model, which may only offer some levels */
  get currentReasoning(): AgentReasoning {
    return effectiveReasoning(this.agentReasoning, getReasoningEfforts(this.model))
  }

  /** The strength section is only offered for models that can be asked for one */
  get showReasoning(): boolean {
    return supportsReasoning(this.model)
  }

  /** The level is shown next to the model name, except for "let the provider decide" */
  get showModelLevel(): boolean {
    return supportsReasoning(this.model) && this.currentReasoning !== DEFAULT_AGENT_REASONING
  }

  private levelLabel(level: AgentReasoning): string {
    return reasoningLabelKey(level, getReasoningEfforts(this.model))
  }

  private chooseReasoning(level: AgentReasoning) {
    this.$emit('update:agentReasoning', level)
  }

  get filteredSkills(): AgentSkill[] {
    const labels: Record<string, string> = {}
    for (const skill of AGENT_SKILLS) labels[skill.name] = this.skillLabel(skill.name)
    return filterSkills(this.skillMenuQuery, labels)
  }

  get skillChipLabel(): string {
    if (!this.selectedSkill) return ''
    return renderSkillChip(this.selectedSkill.skill, (key) => this.$t(key) as string)
  }

  created() {
    this.message = this.value
  }

  @Watch('value')
  onValueChange(value: string) {
    this.message = value
  }

  @Watch('message')
  onMessageChanged() {
    this.updateSkillMenu()
    // `message` is only updated after the model wrote it, so this is the reliable trigger while typing
    this.mentionDismissed = false
    this.syncMentionMenu()
  }

  private skillIcon(skill: AgentSkillName): string {
    return SKILL_ICONS[skill]
  }

  private skillLabel(skill: string): string {
    return this.$t(`agent.skills.${skill}.name`) as string
  }

  private skillDescription(skill: string): string {
    return this.$t(`agent.skills.${skill}.description`) as string
  }

  /** Opens the Skill menu while the input starts with `/`, and filters it with what follows */
  private updateSkillMenu() {
    if (this.message.startsWith('/')) {
      this.skillMenuQuery = this.message.slice(1)
      this.skillMenuOpen = true
      this.skillMenuIndex = 0
    } else {
      this.skillMenuOpen = false
    }
  }

  private closeSkillMenu() {
    this.skillMenuOpen = false
  }

  private applySkill(skill: string) {
    this.selectedSkill = { skill }
    // Remove the "/query" that opened the menu
    this.message = this.message.replace(/^\/\S*/, '').replace(/^\s+/, '')
    this.handleInput(this.message)
    this.closeSkillMenu()
    this.$nextTick(() => this.focus())
  }

  private clearSkill() {
    this.selectedSkill = null
  }

  private moveSkillSelection(delta: number) {
    const length = this.filteredSkills.length
    if (!length) return
    this.skillMenuIndex = (this.skillMenuIndex + delta + length) % length
  }

  private confirmSkillSelection() {
    const skill = this.filteredSkills[this.skillMenuIndex]
    if (skill) this.applySkill(skill.name)
  }

  // ---------- @ connection mentions ----------

  get filteredConnections(): ConnectionMention[] {
    return filterConnections(this.mentionQuery?.query ?? '', this.connections, this.currentConnectionId)
  }

  private connectionEndpointOf(connection: ConnectionMention): string {
    return connectionEndpoint(connection)
  }

  /** Whether the mentioned connection currently has a live client, for the chip dot */
  private connectionState(id: string): boolean {
    return this.connections.some((connection) => connection.id === id && connection.connected)
  }

  /** Splits a row's text so the part matching the typed query can be highlighted */
  private highlightPieces(text: string): Array<{ text: string; hit: boolean }> {
    return highlightMention(text, this.mentionQuery?.query ?? '')
  }

  /** Opens, filters or closes the mention menu from where the caret is */
  private syncMentionMenu() {
    // The `/` Skill menu owns the whole input, so the two menus are never open together
    if (this.skillMenuOpen || this.composing || this.mentionDismissed) {
      this.closeMentionMenu()
      return
    }
    const textarea = this.$refs.textarea as HTMLTextAreaElement | undefined
    const caret = textarea ? textarea.selectionStart : this.message.length
    const found = findMentionQuery(this.message, caret)
    if (!found) {
      this.closeMentionMenu()
      return
    }
    const queryChanged =
      !this.mentionQuery || this.mentionQuery.query !== found.query || this.mentionQuery.start !== found.start
    const wasOpen = this.mentionMenuOpen
    this.mentionQuery = found
    this.mentionMenuOpen = true
    // The parent refreshes the connection list once per opening, not on every keystroke
    if (!wasOpen) this.$emit('mention-open')
    if (queryChanged) this.mentionMenuIndex = 0
    if (this.mentionMenuIndex >= this.filteredConnections.length) this.mentionMenuIndex = 0
  }

  private closeMentionMenu() {
    this.mentionMenuOpen = false
    this.mentionQuery = null
  }

  private moveMentionSelection(delta: number) {
    const length = this.filteredConnections.length
    if (!length) return
    this.mentionMenuIndex = (this.mentionMenuIndex + delta + length) % length
    this.$nextTick(() => {
      const menu = this.$refs.mentionMenu as HTMLElement | undefined
      const selected = menu?.querySelector('.opt.sel') as HTMLElement | null
      selected?.scrollIntoView({ block: 'nearest' })
    })
  }

  private confirmMentionSelection() {
    const connection = this.filteredConnections[this.mentionMenuIndex]
    // With nothing to pick, Enter only closes the menu: it must not send the message
    if (connection) this.applyConnection(connection)
    else this.closeMentionMenu()
  }

  /** Replaces the typed `@word` with a chip; only the id and the name leave the composer */
  private applyConnection(connection: ConnectionMention) {
    const mention = this.mentionQuery
    if (mention) {
      this.message = `${this.message.slice(0, mention.start)}${this.message.slice(mention.end)}`
    }
    this.selectConnection({ id: connection.id, name: connection.name })
    this.closeMentionMenu()
    this.handleInput(this.message)
    this.focus(mention ? mention.start : undefined)
  }

  /** Adds a connection once, so mentioning the same connection twice keeps one chip */
  private selectConnection(connection: { id: string; name: string }) {
    if (!connection.id) return
    if (this.selectedConnections.some((selected) => selected.id === connection.id)) return
    this.selectedConnections.push({ ...connection })
  }

  private removeConnection(id: string) {
    this.selectedConnections = this.selectedConnections.filter((connection) => connection.id !== id)
  }

  /** The "@ current connection" button mentions the connection the user is looking at */
  private mentionCurrentConnection() {
    if (!this.currentConnectionId || !this.connectionName) return
    this.selectConnection({ id: this.currentConnectionId, name: this.connectionName })
    this.closeMenus()
  }

  /** The `@word` is only complete once the IME composition ended */
  private onCompositionEnd() {
    this.composing = false
    this.$nextTick(() => this.syncMentionMenu())
  }

  /** A click moves the caret, and the document click closes menus first: re-sync after it */
  private onCaretMoved() {
    this.$nextTick(() => this.syncMentionMenu())
  }

  /**
   * The keyup that follows an Escape must not reopen the menu the user just dismissed; any other
   * caret move (arrows, Home/End) re-syncs it.
   */
  private onKeyup() {
    if (this.mentionDismissed) {
      this.mentionDismissed = false
      return
    }
    this.syncMentionMenu()
  }

  private onKeydown(event: KeyboardEvent) {
    const skillMenuActive = this.skillMenuOpen && this.filteredSkills.length > 0
    if (skillMenuActive || this.mentionMenuOpen) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        const delta = event.key === 'ArrowDown' ? 1 : -1
        if (skillMenuActive) this.moveSkillSelection(delta)
        else this.moveMentionSelection(delta)
        return
      }
      if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey && !this.composing && !event.isComposing)) {
        event.preventDefault()
        // An empty mention menu still owns Enter, so it closes instead of sending
        if (skillMenuActive) this.confirmSkillSelection()
        else this.confirmMentionSelection()
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        if (skillMenuActive) this.closeSkillMenu()
        else {
          this.mentionDismissed = true
          this.closeMentionMenu()
        }
        return
      }
    }
    if (event.key === 'Enter') this.handleEnterKey(event)
  }

  @Emit('input')
  handleInput(value: string) {
    return value
  }

  private onInput() {
    this.resize()
    this.handleInput(this.message)
  }

  private resize() {
    const el = this.$refs.textarea as HTMLTextAreaElement
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 186)}px`
  }

  /** Keep the original text and files, without carrying transient preview URLs between chats. */
  public snapshotDraft(): OutgoingMessage | null {
    if (!this.message && !this.hasDraft) return null
    return {
      content: this.message,
      attachments: this.attachments.map(({ kind, name, size, mediaType, file, path }) => ({
        kind,
        name,
        size,
        mediaType,
        file,
        path,
      })),
      skill: this.selectedSkill ? { ...this.selectedSkill } : undefined,
      connections: this.selectedConnections.map((connection) => ({ ...connection })),
    }
  }

  public restoreDraft(draft: OutgoingMessage | null): void {
    this.clearAttachments()
    this.attachments = (draft?.attachments ?? []).map((attachment) => this.toComposerAttachment(attachment))
    this.selectedSkill = draft?.skill ? { ...draft.skill } : null
    this.selectedConnections = (draft?.connections ?? []).map((connection) => ({ ...connection }))
    this.message = draft?.content ?? ''
    this.composing = false
    this.handleInput(this.message)
    this.$nextTick(() => {
      this.closeMenus()
      this.resize()
    })
  }

  private buildOutgoingMessage(): OutgoingMessage | null {
    if (!this.hasDraft) return null
    if (this.attachments.some((attachment) => attachment.kind === 'image') && !supportsImages(this.model)) {
      this.warn('agent.attachments.noVision')
      return null
    }
    const outgoing = this.snapshotDraft()
    if (!outgoing) return null
    outgoing.content = outgoing.content.replace(/\s+/g, ' ').trim()
    this.restoreDraft(null)
    return outgoing
  }

  @Emit('send')
  send(): OutgoingMessage | '' {
    if (this.disabled) return ''
    return this.buildOutgoingMessage() ?? ''
  }

  private enqueue() {
    const outgoing = this.buildOutgoingMessage()
    if (outgoing) this.$emit('enqueue', outgoing)
  }

  private queueItemPreview(item: OutgoingMessage): string {
    const parts: string[] = []
    if (item.skill) parts.push(`/${item.skill.skill}`)
    if (item.connections?.length) parts.push(item.connections.map((c) => `@${c.name}`).join(' '))
    if (item.content) parts.push(item.content)
    if (!parts.length && item.attachments.length) parts.push(item.attachments.map((a) => a.name).join(', '))
    return parts.join(' ')
  }

  private editQueued(index: number) {
    const item = this.queuedMessages[index]
    if (!item) return
    if (this.message || this.hasDraft) {
      this.warn('agent.queue.draftInUse')
      return
    }
    this.restoreDraft(item)
    this.$emit('remove-queued', index)
    this.focus()
  }

  private toComposerAttachment(attachment: PendingAttachment): ComposerAttachment {
    const draft: ComposerAttachment = { ...attachment, id: `a${this.nextAttachmentId++}` }
    if (attachment.kind === 'image' && attachment.file) draft.previewUrl = URL.createObjectURL(attachment.file)
    return draft
  }

  private pickFollowUp(item: FollowUpSuggestion) {
    const prompt = String(this.$t(item.promptKey))
    this.$emit('send', { content: prompt, attachments: [] } as OutgoingMessage)
  }

  /** Adds files from the file picker, a paste or a drop */
  public async addFiles(files: File[]) {
    const draftAttachments = this.attachments
    for (const file of files) {
      await this.addFile(file)
      if (this.attachments !== draftAttachments) break
    }
  }

  private async addFile(file: File) {
    const draftAttachments = this.attachments
    let kind: AgentAttachmentKind | null
    try {
      const head = Buffer.from(await file.slice(0, ATTACHMENT_HEAD_BYTES).arrayBuffer())
      kind = classifyAttachment(file.name, head)
    } catch {
      kind = null
    }
    // Reading the file can finish after the user has switched conversations.
    if (this.attachments !== draftAttachments) return
    if (!kind) {
      this.warn('agent.attachments.unsupported')
      return
    }
    if (kind === 'bundle') {
      this.warn('agent.attachments.bundle')
      return
    }
    if (kind === 'image' && !supportsImages(this.model)) {
      this.warn('agent.attachments.noVision')
      return
    }
    const images = this.attachments.filter((attachment) => attachment.kind === 'image').length
    const limit = attachmentLimitError(kind, file.size, { images, total: this.attachments.length })
    if (limit) {
      this.warn(LIMIT_KEYS[limit])
      return
    }
    const attachment: PendingAttachment = {
      kind,
      name: file.name,
      size: file.size,
      file,
    }
    if (kind === 'image') attachment.mediaType = imageMediaType(file.name)
    if (kind === 'certificate' || kind === 'private-key') {
      const path = getFilePath(file)
      if (!path) {
        this.warn('agent.attachments.needsFile')
        return
      }
      attachment.path = path
    }
    this.attachments.push(this.toComposerAttachment(attachment))
  }

  private removeAttachment(id: string) {
    const index = this.attachments.findIndex((attachment) => attachment.id === id)
    if (index === -1) return
    const [removed] = this.attachments.splice(index, 1)
    if (removed.previewUrl) URL.revokeObjectURL(removed.previewUrl)
  }

  private clearAttachments() {
    for (const attachment of this.attachments) {
      if (attachment.previewUrl) URL.revokeObjectURL(attachment.previewUrl)
    }
    this.attachments = []
  }

  private openFilePicker() {
    ;(this.$refs.fileInput as HTMLInputElement | undefined)?.click()
  }

  private onFileInput(event: Event) {
    const input = event.target as HTMLInputElement
    const files = Array.from(input.files ?? [])
    input.value = ''
    this.addFiles(files)
  }

  private onPaste(event: ClipboardEvent) {
    const files = Array.from(event.clipboardData?.files ?? [])
    if (!files.length) return
    event.preventDefault()
    this.addFiles(files)
  }

  private attachmentKindLabel(kind: AgentAttachmentKind): string {
    return this.$t(KIND_KEYS[kind]) as string
  }

  /** Files, certificates and keys each get a matching icon from the app's icon fonts */
  private attachmentIcon(kind: AgentAttachmentKind): string {
    if (kind === 'certificate') return 'el-icon-lock'
    if (kind === 'private-key') return 'el-icon-key'
    return 'el-icon-document'
  }

  private formatSize(size: number): string {
    return formatBytes(size)
  }

  private warn(key: string) {
    this.$message.warning(this.$t(key) as string)
  }

  private handleEnterKey(event: KeyboardEvent) {
    if (this.composing || event.isComposing) return
    if (event.shiftKey) return
    event.preventDefault()
    if (this.isResponseStreaming) {
      this.enqueue()
    } else if (!this.disabled) {
      this.send()
    }
  }

  private toggleModeMenu() {
    const open = !this.showModeMenu
    this.closeMenus()
    this.showModeMenu = open
  }

  private toggleModelMenu() {
    const open = !this.showModelMenu
    this.closeMenus()
    this.showModelMenu = open
    if (open) {
      this.modelSearch = ''
      this.$nextTick(() => (this.$refs.modelSearchInput as HTMLInputElement | undefined)?.focus())
    }
  }

  /** All models share one API host and key, so the menu only offers the current provider's models */
  get modelProvider() {
    return findModelEntry(this.model)?.provider
  }

  get modelOptions(): Array<{
    value: string
    label: string
    vision?: boolean
    reasoning?: boolean
    contextWindow?: number
  }> {
    return this.modelProvider?.children ?? []
  }

  get filteredModelOptions() {
    const query = this.modelSearch.trim().toLowerCase()
    if (!query) return this.modelOptions
    return this.modelOptions.filter(
      (option) => option.label.toLowerCase().includes(query) || option.value.toLowerCase().includes(query),
    )
  }

  private formatContextSize(tokens: number): string {
    return formatTokens(tokens).toUpperCase()
  }

  private chooseModel(model: string) {
    this.showModelMenu = false
    this.modelSearch = ''
    this.$emit('update:model', model)
  }

  private closeMenus() {
    this.showModeMenu = false
    this.showModelMenu = false
    this.modelSearch = ''
    this.skillMenuOpen = false
    this.closeMentionMenu()
  }

  /** Closes an open menu without letting Esc reach the panel that closes the window */
  private onEsc(event: KeyboardEvent) {
    if (!this.showModeMenu && !this.showModelMenu && !this.skillMenuOpen && !this.mentionMenuOpen) return
    this.closeMenus()
    event.stopPropagation()
  }

  get activePermission(): { mode: PermissionMode; icon: string; color?: string } {
    return this.permissionModes.find((option) => option.mode === this.permissionMode) ?? this.permissionModes[0]
  }

  get modeLabel(): string {
    return this.$t(`agent.permission.${this.permissionMode}`) as string
  }

  private chooseMode(mode: PermissionMode) {
    this.showModeMenu = false
    this.$emit('update:permissionMode', mode)
  }

  public focus(caret?: number) {
    const textarea = this.$refs.textarea as HTMLTextAreaElement
    if (textarea) {
      this.$nextTick(() => {
        textarea.focus()
        const position = caret === undefined ? textarea.value.length : caret
        textarea.selectionStart = textarea.selectionEnd = position
      })
    }
  }

  mounted() {
    document.addEventListener('click', this.closeMenus)
  }

  beforeDestroy() {
    document.removeEventListener('click', this.closeMenus)
    this.clearAttachments()
  }
}
</script>
