<template>
  <div class="composer-wrap credential-prompt" @keydown.esc.stop.prevent="$emit('decide', 'deny')">
    <form class="approval composer" autocomplete="off" :aria-label="title" @submit.prevent="confirm">
      <div class="credential-body">
        <div class="approval-head">
          <i class="dot" aria-hidden="true"></i>
          <strong class="text">{{ title }}</strong>
          <span v-if="prompt.name">· {{ prompt.name }}</span>
          <code dir="ltr">{{ prompt.endpoint }}</code>
        </div>
        <div v-if="prompt.changes">{{ prompt.changes }}</div>
        <div v-if="prompt.changedBroker" role="alert">{{ $t('agent.credentials.changedBroker') }}</div>
        <div v-if="!prompt.tls" role="alert">{{ $t('agent.credentials.noTls') }}</div>
        <div v-else-if="!form.rejectUnauthorized" role="alert">{{ $t('agent.credentials.unverified') }}</div>
        <div v-if="prompt.focus !== 'tls' || expanded" class="credential-fields">
          <label v-if="showUsername">
            {{ $t('connections.username') }}
            <input id="agent-username" v-model="form.username" autocomplete="off" spellcheck="false" />
          </label>
          <label>
            <span v-if="showUsername">{{ $t('connections.password') }}</span>
            <input
              id="agent-password"
              :class="{ 'password-only': !showUsername }"
              :aria-label="$t('connections.password')"
              v-model="form.password"
              type="password"
              autocomplete="new-password"
              :disabled="form.removePassword"
              :placeholder="passwordPlaceholder"
            />
          </label>
        </div>
        <label v-if="prompt.hasPassword && (expanded || form.removePassword)">
          <input v-model="form.removePassword" type="checkbox" />
          {{ $t('agent.credentials.removePassword') }}
        </label>
        <div v-if="prompt.tls && (prompt.focus === 'tls' || expanded)" class="credential-files">
          <span v-for="field in files" :key="field">
            <button :id="'agent-' + field" type="button" class="btn" @click="chooseFile(field)">
              <i class="el-icon-folder-opened"></i>
              {{ $t('connections.' + field) }}
              <span v-if="form[field]">{{ fileName(form[field]) }}</span>
            </button>
            <button
              v-if="form[field]"
              type="button"
              class="icon-btn"
              :aria-label="$t('agent.attachments.remove')"
              @click="setFile(field, '')"
            >
              <i class="el-icon-circle-close"></i>
            </button>
          </span>
        </div>
        <div v-if="expanded && prompt.tls" class="credential-fields">
          <label>
            <input v-model="form.rejectUnauthorized" type="checkbox" />
            {{ $t('agent.credentials.verifyServer') }}
          </label>
          <label
            >ALPN <input id="agent-alpn" v-model.trim="form.ALPNProtocols" autocomplete="off" spellcheck="false"
          /></label>
        </div>
        <div v-if="error" role="alert">{{ error }}</div>
      </div>
      <div class="approval-actions">
        <span class="approval-meta"><i class="el-icon-lock"></i>{{ $t('agent.credentialCard.private') }}</span>
        <button
          v-if="prompt.tls || prompt.hasPassword || prompt.focus === 'password'"
          type="button"
          class="btn text advanced"
          :aria-expanded="String(expanded)"
          @click="expanded = !expanded"
        >
          {{ $t('settings.advanced') }} <i :class="expanded ? 'el-icon-arrow-down' : 'el-icon-arrow-up'"></i>
        </button>
        <button type="button" class="btn text cancel" @click="$emit('decide', 'deny')">
          {{ $t('common.cancel') }}
        </button>
        <button type="submit" class="btn primary" :disabled="unchanged">
          {{ $t(prompt.editing ? 'common.save' : 'connections.newConnections') }}
          <span v-if="prompt.focus !== 'tls'" class="kbd">↵</span>
        </button>
      </div>
    </form>
  </div>
</template>

<script lang="ts">
import crypto from 'crypto'
import path from 'path'
import { Component, Prop, Vue } from 'vue-property-decorator'
import type { CredentialPrompt } from '@/utils/ai/agent/credentialPrompt'
import { pickCertificateFile, readCertificateFile, readCertificates } from '@/utils/ai/agent/certificateFile'

type FileField = 'ca' | 'cert' | 'key'

@Component
export default class AgentCredentialCard extends Vue {
  @Prop({ required: true }) readonly prompt!: CredentialPrompt

  private readonly files: FileField[] = ['ca', 'cert', 'key']
  private form = { ...this.prompt.initial }
  private expanded = false
  private error = ''
  private picking = false

  get title(): string {
    const key = this.prompt.focus === 'default' ? 'title' : this.prompt.focus + 'Title'
    return this.$tc('agent.credentials.' + key)
  }

  get showUsername(): boolean {
    return (
      this.expanded ||
      this.prompt.focus === 'default' ||
      (!this.prompt.initial.username && this.prompt.mqttVersion !== '5.0')
    )
  }

  get passwordPlaceholder(): string {
    if (this.form.removePassword) return ''
    if (!this.showUsername) return this.$tc('agent.credentials.newPassword')
    return this.prompt.hasPassword ? this.$tc('agent.credentials.keepPassword') : ''
  }

  get filesChanged(): boolean {
    return this.files.some((key) => this.form[key] !== this.prompt.initial[key])
  }

  get unchanged(): boolean {
    const { initial, editing, changedBroker, previousName, changes } = this.prompt
    return (
      this.picking ||
      (editing &&
        !changedBroker &&
        !previousName &&
        !changes &&
        (Object.keys(initial) as (keyof typeof initial)[]).every((key) => this.form[key] === initial[key]))
    )
  }

  mounted() {
    const focus = this.prompt.focus
    const target = focus === 'password' ? 'password' : focus === 'tls' ? 'ca' : 'username'
    this.$el.querySelector<HTMLElement>('#agent-' + target)?.focus()
  }

  beforeDestroy() {
    this.form.password = ''
  }

  private fileName(file: string) {
    return path.basename(file)
  }

  private setFile(field: FileField, value: string) {
    this.form[field] = value
    this.error = ''
  }

  private async chooseFile(field: FileField) {
    if (this.picking) return
    this.picking = true
    try {
      const file = await pickCertificateFile(field)
      if (file) this.setFile(field, file)
    } catch {
      this.error = this.$tc('agent.credentials.fileError')
    } finally {
      this.picking = false
    }
  }

  private validate(): string {
    const { ca, cert, key, username, password, removePassword } = this.form
    if (this.prompt.mqttVersion !== '5.0' && !removePassword && (this.prompt.hasPassword || password) && !username) {
      this.expanded = true
      return this.$tc('agent.credentials.usernameRequired')
    }
    if (!this.filesChanged) return ''
    if (Boolean(cert) !== Boolean(key)) return this.$tc('agent.credentials.pairRequired')
    try {
      if (ca) readCertificates(readCertificateFile(ca))
      if (cert) {
        const [leaf] = readCertificates(readCertificateFile(cert))
        if (!leaf.checkPrivateKey(crypto.createPrivateKey(readCertificateFile(key)))) {
          return this.$tc('agent.credentials.pairRequired')
        }
      }
    } catch {
      return this.$tc('agent.credentials.fileError')
    }
    return ''
  }

  private confirm() {
    if (this.unchanged) return
    this.error = this.validate()
    if (this.error) return
    this.prompt.save(this.form, this.filesChanged || this.prompt.changedBroker || !this.prompt.editing)
    this.$emit('decide', 'once')
  }
}
</script>

<style lang="scss">
.agent-panel .credential-prompt {
  display: flex;
  flex-direction: column;
  max-height: 65%;
  .approval {
    width: 100%;
    min-height: 0;
    padding: var(--agent-space-3);
  }
  .credential-body {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: var(--agent-space-3);
    overflow-y: auto;
    margin: -3px;
    padding: 3px;
    overflow-wrap: anywhere;
    font-size: 13px;
  }
  .approval-head,
  .credential-fields,
  .credential-files {
    display: flex;
    flex-wrap: wrap;
    gap: var(--agent-space-2);
  }
  .approval-head code {
    color: var(--color-text-light);
    font-size: 12px;
  }
  .credential-fields label,
  .credential-files > span {
    display: flex;
    gap: var(--agent-space-2);
    align-items: center;
    min-width: 0;
  }
  .credential-fields label {
    flex: 1 1 210px;
  }
  input:not([type='checkbox']) {
    flex: 1;
    min-width: 0;
    border: 1px solid var(--color-border-default);
    border-radius: var(--agent-radius-xs);
    color: var(--color-text-title);
    background: var(--color-bg-normal);
    font: inherit;
    padding: 6px 8px;
    &:focus {
      border-color: var(--color-main-green);
    }
    &.password-only {
      padding: 2px 0;
      border: 0;
    }
  }
  .credential-files .btn {
    min-width: 0;
    span {
      overflow: hidden;
      text-overflow: ellipsis;
    }
  }
  .approval-actions {
    align-items: center;
    gap: var(--agent-space-1);
  }
  .approval-meta {
    margin-right: auto;
    gap: var(--agent-space-1);
    align-items: center;
  }
  input[type='checkbox'] {
    accent-color: var(--color-main-green);
  }
  .btn.advanced:hover {
    color: var(--color-main-green);
  }
  .btn.primary:disabled {
    opacity: 0.5;
    cursor: default;
  }
  [role='alert'] {
    color: var(--color-minor-red);
  }
}
</style>
