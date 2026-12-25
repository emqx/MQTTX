<template>
  <div class="composer-wrap credential-prompt" @keydown.esc.stop.prevent="$emit('decide', 'deny')">
    <form class="approval composer" autocomplete="off" :aria-label="title" @submit.prevent="confirm">
      <div class="credential-body" @input="error = ''">
        <div class="credential-header">
          <div class="approval-head">
            <strong class="text">{{ prompt.name || title }}</strong>
            <code dir="ltr">{{ prompt.endpoint }}</code>
          </div>
          <button
            v-if="section === 'password'"
            type="button"
            class="icon-btn"
            :aria-label="$t('settings.settings')"
            :title="$t('settings.settings')"
            @click="selectSection('login')"
          >
            <i class="el-icon-setting"></i>
          </button>
          <div v-else-if="prompt.tls" class="credential-sections" role="group" :aria-label="title">
            <button
              v-for="(label, key) in sections"
              :key="key"
              type="button"
              class="btn"
              :aria-pressed="String(section === key)"
              @click="selectSection(key)"
            >
              {{ $t(label) }}
            </button>
          </div>
        </div>
        <div v-if="prompt.changes">{{ prompt.changes }}</div>
        <el-alert
          v-if="prompt.changedBroker"
          :title="$t('agent.credentials.changedBroker')"
          type="warning"
          show-icon
          :closable="false"
        />
        <el-alert
          v-if="!prompt.tls"
          :title="$t('agent.credentials.noTls')"
          type="warning"
          show-icon
          :closable="false"
        />
        <el-alert v-else-if="needsConsent" type="warning" :closable="false">
          <label class="check">
            <input v-model="confirmedUnverified" type="checkbox" required />
            {{ $t('agent.credentials.confirmUnverified') }}
          </label>
        </el-alert>
        <el-alert
          v-else-if="!form.rejectUnauthorized"
          :title="$t('agent.credentials.unverified')"
          type="warning"
          show-icon
          :closable="false"
        />

        <div v-if="section === 'certificates'" key="certificates" class="credential-files">
          <div v-for="file in fileRows" :key="file.field" class="credential-file">
            <label :for="file.id">{{ file.label }}</label>
            <div class="file-control">
              <button
                :id="file.id"
                type="button"
                class="pick-file"
                :title="file.base || undefined"
                :aria-describedby="file.id + '-filename'"
                @click="chooseFile(file.field)"
              >
                <i class="el-icon-folder-opened" aria-hidden="true"></i>
                <span :id="file.id + '-filename'" class="filename"> <span v-text="file.name" />{{ file.ext }} </span>
              </button>
              <button
                v-if="form[file.field]"
                type="button"
                class="remove-file"
                :aria-label="$t('agent.credentials.removeFile', { field: file.label })"
                @click="setFile(file.field, '')"
              >
                <i class="el-icon-close" aria-hidden="true"></i>
              </button>
            </div>
          </div>
        </div>
        <div v-else-if="section === 'advanced'" key="advanced" class="credential-fields tls-options">
          <label class="alpn">
            ALPN
            <input id="agent-alpn" v-model.trim="form.ALPNProtocols" autocomplete="off" spellcheck="false" />
          </label>
          <label class="check">
            <input v-model="form.rejectUnauthorized" type="checkbox" @change="confirmedUnverified = false" />
            {{ $t('agent.credentials.verifyServer') }}
          </label>
        </div>
        <div v-else key="login" class="credential-fields">
          <label v-if="section === 'login'" key="username">
            {{ $t('connections.username') }}
            <input id="agent-username" v-model="form.username" autocomplete="off" spellcheck="false" />
          </label>
          <div key="password" class="password-field">
            <div v-if="section === 'login'" class="password-label">
              <label for="agent-password">{{ $t('connections.password') }}</label>
              <label v-if="prompt.hasPassword" class="check">
                <input v-model="form.removePassword" type="checkbox" />
                {{ $t('agent.credentials.removePassword') }}
              </label>
            </div>
            <input
              id="agent-password"
              :class="{ 'password-only': section === 'password' }"
              :aria-label="$t('connections.password')"
              v-model="form.password"
              type="password"
              autocomplete="new-password"
              :disabled="form.removePassword"
              :placeholder="passwordPlaceholder"
            />
          </div>
        </div>
        <el-alert v-if="error" :title="error" type="error" show-icon :closable="false" />
      </div>
      <div class="approval-actions">
        <span class="approval-meta"><i class="el-icon-lock"></i>{{ $t('agent.credentialCard.private') }}</span>
        <button type="button" class="btn text" title="Esc" @click="$emit('decide', 'deny')">
          {{ $t('common.cancel') }}
        </button>
        <button type="submit" class="btn primary" :disabled="saveDisabled">
          {{ $t(prompt.editing ? 'common.save' : 'connections.newConnections') }}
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

const FILE_FIELDS = ['ca', 'cert', 'key'] as const
type FileField = (typeof FILE_FIELDS)[number]

@Component
export default class AgentCredentialCard extends Vue {
  @Prop({ required: true }) readonly prompt!: CredentialPrompt

  private readonly sections = {
    login: 'agent.credentials.login',
    certificates: 'connections.certificates',
    advanced: 'settings.advanced',
  }
  private form = { ...this.prompt.initial }
  private section = this.initialSection()
  private error = ''
  private picking = false
  private confirmedUnverified = false

  get title(): string {
    const key = this.prompt.focus === 'default' ? 'title' : this.prompt.focus + 'Title'
    return this.$tc('agent.credentials.' + key)
  }

  private initialSection(): keyof typeof this.sections | 'password' {
    const { focus, initial, mqttVersion } = this.prompt
    if (focus === 'tls') return 'certificates'
    if (focus === 'password' && (initial.username || mqttVersion === '5.0')) return 'password'
    return 'login'
  }

  get passwordPlaceholder(): string {
    if (this.form.removePassword) return ''
    if (this.section === 'password') return this.$tc('agent.credentials.newPassword')
    return this.prompt.hasPassword ? this.$tc('agent.credentials.keepPassword') : ''
  }

  get filesChanged(): boolean {
    return FILE_FIELDS.some((key) => this.form[key] !== this.prompt.initial[key])
  }

  get needsConsent(): boolean {
    return this.prompt.hasSavedCredentials && this.prompt.initial.rejectUnauthorized && !this.form.rejectUnauthorized
  }

  get saveDisabled(): boolean {
    if (this.picking || (this.needsConsent && !this.confirmedUnverified)) return true
    const { initial, editing, changedBroker, previousName, changes } = this.prompt
    if (!editing || changedBroker || previousName || changes) return false
    const fields = Object.keys(initial) as (keyof typeof initial)[]
    return fields.every((key) => this.form[key] === initial[key])
  }

  mounted() {
    const target = { default: 'username', password: 'password', tls: 'ca' }[this.prompt.focus]
    this.$el.querySelector<HTMLElement>('#agent-' + target)?.focus()
  }

  beforeDestroy() {
    this.form.password = ''
  }

  private selectSection(section: keyof typeof this.sections) {
    this.section = section
    this.error = ''
  }

  get fileRows() {
    return FILE_FIELDS.map((field) => {
      const { base, name, ext } = path.parse(this.form[field] || '')
      return {
        field,
        id: 'agent-' + field,
        label: this.$t('agent.credentials.' + field),
        base,
        name: base ? name : this.$t('agent.credentials.chooseFile'),
        ext,
      }
    })
  }

  private setFile(field: FileField, value: string) {
    this.form[field] = value
    this.error = ''
    if (!value) this.$el.querySelector<HTMLElement>('#agent-' + field)?.focus()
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
    const { username, password, removePassword } = this.form
    const usesPassword = !removePassword && (this.prompt.hasPassword || password)
    if (this.prompt.mqttVersion !== '5.0' && usesPassword && !username) {
      this.section = 'login'
      return this.$tc('agent.credentials.usernameRequired')
    }
    if (!this.filesChanged) return ''
    const error = this.validateFiles()
    if (error) this.section = 'certificates'
    return error
  }

  private validateFiles(): string {
    const { ca, cert, key } = this.form
    if (Boolean(cert) !== Boolean(key)) return this.$tc('agent.credentials.pairRequired')
    try {
      if (ca) readCertificates(readCertificateFile(ca))
      if (!cert) return ''
      const [leaf] = readCertificates(readCertificateFile(cert))
      const privateKey = crypto.createPrivateKey(readCertificateFile(key))
      if (!leaf.checkPrivateKey(privateKey)) return this.$tc('agent.credentials.pairRequired')
    } catch {
      return this.$tc('agent.credentials.fileError')
    }
    return ''
  }

  private confirm() {
    if (this.saveDisabled) return
    this.error = this.validate()
    if (this.error) return
    this.prompt.save(this.form, this.filesChanged)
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
    box-shadow: none;
    &:focus-within {
      border-color: var(--color-border-default);
    }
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
  .el-alert {
    padding: 6px 10px;
    &.el-alert--warning {
      background: color-mix(in srgb, var(--color-main-yellow) 10%, var(--color-bg-normal));
    }
    &.el-alert--error {
      background: color-mix(in srgb, var(--color-minor-red) 8%, var(--color-bg-normal));
    }
    .el-alert__title,
    .el-alert__description {
      margin: 0;
      font-size: 12px;
      line-height: 1.5;
    }
  }
  .credential-header {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--agent-space-2);
  }
  .approval-head {
    flex-wrap: wrap;
    row-gap: 2px;
    .text {
      flex: none;
      max-width: 100%;
    }
    code {
      color: var(--color-text-default);
      font-size: 12px;
    }
  }
  .credential-sections {
    display: flex;
    flex-wrap: wrap;
    gap: 2px;
    padding: 2px;
    background: var(--agent-chip-bg);
    border-radius: var(--agent-radius-sm);
    .btn {
      height: 24px;
      padding: 0 10px;
      border: 0;
      border-radius: var(--agent-radius-xs);
      color: var(--color-text-default);
      background: transparent;
      font-size: 12px;
      &:hover {
        color: var(--color-main-green);
      }
      &[aria-pressed='true'] {
        background: var(--color-bg-normal);
        color: var(--color-text-title);
        box-shadow: 0 1px 3px var(--color-shadow-card);
      }
    }
  }
  .credential-fields {
    display: grid;
    grid-auto-flow: column;
    grid-auto-columns: minmax(0, 1fr);
    gap: var(--agent-space-3);
    align-items: center;
  }
  // Keep the tabs in place when switching between login, files and TLS options.
  .credential-body:has(.credential-sections) .credential-fields {
    min-height: 112px;
  }
  .credential-fields > label,
  .password-field {
    min-width: 0;
    display: grid;
    line-height: 18px;
    gap: 6px;
    color: var(--color-text-default);
    font-size: 12px;
  }
  .password-label {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--agent-space-1);
  }
  .tls-options {
    grid-auto-columns: minmax(0, 1fr) auto;
    column-gap: var(--agent-space-6);
    .alpn {
      grid-template-columns: auto minmax(0, 1fr);
      align-items: center;
      font-size: 13px;
    }
  }
  .credential-body .check {
    display: flex;
    align-items: center;
    gap: 6px;
    input {
      margin: 0;
      accent-color: var(--color-main-green);
    }
  }
  .tls-options .check {
    font-size: 13px;
  }
  input:not([type='checkbox']) {
    min-width: 0;
    border: 1px solid var(--color-border-default);
    border-radius: var(--agent-radius-sm);
    color: var(--color-text-title);
    background: var(--color-bg-normal);
    font: inherit;
    font-size: 13px;
    padding: 0 10px;
    height: 36px;
    &:focus {
      border-color: var(--color-main-green);
    }
    &.password-only {
      height: auto;
      padding: 2px 0;
      border: 0;
    }
  }
  .credential-files {
    display: grid;
    grid-template-columns: fit-content(38%) minmax(0, 1fr);
    gap: var(--agent-space-2) var(--agent-space-3);
  }
  .credential-file {
    display: grid;
    grid-column: 1 / -1;
    grid-template-columns: subgrid;
    align-items: center;
    color: var(--color-text-default);
    label {
      cursor: pointer;
    }
  }
  .file-control {
    display: flex;
    align-items: center;
    min-width: 0;
    border: 1px solid var(--color-border-default);
    border-radius: var(--agent-radius-xs);
    button {
      background: transparent;
      border: 0;
      padding: 0 10px;
      height: 30px;
      font: inherit;
      cursor: pointer;
      &:focus-visible {
        outline: 1px solid var(--color-main-green);
        outline-offset: -1px;
        border-radius: var(--agent-radius-xs);
      }
    }
  }
  .pick-file {
    flex: 1;
    display: flex;
    align-items: center;
    gap: var(--agent-space-2);
    min-width: 0;
    color: var(--color-text-title);
    i,
    &:hover {
      color: var(--color-main-green);
    }
  }
  .filename {
    display: flex;
    overflow: hidden;
    white-space: nowrap;
    span {
      overflow: hidden;
      text-overflow: ellipsis;
    }
  }
  .file-control .remove-file {
    width: 30px;
    padding: 0;
    opacity: 0;
    pointer-events: none;
    color: var(--color-text-default);
    font-size: 14px;
    &:hover {
      color: var(--color-minor-red);
    }
  }
  .credential-file:hover .remove-file,
  .remove-file:focus-visible {
    opacity: 1;
    pointer-events: auto;
  }
  .approval-actions {
    align-items: center;
    justify-content: flex-end;
    gap: var(--agent-space-1);
  }
  .approval-meta {
    margin-right: auto;
    gap: var(--agent-space-1);
    align-items: center;
  }
  .btn.primary:disabled {
    opacity: 0.5;
    cursor: default;
  }
}

.agent-panel.is-narrow .credential-prompt {
  .credential-header {
    gap: var(--agent-space-1);
  }
  .file-control .pick-file {
    padding: 0 6px;
    font-size: 12px;
    gap: var(--agent-space-1);
  }
  .credential-fields {
    grid-auto-flow: row;
    grid-auto-columns: minmax(0, 1fr);
  }
  .tls-options {
    min-height: 132px;
    align-content: center;
  }
}
</style>
