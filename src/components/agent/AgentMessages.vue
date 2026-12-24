<template>
  <div
    ref="scroll"
    class="messages"
    @scroll.passive="onScroll"
    @wheel.passive="onWheel"
    @touchstart.passive="onTouchStart"
  >
    <agent-welcome
      v-if="messages.length === 0 && !isSending && !streamingMessage"
      @suggest="$emit('suggest', $event)"
    />

    <div ref="column" class="column conversation">
      <template v-for="message in messages">
        <div v-if="message.role === 'user'" :key="message.id" class="turn-user">
          <div class="user-message">
            <div v-if="skillsOf(message).length" class="user-skills">
              <span
                v-for="(skill, skillIndex) in skillsOf(message)"
                :key="skillIndex"
                class="user-skill"
                data-test="skill-chip"
              >
                <i class="chip-ico" :class="skillIcon(skill)"></i>
                <span class="chip-name" :title="skillChipLabel(skill)">{{ skillChipLabel(skill) }}</span>
              </span>
            </div>
            <div v-if="connectionsOf(message).length" class="user-skills">
              <span
                v-for="(connection, connectionIndex) in connectionsOf(message)"
                :key="connectionIndex"
                class="user-mention"
                :class="{ openable: connectionExists(connection), gone: !connectionExists(connection) }"
                :title="connectionExists(connection) ? '' : $t('agent.mentions.gone')"
                data-test="connection-chip"
                @click="openConnection(connection)"
              >
                <span class="chip-dot" :class="{ off: !connectionConnected(connection) }"></span>
                <span class="chip-name" :title="connectionChipLabel(connection)"
                  ><span class="chip-at">@</span>{{ connectionChipLabel(connection) }}</span
                >
              </span>
            </div>
            <div v-if="attachmentsOf(message).length" class="user-attachments">
              <template v-for="(attachment, attachmentIndex) in attachmentsOf(message)">
                <img
                  v-if="attachment.kind === 'image' && imageUrl(attachment)"
                  :key="attachmentIndex"
                  class="user-image"
                  :src="imageUrl(attachment)"
                  :alt="attachment.name"
                  @click="openImage(attachment)"
                />
                <span v-else-if="attachment.kind === 'image'" :key="attachmentIndex" class="user-image-missing">{{
                  $t('agent.fileCard.missing')
                }}</span>
                <span
                  v-else
                  :key="attachmentIndex"
                  class="user-file"
                  :class="`kind-${attachment.kind}`"
                  :title="attachment.path || attachment.name"
                >
                  <span class="user-file-name">{{ attachment.name }}</span>
                  <span class="user-file-size">{{ formatSize(attachment.size) }}</span>
                </span>
              </template>
            </div>
            <div v-if="message.content" class="bubble">{{ message.content }}</div>
            <div v-if="message.content" class="msg-actions user-actions">
              <button
                type="button"
                class="icon-btn"
                :class="{ copied: copiedMessageId === message.id }"
                :data-tip="copiedMessageId === message.id ? $t('common.copied') : $t('agent.copy')"
                :aria-label="copiedMessageId === message.id ? $t('common.copied') : $t('agent.copy')"
                @click="copyUser(message)"
              >
                <i :class="copiedMessageId === message.id ? 'el-icon-check' : 'iconfont icon-copy'"></i>
              </button>
            </div>
          </div>
        </div>
        <div v-else-if="message.role === 'assistant'" :key="message.id" class="turn-agent">
          <div class="avatar"><agent-icon :size="16" colored /></div>
          <div class="agent-content">
            <block-render
              v-for="(block, index) in blocksOf(message)"
              :key="index"
              :block="block"
              :connection-names="connectionNames"
              @approve="$emit('approve', $event)"
              @continue="$emit('continue')"
              @view="$emit('view', $event)"
            />
            <div class="msg-actions" :class="{ always: message === lastAssistant }">
              <button
                type="button"
                class="icon-btn"
                :class="{ copied: copiedMessageId === message.id }"
                :data-tip="copiedMessageId === message.id ? $t('common.copied') : $t('agent.copy')"
                :aria-label="copiedMessageId === message.id ? $t('common.copied') : $t('agent.copy')"
                @click="copy(message)"
              >
                <i :class="copiedMessageId === message.id ? 'el-icon-check' : 'iconfont icon-copy'"></i>
              </button>
              <button
                v-if="message === lastAssistant"
                type="button"
                class="icon-btn"
                :data-tip="$t('agent.regenerate')"
                :aria-label="$t('agent.regenerate')"
                @click="$emit('regenerate')"
              >
                <i class="iconfont icon-refresh"></i>
              </button>
            </div>
            <div
              v-if="message === lastAssistant && followUps.length"
              class="follow-ups"
              role="list"
              data-test="follow-ups"
            >
              <button
                v-for="item in followUps"
                :key="item.id"
                type="button"
                class="follow-up-pill"
                role="listitem"
                @click="$emit('suggest', $t(item.promptKey))"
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
          </div>
        </div>
        <div v-else-if="compactionOf(message)" :key="message.id" class="compaction" data-test="compaction">
          <button
            type="button"
            class="compaction-head"
            :aria-expanded="String(expandedCompaction === message.id)"
            @click="toggleCompaction(message.id)"
          >
            <span class="rule"></span>
            <span class="label">
              <i class="el-icon-collection-tag compaction-ico" aria-hidden="true"></i>
              {{ $t('agent.compacted') }}
              <i :class="expandedCompaction === message.id ? 'el-icon-arrow-up' : 'el-icon-arrow-down'"></i>
            </span>
            <span class="rule"></span>
          </button>
          <p v-if="expandedCompaction === message.id" class="compaction-summary">{{ compactionOf(message).summary }}</p>
        </div>
      </template>

      <div v-if="compacting" class="turn-agent" data-test="compacting">
        <div class="avatar"><agent-icon :size="16" colored /></div>
        <div class="agent-content">
          <div class="thinking">
            <i class="el-icon-loading"></i>
            <span class="shimmer">{{ $t('agent.compacting') }}</span>
          </div>
        </div>
      </div>

      <div v-if="!compacting && (isSending || streamingBlocks.length)" class="turn-agent is-streaming">
        <div class="avatar"><agent-icon :size="16" colored /></div>
        <div class="agent-content">
          <agent-thinking
            v-if="isSending && !hasReasoningPart(streamingMessage)"
            :reasoning="''"
            :is-streaming="true"
          />
          <block-render
            v-for="(block, index) in streamingBlocks"
            :key="index"
            :block="block"
            :connection-names="connectionNames"
            @approve="$emit('approve', $event)"
            @continue="$emit('continue')"
            @view="$emit('view', $event)"
          />
        </div>
      </div>

      <div v-if="errorMessage" class="error-block">
        <span class="ico">
          <i class="el-icon-warning-outline"></i>
        </span>
        <div class="msg-text">
          <b>{{ $t('agent.requestFailed') }}</b
          >{{ errorMessage }}
        </div>
        <button class="btn" type="button" @click="$emit('retry')">{{ $t('agent.retry') }}</button>
      </div>
    </div>

    <transition name="agent-jump">
      <button
        v-if="showJump"
        type="button"
        class="jump"
        :class="{ 'has-activity': Boolean(streamingMessage || isSending) }"
        :aria-label="$t('agent.jumpToLatest')"
        :title="$t('agent.jumpToLatest')"
        @click="jumpToBottom"
      >
        <i class="el-icon-arrow-down"></i>
      </button>
    </transition>
  </div>
</template>

<script lang="ts">
import { Component, Vue, Prop, Watch } from 'vue-property-decorator'
import { Getter } from 'vuex-class'
import fs from 'fs'
import { shell } from '@electron/remote'
import {
  AgentAttachmentPart,
  AgentCompactionPart,
  AgentConnectionPart,
  AgentMessage,
  AgentMessagePart,
  AgentSkillPart,
} from '@/types/agent'
import { formatBytes } from '@/utils/formatter'
import { resolveArchiveSync } from '@/utils/ai/agent/files'
import { AgentSkillName, SKILL_ICONS, renderSkillChip } from '@/utils/ai/agent/skills'
import { isConnectionConnected } from '@/utils/ai/agent/mentions'
import { compactionPartOf, getPartsText } from '@/utils/ai/agent/messageParts'
import type { FollowUpSuggestion } from '@/utils/ai/agent/followUps'
import AgentWelcome from './AgentWelcome.vue'
import AgentThinking from './AgentThinking.vue'
import AgentIcon from './AgentIcon.vue'
import BlockRender from './BlockRender.vue'

@Component({ components: { AgentWelcome, AgentThinking, AgentIcon, BlockRender } })
export default class AgentMessages extends Vue {
  /** Live client per connection id, for the state dot of a mentioned connection */
  @Getter('activeConnection') private activeConnection!: ActiveConnection

  @Prop({ default: () => [] }) readonly messages!: AgentMessage[]
  @Prop({ default: null }) readonly streamingMessage!: AgentMessage | null
  @Prop({ default: false }) readonly isSending!: boolean
  @Prop({ default: () => ({}) }) readonly connectionNames!: Record<string, string>
  @Prop({ default: null }) readonly errorMessage!: string | null
  /** A summary of the older turns is being written before the reply starts */
  @Prop({ default: false }) readonly compacting!: boolean
  /** Follow-up suggestions shown under the last reply */
  @Prop({ default: () => [] }) readonly followUps!: FollowUpSuggestion[]

  private showJump = false
  /** Stick-to-bottom lock (inspired by AI Elements Conversation / use-stick-to-bottom) */
  private stickToBottom = true
  private imageUrls: Record<string, string> = {}
  /** Id of the compaction summary the user expanded */
  private expandedCompaction: string | null = null
  /** Id of the message whose copy button recently succeeded */
  private copiedMessageId: string | null = null
  private copyTimer: number | null = null
  private resizeObserver: ResizeObserver | null = null

  private compactionOf(message: AgentMessage): AgentCompactionPart | undefined {
    return compactionPartOf(message)
  }

  private toggleCompaction(id: string): void {
    this.expandedCompaction = this.expandedCompaction === id ? null : id
  }

  get scrollEl(): HTMLElement {
    return this.$refs.scroll as HTMLElement
  }

  get lastAssistant(): AgentMessage | null {
    if (this.streamingMessage || this.isSending) return null
    return [...this.messages].reverse().find((message) => message.role === 'assistant') ?? null
  }

  get streamingBlocks() {
    return this.streamingMessage ? AgentMessages.buildBlocks(this.streamingMessage, true) : []
  }

  private blocksOf(message: AgentMessage) {
    // Historical messages never change, so their blocks are built once
    const cached = AgentMessages.blockCache.get(message)
    if (cached) return cached
    const blocks = AgentMessages.buildBlocks(message, false)
    AgentMessages.blockCache.set(message, blocks)
    return blocks
  }

  private hasReasoningPart(message: AgentMessage | null): boolean {
    return (message?.parts ?? []).some((part) => part.type === 'reasoning')
  }

  static blockCache = new WeakMap<AgentMessage, any[]>()

  /**
   * Groups consecutive tool parts so the message renders as thinking / text / steps / approval blocks.
   * A legacy message that stored the whole reply's thinking in one string gets a leading thinking block.
   */
  static buildBlocks(message: AgentMessage, streaming = false): any[] {
    const blocks: any[] = []
    const parts = message.parts ?? []
    if (message.reasoning && !parts.some((part) => part.type === 'reasoning')) {
      blocks.push({ kind: 'reasoning', part: { text: message.reasoning }, streaming: false })
    }
    let steps: Extract<AgentMessagePart, { type: 'tool' }>[] = []
    const flush = () => {
      if (!steps.length) return
      const pending = steps.filter((part) => part.state === 'awaiting-approval')
      const [first] = pending
      // The prompt already identifies a single pending connection. Keep parallel targets visible.
      if (steps.length > 1 || first?.toolName !== 'connect') {
        blocks.push({ kind: 'steps', steps })
        for (const part of steps) {
          if (part.toolName === 'save_files' && part.state === 'done') blocks.push({ kind: 'file', part })
        }
      }
      if (first) blocks.push({ kind: 'approval', part: first, pendingCount: pending.length })
      steps = []
    }
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i]
      const isLast = i === parts.length - 1
      if (part.type === 'text') {
        flush()
        if (part.text) blocks.push({ kind: 'text', content: part.text, streaming: streaming && isLast })
      } else if (part.type === 'reasoning') {
        flush()
        blocks.push({ kind: 'reasoning', part, streaming: streaming && isLast && part.finishedAt === undefined })
      } else if (part.type === 'step-limit') {
        flush()
        blocks.push({ kind: 'stepLimit', steps: part.steps })
      } else if (part.type === 'tool' && part.credentials) {
        // The pending prompt occupies the composer. Only its result belongs in the transcript.
        if (streaming && part.state === 'awaiting-credentials') continue
        flush()
        const stale = !streaming && (part.state === 'awaiting-credentials' || part.state === 'running')
        blocks.push({ kind: 'credentials', state: stale ? 'error' : part.state })
      } else if (part.type === 'tool') {
        steps.push(part)
      }
    }
    flush()
    return blocks
  }

  private onWheel(event: WheelEvent) {
    // Any deliberate upward scroll immediately releases stick-to-bottom so streaming never fights the user
    if (event.deltaY < 0) {
      this.stickToBottom = false
    }
  }

  private onTouchStart() {
    if (!this.isNearBottom(24)) {
      this.stickToBottom = false
    }
  }

  private onScroll() {
    const el = this.scrollEl
    if (!el) return
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight
    this.showJump = distance > 160
    if (distance <= 24) {
      this.stickToBottom = true
    } else if (distance > 80) {
      this.stickToBottom = false
    }
    if (el.scrollTop < 40) this.$emit('load-more')
  }

  private jumpToBottom() {
    this.stickToBottom = true
    this.scrollToBottom('smooth')
  }

  public scrollToBottom(behavior: ScrollBehavior = 'smooth') {
    const el = this.scrollEl
    if (!el) return
    this.stickToBottom = true
    if (behavior === 'auto') {
      el.scrollTop = el.scrollHeight
    } else {
      el.scrollTo({ top: el.scrollHeight, behavior })
    }
    this.showJump = false
  }

  public isNearBottom(threshold = 80): boolean {
    const el = this.scrollEl
    return !el || el.scrollHeight - el.scrollTop - el.clientHeight < threshold
  }

  private markCopied(messageId: string) {
    this.copiedMessageId = messageId
    if (this.copyTimer !== null) window.clearTimeout(this.copyTimer)
    this.copyTimer = window.setTimeout(() => {
      this.copiedMessageId = null
      this.copyTimer = null
    }, 1800)
  }

  private copy(message: AgentMessage) {
    const text = getPartsText(message.parts ?? []) || message.content
    this.$emit('copy', text)
    this.markCopied(message.id)
  }

  private copyUser(message: AgentMessage) {
    this.$emit('copy', message.content)
    this.markCopied(message.id)
  }

  private attachmentsOf(message: AgentMessage): AgentAttachmentPart[] {
    return (message.parts ?? []).filter((part): part is AgentAttachmentPart => part.type === 'attachment')
  }

  private skillsOf(message: AgentMessage): AgentSkillPart[] {
    return (message.parts ?? []).filter((part): part is AgentSkillPart => part.type === 'skill')
  }

  private connectionsOf(message: AgentMessage): AgentConnectionPart[] {
    return (message.parts ?? []).filter((part): part is AgentConnectionPart => part.type === 'connection')
  }

  /** The connection still exists, so the chip can open it */
  private connectionExists(part: AgentConnectionPart): boolean {
    return Boolean(this.connectionNames[part.connectionId])
  }

  /** Live state of the mentioned connection, shown by the chip dot */
  private connectionConnected(part: AgentConnectionPart): boolean {
    return isConnectionConnected(this.activeConnection, part.connectionId)
  }

  /** The icon the `/` menu shows for this skill, so both chips look the same */
  private skillIcon(skill: AgentSkillPart): string {
    return SKILL_ICONS[skill.skill as AgentSkillName] ?? ''
  }

  /** The current name of the connection, falling back to the name stored with the message */
  private connectionChipLabel(part: AgentConnectionPart): string {
    return this.connectionNames[part.connectionId] || part.name
  }

  private openConnection(part: AgentConnectionPart) {
    if (this.connectionExists(part)) this.$emit('view', part.connectionId)
  }

  private skillChipLabel(skill: AgentSkillPart): string {
    return renderSkillChip(skill.skill, (key) => this.$t(key) as string)
  }

  private formatSize(size: number): string {
    return formatBytes(size)
  }

  private imageUrl(part: AgentAttachmentPart): string {
    return part.relativePath ? this.imageUrls[part.relativePath] ?? '' : ''
  }

  private openImage(part: AgentAttachmentPart) {
    if (!part.relativePath) return
    const filePath = resolveArchiveSync(part.relativePath)
    if (filePath) shell.openPath(filePath)
  }

  /** Loads attached images from disk into blob URLs, once per file, and releases the ones no longer shown */
  private syncImageUrls() {
    const live = new Set<string>()
    for (const message of this.messages) {
      for (const part of this.attachmentsOf(message)) {
        if (part.kind !== 'image' || !part.relativePath) continue
        live.add(part.relativePath)
        if (this.imageUrls[part.relativePath] !== undefined) continue
        const filePath = resolveArchiveSync(part.relativePath)
        let url = ''
        if (filePath) {
          try {
            const data = new Uint8Array(fs.readFileSync(filePath))
            url = URL.createObjectURL(new Blob([data], { type: part.mediaType || 'image/png' }))
          } catch {
            url = ''
          }
        }
        this.$set(this.imageUrls, part.relativePath, url)
      }
    }
    for (const path of Object.keys(this.imageUrls)) {
      if (live.has(path)) continue
      const url = this.imageUrls[path]
      if (url) URL.revokeObjectURL(url)
      this.$delete(this.imageUrls, path)
    }
  }

  /** Follows growing content instantaneously when locked to bottom, avoiding smooth-scroll jitter during streaming */
  private followNewContent() {
    if (!this.stickToBottom) return
    this.$nextTick(() => {
      if (this.stickToBottom) this.scrollToBottom('auto')
    })
  }

  @Watch('messages')
  onMessagesChange() {
    this.syncImageUrls()
    this.followNewContent()
  }

  @Watch('streamingMessage')
  onStreamingChange() {
    this.followNewContent()
  }

  mounted() {
    this.syncImageUrls()
    const column = this.$refs.column as HTMLElement | undefined
    if (column && typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        if (this.stickToBottom) {
          const el = this.scrollEl
          if (el) el.scrollTop = el.scrollHeight
        }
      })
      this.resizeObserver.observe(column)
    }
  }

  beforeDestroy() {
    if (this.copyTimer !== null) window.clearTimeout(this.copyTimer)
    if (this.resizeObserver) {
      this.resizeObserver.disconnect()
      this.resizeObserver = null
    }
    for (const url of Object.values(this.imageUrls)) {
      if (url) URL.revokeObjectURL(url)
    }
  }
}
</script>
