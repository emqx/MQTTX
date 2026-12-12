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
    @close="cancel"
    @keydown.esc.native.stop="cancel"
    @keydown.tab.native="keepFocus"
  >
    <div v-if="form">
      <code dir="ltr">{{ form.endpoint }}</code>
      <p v-if="form.changedBroker" role="alert">{{ $t('agent.credentials.changedBroker') }}</p>
      <p><i class="el-icon-lock"></i> {{ $t('agent.credentials.notice') }}</p>
      <p v-if="!form.tls" role="alert">{{ $t('agent.credentials.noTls') }}</p>
      <el-form size="small" label-position="top" autocomplete="off" @submit.native.prevent>
        <el-form-item :label="$t('connections.username')" for="agent-username">
          <el-input id="agent-username" ref="username" v-model="form.username" autocomplete="off" />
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
                @click="form[field] = ''"
              />
            </template>
          </div>
          <el-form-item label="ALPN" for="agent-alpn">
            <el-input id="agent-alpn" v-model.trim="form.ALPNProtocols" />
          </el-form-item>
        </template>
      </el-form>
      <p v-if="error" role="alert">{{ error }}</p>
    </div>
    <div slot="footer" class="dialog-footer">
      <el-button class="cancel" type="text" @click="cancel">{{ $t('common.cancel') }}</el-button>
      <el-button class="confirm-button" type="text" @click="confirm">{{ $t('common.save') }}</el-button>
    </div>
  </el-dialog>
</template>

<script lang="ts">
import crypto from 'crypto'
import path from 'path'
import { Component, Ref, Vue } from 'vue-property-decorator'
import type { Input } from 'element-ui'
import { getUrl } from '@/utils/mqttUtils'
import { pickCertificateFile, readCertificateFile, readCertificates } from '@/utils/ai/agent/certificateFile'

const fields = (record: ConnectionModel, changedBroker: boolean) => {
  const useFiles = !changedBroker && record.ssl && record.certType === 'self'
  return {
    endpoint: getUrl(record),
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
  @Ref('username') private username?: Input
  private readonly files = ['ca', 'cert', 'key'] as const
  private form: ReturnType<typeof fields> | null = null
  private error = ''
  private resolve: ((confirmed: boolean) => void) | null = null

  // Only the local draft receives the values. The caller gets a decision, never a form payload.
  public async open(record: ConnectionModel, changedBroker: boolean): Promise<boolean> {
    if (this.resolve) return false
    const form = fields(record, changedBroker)
    this.form = form
    const confirmed = await new Promise<boolean>((resolve) => {
      this.resolve = resolve
    })
    if (!confirmed) return false

    record.username = form.username
    if (form.removePassword) record.password = ''
    else if (!form.hasPassword || form.password) record.password = form.password
    if (form.tls) {
      const { ca, cert, key, rejectUnauthorized, ALPNProtocols } = form
      Object.assign(record, { ca, cert, key, rejectUnauthorized, ALPNProtocols })
      record.certType = ca || cert ? 'self' : 'server'
    }
    return true
  }

  private focusInput() {
    this.$nextTick(() => this.username?.focus())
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

  private async chooseFile(field: 'ca' | 'cert' | 'key') {
    const request = this.resolve
    try {
      const file = await pickCertificateFile(field)
      if (request === this.resolve && this.form && file) {
        this.form[field] = file
        this.error = ''
      }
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

  private finish(confirmed: boolean) {
    this.resolve?.(confirmed)
    this.resolve = null
    this.form = null
    this.error = ''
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
  code {
    display: block;
    padding: 10px 12px;
    overflow-wrap: anywhere;
    background: var(--color-bg-primary);
    color: var(--color-text-title);
    border-radius: 6px;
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
