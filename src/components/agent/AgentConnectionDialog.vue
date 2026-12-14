<template>
  <el-dialog
    class="my-dialog agent-connection-dialog"
    :title="$t('agent.credentials.title')"
    :visible="!!form"
    :close-on-click-modal="false"
    append-to-body
    width="min(500px, 94vw)"
    top="8vh"
    @open="focusInput"
    @update:visible="dismiss"
    @keydown.esc.native.stop="dismiss"
    @keydown.tab.native="keepFocus"
  >
    <div v-if="form">
      <div class="target">
        <strong v-if="form.name">{{ form.name }}</strong>
        <code dir="ltr">{{ form.endpoint }}</code>
      </div>
      <p v-if="form.changes" class="changes">{{ form.changes }}</p>
      <p v-if="form.changedBroker" role="alert">{{ $t('agent.credentials.changedBroker') }}</p>
      <p><i class="el-icon-lock"></i> {{ $t('agent.credentials.notice') }}</p>
      <p v-if="!form.tls" role="alert">{{ $t('agent.credentials.noTls') }}</p>
      <el-form size="small" label-position="top" autocomplete="off" @submit.native.prevent>
        <el-form-item :label="$t('connections.username')" for="agent-username">
          <el-input id="agent-username" v-model="form.username" autocomplete="off" />
        </el-form-item>
        <el-form-item :label="$t('connections.password')" for="agent-password">
          <el-input
            id="agent-password"
            v-model="form.password"
            type="password"
            autocomplete="new-password"
            :disabled="form.removePassword"
            :placeholder="form.hasPassword && !form.removePassword ? $t('agent.credentials.keepPassword') : ''"
          />
          <el-checkbox v-if="form.hasPassword" v-model="form.removePassword">
            {{ $t('agent.credentials.removePassword') }}
          </el-checkbox>
        </el-form-item>
        <template v-if="form.tls">
          <el-checkbox v-model="form.rejectUnauthorized">{{ $t('agent.credentials.verifyServer') }}</el-checkbox>
          <p v-if="!form.rejectUnauthorized" role="alert">{{ $t('agent.credentials.unverified') }}</p>
          <details :open="form.focus !== 'password'">
            <summary><i class="el-icon-arrow-right"></i>{{ $t('connections.certificates') }}</summary>
            <div v-for="field in files" :key="field" class="certificate">
              <el-button :id="'agent-' + field" type="text" icon="el-icon-folder-opened" @click="chooseFile(field)">
                {{ $t('connections.' + field) }}
              </el-button>
              <template v-if="form[field]">
                <span>{{ fileName(form[field]) }}</span>
                <el-button
                  type="text"
                  icon="el-icon-circle-close"
                  :aria-label="$t('agent.attachments.remove')"
                  @click="setFile(field, '')"
                />
              </template>
            </div>
          </details>
          <details>
            <summary><i class="el-icon-arrow-right"></i>{{ $t('settings.advanced') }}</summary>
            <el-form-item label="ALPN" for="agent-alpn">
              <el-input id="agent-alpn" v-model.trim="form.ALPNProtocols" />
            </el-form-item>
          </details>
        </template>
      </el-form>
      <p v-if="error" role="alert">{{ error }}</p>
    </div>
    <div slot="footer" class="dialog-footer">
      <el-button class="cancel" type="text" @click="cancel">{{ $t('common.cancel') }}</el-button>
      <el-button class="confirm-button" type="text" @click="confirm">{{
        $t(form && !form.editing ? 'connections.newConnections' : 'common.save')
      }}</el-button>
    </div>
  </el-dialog>
</template>

<script lang="ts">
import crypto from 'crypto'
import path from 'path'
import { Component, Vue } from 'vue-property-decorator'
import { credentialEndpoint } from '@/utils/ai/agent/tools/helpers'
import type { CredentialRequest } from '@/utils/ai/agent/tools/types'
import { pickCertificateFile, readCertificateFile, readCertificates } from '@/utils/ai/agent/certificateFile'

type Decision = boolean | 'dismissed'
type FileField = 'ca' | 'cert' | 'key'
type DialogOptions = Omit<CredentialRequest, 'toolCallId'>

const fields = (record: ConnectionModel, changedBroker: boolean, options: DialogOptions) => {
  const useFiles = !changedBroker && record.ssl && record.certType === 'self'
  return {
    editing: !!record.id,
    name: options.previousName ? `${options.previousName} → ${record.name}` : record.name,
    endpoint: credentialEndpoint(record),
    focus: options.focus,
    changes: options.changes,
    reviewFiles: changedBroker || options.focus !== 'password',
    changedBroker,
    username: changedBroker ? '' : record.username,
    hasPassword: !changedBroker && !!record.password,
    removePassword: false,
    mqttVersion: record.mqttVersion,
    password: '',
    tls: record.ssl,
    rejectUnauthorized: changedBroker || record.rejectUnauthorized !== false,
    ca: useFiles ? record.ca : '',
    cert: useFiles ? record.cert : '',
    key: useFiles ? record.key : '',
    ALPNProtocols: changedBroker ? '' : record.ALPNProtocols ?? '',
  }
}

@Component
export default class AgentConnectionDialog extends Vue {
  private readonly files: FileField[] = ['ca', 'cert', 'key']
  private form: ReturnType<typeof fields> | null = null
  private error = ''
  private resolve: ((decision: Decision) => void) | null = null

  get isOpen(): boolean {
    return !!this.form
  }

  // Only the local draft receives the values. The caller gets a decision, never a form payload.
  public async open(
    record: ConnectionModel,
    changedBroker: boolean,
    options: DialogOptions = { focus: 'default' },
  ): Promise<Decision> {
    if (this.resolve) return false
    const form = fields(record, changedBroker, options)
    this.form = form
    const decision = await new Promise<Decision>((resolve) => {
      this.resolve = resolve
    })
    if (decision !== true) return decision

    record.username = form.username
    if (form.removePassword) record.password = ''
    else if (!form.hasPassword || form.password) record.password = form.password
    if (form.tls) {
      record.rejectUnauthorized = form.rejectUnauthorized
      record.ALPNProtocols = form.ALPNProtocols
      if (form.reviewFiles) {
        const { ca, cert, key } = form
        Object.assign(record, { ca, cert, key, certType: ca || cert ? 'self' : 'server' })
      }
    }
    return true
  }

  private focusInput() {
    this.$nextTick(() => {
      const focus = this.form?.focus
      const target = focus === 'password' ? 'password' : focus === 'tls' && this.form?.tls ? 'ca' : 'username'
      this.$el.querySelector<HTMLElement>('#agent-' + target)?.focus()
    })
  }

  private keepFocus(event: KeyboardEvent) {
    const controls = this.$el.querySelectorAll<HTMLElement>('button:enabled, input:enabled')
    const first = controls[0]
    const last = controls[controls.length - 1]
    if (event.target === (event.shiftKey ? first : last)) {
      event.preventDefault()
      const target = event.shiftKey ? last : first
      target.focus()
    }
  }

  private fileName(file: string) {
    return path.basename(file)
  }

  private setFile(field: FileField, value: string) {
    if (!this.form) return
    this.form[field] = value
    this.form.reviewFiles = true
    this.error = ''
  }

  private async chooseFile(field: FileField) {
    const request = this.resolve
    try {
      const file = await pickCertificateFile(field)
      if (request === this.resolve && file) this.setFile(field, file)
    } catch {
      if (request === this.resolve) this.error = this.$tc('agent.credentials.fileError')
    }
  }

  private confirm() {
    const form = this.form
    if (!form) return
    const usesPassword = !form.removePassword && (form.hasPassword || form.password)
    if (form.mqttVersion !== '5.0' && usesPassword && !form.username) {
      this.error = this.$tc('agent.credentials.usernameRequired')
      return
    }
    // A password change shouldn't require access to unchanged certificate files.
    if (!form.reviewFiles) return this.finish(true)
    if (Boolean(form.cert) !== Boolean(form.key)) {
      this.error = this.$tc('agent.credentials.pairRequired')
      return
    }
    try {
      if (form.ca) readCertificates(readCertificateFile(form.ca))
      if (form.cert) {
        const [leaf] = readCertificates(readCertificateFile(form.cert))
        const key = crypto.createPrivateKey(readCertificateFile(form.key))
        if (!leaf.checkPrivateKey(key)) {
          this.error = this.$tc('agent.credentials.pairRequired')
          return
        }
      }
    } catch {
      this.error = this.$tc('agent.credentials.fileError')
      return
    }
    this.finish(true)
  }

  private finish(decision: Decision) {
    this.resolve?.(decision)
    this.resolve = null
    this.form = null
    this.error = ''
  }

  // The close button returns to the waiting card. Only an explicit cancellation ends the request.
  public dismiss(): void {
    this.finish('dismissed')
  }

  public cancel(): void {
    this.finish(false)
  }

  beforeDestroy() {
    this.cancel()
  }
}
</script>

<style lang="scss">
.agent-connection-dialog {
  .el-dialog__body {
    max-height: calc(84vh - 128px);
    overflow-y: auto;
    padding: 16px 20px 0;
    color: var(--color-text-default);
  }
  .target {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 10px 12px;
    overflow-wrap: anywhere;
    background: var(--color-bg-primary);
    color: var(--color-text-title);
    border-radius: 6px;
  }
  .changes {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  summary {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 8px 0;
    font-size: 13px;
    cursor: pointer;
    &:hover {
      color: var(--color-main-green);
    }
    &::-webkit-details-marker {
      display: none;
    }
  }
  details[open] > summary i {
    transform: rotate(90deg);
  }
  p {
    margin: 10px 0;
    font-size: 13px;
    line-height: 1.5;
  }
  [role='alert'] {
    color: var(--color-minor-red);
  }
  .el-form-item,
  .el-checkbox {
    margin-bottom: 10px;
    color: var(--color-text-default);
  }
  .el-form-item .el-checkbox {
    margin: 0;
  }
  .certificate {
    display: flex;
    align-items: center;
    gap: 12px;
    > span {
      margin-left: auto;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
  }
  .el-form-item__label {
    padding: 0 0 4px;
    line-height: 20px;
    color: var(--color-text-default);
  }
}
</style>
