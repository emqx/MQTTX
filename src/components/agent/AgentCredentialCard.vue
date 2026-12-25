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
            v-if="onlyPassword"
            type="button"
            class="icon-btn"
            :aria-label="$t('settings.settings')"
            :title="$t('settings.settings')"
            @click="selectSection(section)"
          >
            <i class="el-icon-setting"></i>
          </button>
          <div v-else-if="tabs.length > 1" class="credential-sections" role="group" :aria-label="title">
            <button
              v-for="tab in tabs"
              :key="tab.section"
              type="button"
              class="btn"
              :aria-pressed="String(section === tab.section)"
              @click="selectSection(tab.section)"
            >
              {{ $t(tab.label) }}
            </button>
          </div>
        </div>
        <div v-if="prompt.proxy">
          {{ $t('connections.proxy') }} <code dir="ltr">{{ prompt.proxy }}</code>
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
          v-if="prompt.newProxy === 'replaced'"
          :title="$t('agent.credentials.changedProxy')"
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
          v-else-if="!form.values.rejectUnauthorized"
          :title="$t('agent.credentials.unverified')"
          type="warning"
          show-icon
          :closable="false"
        />

        <div :key="section" class="credential-section">
          <div v-if="inputs.length" class="credential-fields" :class="{ 'tls-options': section === 'advanced' }">
            <template v-for="field in inputs">
              <label v-if="field.control === 'checkbox'" :key="field.name" class="check">
                <input :id="field.id" v-model="form.values[field.name]" type="checkbox" />
                {{ field.label }}
              </label>
              <label v-else-if="field.control === 'text'" :key="field.name">
                {{ field.label }}
                <input :id="field.id" v-model="form.values[field.name]" autocomplete="off" spellcheck="false" />
              </label>
              <div v-else :key="field.name" class="password-field">
                <div v-if="!onlyPassword" class="password-label">
                  <label :for="field.id">{{ field.label }}</label>
                  <label v-if="field.saved" class="check">
                    <input v-model="form.removed[field.name]" type="checkbox" />
                    {{ $t('agent.credentials.removePassword') }}
                  </label>
                </div>
                <input
                  :id="field.id"
                  :class="{ 'password-only': onlyPassword }"
                  :aria-label="field.label"
                  v-model="form.values[field.name]"
                  type="password"
                  autocomplete="new-password"
                  :disabled="form.removed[field.name]"
                  :placeholder="passwordPlaceholder(field)"
                />
              </div>
            </template>
          </div>
          <div v-if="files.length" class="credential-files">
            <div v-for="file in files" :key="file.name" class="credential-file">
              <label :for="file.id">{{ file.label }}</label>
              <div class="file-control">
                <button
                  :id="file.id"
                  type="button"
                  class="pick-file"
                  :title="file.base || undefined"
                  :aria-describedby="file.id + '-filename'"
                  @click="chooseFile(file)"
                >
                  <i class="el-icon-folder-opened" aria-hidden="true"></i>
                  <span :id="file.id + '-filename'" class="filename"> <span v-text="file.text" />{{ file.ext }} </span>
                </button>
                <button
                  v-if="form.values[file.name]"
                  type="button"
                  class="remove-file"
                  :aria-label="$t('agent.credentials.removeFile', { field: file.label })"
                  @click="setFile(file, '')"
                >
                  <i class="el-icon-close" aria-hidden="true"></i>
                </button>
              </div>
            </div>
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
import path from 'path'
import { Component, Prop, Vue, Watch } from 'vue-property-decorator'
import type { CredentialForm, CredentialPrompt } from '@/utils/ai/agent/credentialPrompt'
import { FORM_SECTIONS, FormSection, UserFieldName, USER_FIELDS } from '@/utils/ai/agent/connectionFields'
import { pickCertificateFile } from '@/utils/ai/agent/certificateFile'

/** Renders the fields that the prompt lists. What they mean, how they are checked and saved is not known here */
@Component
export default class AgentCredentialCard extends Vue {
  @Prop({ required: true }) readonly prompt!: CredentialPrompt

  private form: CredentialForm = { values: { ...this.prompt.initial }, removed: this.noneRemoved() }
  private section: FormSection = USER_FIELDS[this.prompt.fields[0] ?? 'username'].section
  private onlyPassword: UserFieldName | null = this.prompt.onlyPassword ?? null
  private error = ''
  private picking = false
  private saving = false
  private confirmedUnverified = false

  private noneRemoved(): CredentialForm['removed'] {
    return Object.fromEntries(this.prompt.savedPasswords.map((name) => [name, false]))
  }

  get title(): string {
    if (this.prompt.onlyPassword) return this.$tc('agent.credentials.passwordTitle')
    return this.$tc(FORM_SECTIONS[USER_FIELDS[this.prompt.fields[0] ?? 'username'].section].title)
  }

  get tabs() {
    return (Object.keys(this.prompt.sections) as FormSection[]).map((section) => ({
      section,
      label: FORM_SECTIONS[section].label,
    }))
  }

  get fields() {
    const names = this.onlyPassword ? [this.onlyPassword] : this.prompt.sections[this.section] ?? []
    return names.map((name) => {
      const { control, label, file } = USER_FIELDS[name]
      return {
        name,
        control,
        file,
        id: 'agent-' + name,
        label: label.includes('.') ? this.$tc(label) : label,
        saved: this.prompt.savedPasswords.includes(name),
      }
    })
  }

  get inputs() {
    return this.fields.filter((field) => field.control !== 'file')
  }

  get files() {
    return this.fields
      .filter((field) => field.control === 'file')
      .map((field) => {
        const { base, name, ext } = path.parse(this.form.values[field.name] || '')
        return { ...field, base, text: base ? name : this.$tc('agent.credentials.chooseFile'), ext }
      })
  }

  private passwordPlaceholder({ name, saved }: { name: UserFieldName; saved: boolean }): string {
    if (this.form.removed[name]) return ''
    if (this.onlyPassword) return this.$tc('agent.credentials.newPassword')
    return saved ? this.$tc('agent.credentials.keepPassword') : ''
  }

  get needsConsent(): boolean {
    const { hasSavedCredentials, initial } = this.prompt
    return hasSavedCredentials && initial.rejectUnauthorized && !this.form.values.rejectUnauthorized
  }

  get unchanged(): boolean {
    const { initial } = this.prompt
    const names = Object.keys(initial) as UserFieldName[]
    return names.every((name) => this.form.values[name] === initial[name] && !this.form.removed[name])
  }

  get saveDisabled(): boolean {
    if (this.saving || this.picking || (this.needsConsent && !this.confirmedUnverified)) return true
    const { editing, changedBroker, newProxy, previousName, changes } = this.prompt
    return editing && !changedBroker && !newProxy && !previousName && !changes && this.unchanged
  }

  mounted() {
    this.focusField(this.prompt.fields[0] ?? 'username')
  }

  beforeDestroy() {
    this.form.values = { ...this.prompt.initial }
  }

  private focusField(name: UserFieldName) {
    this.$el.querySelector<HTMLElement>('#agent-' + name)?.focus()
  }

  /** The consent belongs to one decision to turn the verification off */
  @Watch('form.values.rejectUnauthorized')
  private resetConsent() {
    this.confirmedUnverified = false
  }

  private selectSection(section: FormSection) {
    this.section = section
    this.onlyPassword = null
    this.error = ''
  }

  private setFile({ name }: { name: UserFieldName }, value: string) {
    this.form.values[name] = value
    this.error = ''
    if (!value) this.focusField(name)
  }

  private async chooseFile(field: { name: UserFieldName; file?: 'ca' | 'cert' | 'key' }) {
    if (this.picking || !field.file) return
    this.picking = true
    try {
      const file = await pickCertificateFile(field.file)
      if (file) this.setFile(field, file)
    } catch {
      this.error = this.$tc('agent.credentials.fileError')
    } finally {
      this.picking = false
    }
  }

  private async confirm() {
    if (this.saveDisabled) return
    this.saving = true
    const problem = await this.prompt.save(this.form)
    this.saving = false
    if (!problem) {
      this.$emit('decide', 'once')
      return
    }
    this.selectSection(problem.section)
    this.error = this.$tc(problem.message)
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
  .credential-section {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    align-content: center;
    gap: var(--agent-space-3);
  }
  // Keep the tabs in place when switching between login, files and TLS options.
  .credential-body:has(.credential-sections) .credential-section {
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
    > label:not(.check) {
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
