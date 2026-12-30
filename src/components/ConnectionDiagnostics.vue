<template>
  <ToolkitInstall v-if="installing" @close="$emit('close')" @installed="run">
    {{ $t('connections.installAndRun') }}
  </ToolkitInstall>
  <el-dialog
    v-else
    :title="$t('connections.diagnosticTitle')"
    :visible="true"
    width="560px"
    top="9vh"
    custom-class="diagnostic-dialog"
    append-to-body
    :close-on-click-modal="false"
    @close="$emit('close')"
  >
    <div class="diagnostics">
      <template v-if="report">
        <h3>{{ headline }}</h3>
        <div class="meta">{{ report.target }}, MQTT {{ report.mqttVersion }}</div>
        <div class="steps">
          <details
            v-for="check in rows"
            :key="check.stage"
            :class="[check.status, { expandable: check.details.length }]"
          >
            <summary
              :aria-label="check.stage + ' ' + check.status"
              @click="!check.details.length && $event.preventDefault()"
            >
              <i :class="icons[check.status]"></i>
              <b>{{ check.stage }}</b>
              <span>{{ check.label }}</span>
              <small v-if="check.status !== 'skip'">{{ check.ms }} ms</small>
            </summary>
            <div class="evidence" v-if="check.details.length">
              <b>{{ $t('connections.diagnosticEvidence') }}</b>
              <div v-for="(line, index) in check.details" :key="index">{{ line }}</div>
            </div>
          </details>
        </div>
        <b>{{ $t('connections.nextSteps') }}</b>
        <div>{{ nextSteps }}</div>
        <div class="meta stamp">
          Client ID: {{ report.clientId }}<br />{{
            new Date(report.startedAt).toLocaleString(undefined, { timeZoneName: 'short' })
          }}
        </div>
        <details class="raw-output">
          <summary>{{ $t('connections.toolkitOutput') }}</summary>
          <el-button type="text" icon="el-icon-document-copy" @click="copyRaw">{{ $t('common.copy') }}</el-button>
          <pre>{{ raw }}</pre>
        </details>
      </template>
      <template v-else>
        <div>{{ endpoint }}</div>
        <p v-if="loading"><i class="el-icon-loading"></i> EMQX Toolkit</p>
        <p v-else class="error">{{ error }}</p>
        <div class="meta">{{ $t('connections.diagnosticScope') }}</div>
      </template>
    </div>
    <div slot="footer" class="diagnostic-actions">
      <el-button v-if="report && enableAgent" type="text" @click="askAgent">{{ $t('connections.askAgent') }}</el-button>
      <el-button type="text" class="dismiss" @click="$emit('close')">{{ $t('agent.close') }}</el-button>
      <el-button type="text" class="rerun" :loading="loading" @click="run">{{ $t('connections.runAgain') }}</el-button>
    </div>
  </el-dialog>
</template>

<script lang="ts">
import { Component, Vue, Prop } from 'vue-property-decorator'
import { Getter } from 'vuex-class'
import { clipboard, ipcRenderer } from 'electron'
import { getMQTTProtocol } from '@/utils/mqttUtils'
import { openAgentPanel } from '@/utils/ai/agent/openAgentPanel'
import ToolkitInstall from '@/components/ToolkitInstall.vue'
import type { DoctorOptions, diagnose } from '../../cli/src/lib/toolkit'

const diagnosticErrorKeys: Record<string, string> = {
  UNSUPPORTED_ENHANCED_AUTH: 'connections.diagnosticErrUnsupportedEnhancedAuth',
  PASSWORD_REQUIRES_USERNAME: 'connections.diagnosticErrPasswordRequiresUsername',
  UNSUPPORTED_TARGET: 'connections.diagnosticErrUnsupportedTarget',
  INVALID_ENDPOINT: 'connections.diagnosticErrInvalidEndpoint',
  INVALID_REPORT: 'connections.diagnosticErrInvalidReport',
  TOOLKIT_TIMEOUT: 'connections.diagnosticErrTimeout',
  TOOLKIT_EXEC_FAILED: 'connections.diagnosticErrExecFailed',
}

@Component({ components: { ToolkitInstall } })
export default class ConnectionDiagnostics extends Vue {
  @Prop({ required: true }) private record!: ConnectionModel
  @Prop({ default: false }) private unsaved!: boolean
  @Getter('enableAgent') private enableAgent!: boolean

  private installing = false
  private loading = false
  private error = ''
  private endpoint = ''
  private report: Awaited<ReturnType<typeof diagnose>>['report'] | null = null
  private raw = ''
  private icons = {
    pass: 'el-icon-success',
    fail: 'el-icon-error',
    warning: 'el-icon-warning',
    skip: 'el-icon-remove-outline',
  }

  private mounted() {
    this.run()
  }

  private get rows() {
    return this.report?.checks.map((check) => {
      const { stage, status, summary, code, evidence = [] } = check
      let label = summary || status
      if (status === 'skip') label = this.$tc('connections.skipped')
      else if (status === 'pass') {
        if (stage === 'DNS' && summary?.includes('IP literal')) label = this.$tc('connections.ipLiteral')
        if (stage === 'TCP' && evidence[0]) label = evidence[0]
        if (stage === 'CONNECT') label = code ? 'CONNACK ' + code : 'CONNACK'
        if (stage === 'PING') label = 'PINGRESP'
      } else if (code) {
        label = code + ' · ' + (code === '0x87' ? this.$tc('connections.notAuthorized') : label)
      }
      const details = evidence.filter((line) => line !== label)
      if (summary && summary !== label) details.unshift(summary)
      return { ...check, label, details }
    })
  }

  private get issue() {
    const checks = this.report?.checks
    return checks?.find((c) => c.status === 'fail') || checks?.find((c) => c.status === 'warning')
  }

  private get headline() {
    if (!this.issue) return this.$tc('connections.diagnosticSuccess')
    if (this.issue.code === '0x87') return this.$tc('connections.diagnosticRejected')
    return this.issue.summary || this.issue.stage + ' · ' + this.issue.status
  }

  private get nextSteps() {
    if (this.issue?.code === '0x87') return this.$tc('connections.diagnosticAuth')
    if (!this.issue) return this.$tc('connections.diagnosticDelivery')
    return this.$tc(`connections.diagnosticAdvice${this.issue.stage}`)
  }

  private copyRaw() {
    clipboard.writeText(this.raw)
    this.$message.success(this.$tc('common.copied'))
  }

  private askAgent() {
    if (!this.report) return
    const panel = openAgentPanel(this)
    if (!panel) return
    // Keep raw endpoint, certificate details and free-form broker text out of the prompt.
    // Only attach the saved connection ID when diagnosing outside the edit form.
    const checks = this.report.checks.map(({ stage, status, code, ms }) => ({ stage, status, code, ms }))
    panel.sendMessage({
      content:
        this.$tc(this.unsaved ? 'connections.explainUnsavedReport' : 'connections.explainReport') +
        '\n' +
        JSON.stringify({ mqttVersion: this.report.mqttVersion, checks }),
      attachments: [],
      connections: !this.unsaved && this.record.id ? [{ id: this.record.id, name: this.record.name }] : [],
    })
    this.$emit('close')
  }

  private formatError(code: string, message?: string, exitCode?: string | number | null) {
    const key = diagnosticErrorKeys[code]
    if (!key) return message || code
    return code === 'TOOLKIT_EXEC_FAILED' ? (this.$t(key, { code: exitCode ?? '' }) as string) : this.$tc(key)
  }

  private async run() {
    const record = this.record
    const protocol = getMQTTProtocol(record)
    const custom = record.ssl && record.certType === 'self'
    this.endpoint = protocol + '://' + record.host + ':' + record.port
    this.installing = false
    this.report = null
    this.loading = true
    this.error = ''
    try {
      if (record.mqttVersion === '5.0' && record.properties?.authenticationMethod) {
        this.error = this.formatError('UNSUPPORTED_ENHANCED_AUTH')
        return
      }
      const options: DoctorOptions = {
        hostname: record.host,
        port: Number(record.port),
        protocol,
        mqttVersion: record.mqttVersion,
        username: record.username,
        password: record.password,
        ca: custom ? record.ca : undefined,
        cert: custom ? record.cert : undefined,
        key: custom ? record.key : undefined,
        alpn: record.ssl && record.ALPNProtocols ? record.ALPNProtocols.replace(/[\[\] ]/g, '').split(',') : undefined,
      }
      const result = await ipcRenderer.invoke('diagnose-connection', options)
      if (result?.error === 'TOOLKIT_NOT_FOUND') this.installing = true
      else if (result?.error) this.error = this.formatError(result.error, result.message, result.exitCode)
      else if (result) {
        this.report = result.report
        this.raw = result.raw
      } else this.$emit('close')
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error)
    } finally {
      this.loading = false
    }
  }
}
</script>

<style lang="scss">
.diagnostic-dialog {
  max-width: calc(100vw - 32px);
  .el-dialog__body {
    padding: 20px 24px 0;
  }
  .el-dialog__footer {
    padding: 12px 24px 8px;
  }
  .diagnostic-actions {
    display: flex;
    align-items: center;
    gap: 20px;
    .el-button {
      margin: 0;
      color: var(--color-text-default);
      font-size: 14px;
    }
    .dismiss {
      margin-left: auto;
    }
    .rerun,
    .el-button:hover {
      color: var(--color-main-green);
    }
  }
  .diagnostics {
    max-height: calc(82vh - 144px);
    overflow-y: auto;
    color: var(--color-text-default);
    word-break: normal;
    overflow-wrap: anywhere;
    line-height: 1.5;
    h3 {
      font-weight: 600;
      font-size: 16px;
      margin: 0;
      color: var(--color-text-title);
    }
    b {
      font-weight: 500;
      color: var(--color-text-title);
    }
    .meta,
    small,
    .skip span,
    .skip i {
      color: var(--color-text-light);
      font-size: 13px;
    }
    .stamp {
      margin-top: 12px;
    }
    .steps {
      margin: 14px 0;
      border: 1px solid var(--color-border-default);
      border-radius: 8px;
      overflow: hidden;
    }
    details + details {
      border-top: 1px solid var(--color-border-default);
    }
    .steps summary {
      display: grid;
      grid-template-columns: 16px 76px 1fr auto;
      align-items: center;
      gap: 10px;
      min-height: 38px;
      padding: 7px 14px;
      list-style: none;
    }
    .steps summary::-webkit-details-marker {
      display: none;
    }
    .expandable summary {
      cursor: pointer;
    }
    .expandable summary:hover,
    .steps details[open] {
      background: var(--color-bg-primary);
    }
    .raw-output {
      position: relative;
      margin-top: 12px;
      summary {
        cursor: pointer;
        color: var(--color-main-green);
        line-height: 28px;
      }
      .el-button {
        position: absolute;
        top: 0;
        right: 0;
        padding: 0;
        line-height: 28px;
      }
      pre {
        margin: 6px 0 0;
        padding: 12px;
        border-radius: 6px;
        background: var(--color-bg-primary);
        white-space: pre-wrap;
        user-select: text;
        font-size: 12px;
      }
    }
    .evidence {
      padding: 0 14px 12px 40px;
      font-size: 13px;
    }
    i {
      font-size: 16px;
    }
    .pass i {
      color: var(--color-main-green);
    }
    .fail i,
    .error {
      color: var(--color-minor-red);
    }
    .warning i {
      color: var(--color-main-yellow);
    }
  }
}
</style>
