<template>
  <div class="settings-mcp">
    <div class="settings-title">{{ $t('agent.mcpTitle') }}</div>

    <el-divider></el-divider>

    <el-row class="settings-item" type="flex" justify="space-between">
      <el-col :span="20">
        <label>{{ $t('agent.mcpEnableLabel') }}</label>
        <el-tooltip
          placement="top"
          :effect="currentTheme !== 'light' ? 'light' : 'dark'"
          :open-delay="500"
          :content="$t('agent.mcpEnableTooltip')"
        >
          <a href="javascript:;" class="icon-oper">
            <i class="el-icon-warning-outline"></i>
          </a>
        </el-tooltip>
      </el-col>
      <el-col :span="4">
        <el-switch
          v-model="mcpEnabled"
          active-color="var(--color-action-green)"
          inactive-color="#A2A9B0"
          @change="handleMCPEnabledChange"
        >
        </el-switch>
      </el-col>
    </el-row>

    <el-divider></el-divider>

    <div v-if="mcpEnabled">
      <el-row class="settings-item" type="flex" justify="space-between" align="middle">
        <el-col :span="24">
          <div class="section-header">
            <label>{{ $t('agent.mcpServerConfigLabel') }}</label>
            <el-tooltip
              placement="top"
              :effect="currentTheme !== 'light' ? 'light' : 'dark'"
              :open-delay="500"
              :content="$t('agent.mcpServerConfigTooltip')"
            >
              <a href="javascript:;" class="icon-oper">
                <i class="el-icon-warning-outline"></i>
              </a>
            </el-tooltip>
          </div>
        </el-col>
      </el-row>

      <el-row class="settings-item mcp-server-config" type="flex" justify="space-between" align="middle">
        <el-col :span="24">
          <div class="editor-container" :class="{ 'is-error': mcpConfigError }">
            <Editor
              id="mcp-config-editor"
              lang="json"
              :fontSize="12"
              lineNumbers="off"
              :wordWrap="'on'"
              :disabled="false"
              :renderHighlight="'line'"
              v-model="mcpConfigStr"
              @change="handleMCPConfigChange"
              @focus="handleEditorFocus"
            />
          </div>
          <div v-if="mcpConfigError" class="mcp-config-error">{{ mcpConfigError }}</div>
        </el-col>
      </el-row>

      <el-divider></el-divider>

      <el-row class="settings-item" type="flex" justify="space-between" align="middle">
        <el-col :span="24">
          <div class="section-header">
            <label>{{ $t('agent.mcpConfiguredServersLabel') }}</label>
            <el-tooltip
              placement="top"
              :effect="currentTheme !== 'light' ? 'light' : 'dark'"
              :open-delay="500"
              :content="$t('agent.mcpConfiguredServersTooltip')"
            >
              <a href="javascript:;" class="icon-oper">
                <i class="el-icon-warning-outline"></i>
              </a>
            </el-tooltip>
          </div>
        </el-col>
      </el-row>

      <el-row class="settings-item" v-if="!mcpConfig.mcpServers || Object.keys(mcpConfig.mcpServers).length === 0">
        <el-col :span="24">
          <div class="no-servers">{{ $t('agent.mcpNoServersConfigured') }}</div>
        </el-col>
      </el-row>

      <div v-else class="server-list">
        <div v-for="(server, name) in mcpConfig.mcpServers" :key="name" class="server-item">
          <div class="server-row">
            <button
              type="button"
              class="server-toggle"
              :aria-expanded="String(openServer === name)"
              @click="openServer = openServer === name ? '' : name"
            >
              <i class="el-icon-arrow-right" :class="{ 'is-open': openServer === name }"></i>
              <span class="server-name" :title="name">{{ name }}</span>
              <span class="server-state" :class="{ 'is-failed': isFailed(name) }">{{ serverState(name) }}</span>
            </button>
            <el-switch
              v-if="isConnected(name)"
              v-model="serverEnabledStatus[name]"
              active-color="var(--color-action-green)"
              inactive-color="#A2A9B0"
              :aria-label="$t('common.enable')"
              @change="(val) => handleServerEnabledChange(name, val)"
            >
            </el-switch>
            <el-button
              v-else
              type="primary"
              size="mini"
              :loading="testingServer === name"
              @click="testServerConnection(name, server)"
              >{{ $t('connections.connectBtn') }}</el-button
            >
            <button
              type="button"
              class="row-action-trigger"
              :class="{ 'menu-open': menuVisible && menuServer === name }"
              :disabled="isRefreshing(name)"
              :aria-label="$t('viewer.options')"
              :title="$t('viewer.options')"
              @click.stop="openServerMenu(name, $event)"
            >
              <i :class="isRefreshing(name) ? 'el-icon-loading' : 'iconfont icon-more'"></i>
            </button>
          </div>
          <el-collapse-transition>
            <div v-if="openServer === name">
              <div class="server-detail">
                <div v-if="isFailed(name)" class="server-error">{{ serverResults[name].message }}</div>
                <code>{{ serverAddress(server) }}</code>
                <div v-if="serverTools(name).length" class="server-tools">
                  <el-tag
                    v-for="tool in serverTools(name)"
                    :key="tool.name"
                    size="mini"
                    class="tool-tag"
                    :title="tool.description"
                    >{{ tool.name }}</el-tag
                  >
                </div>
              </div>
            </div>
          </el-collapse-transition>
        </div>
      </div>
      <contextmenu :visible.sync="menuVisible" :anchor="menuAnchor">
        <a href="javascript:;" class="context-menu__item" @click="runServerAction('copy')">
          <i class="iconfont icon-copy"></i>{{ $t('common.copy') }}
        </a>
        <a
          v-if="isConnected(menuServer)"
          href="javascript:;"
          class="context-menu__item"
          @click="runServerAction('refresh')"
        >
          <i class="iconfont icon-refresh"></i>{{ $t('common.refresh') }}
        </a>
        <a href="javascript:;" class="context-menu__item danger" @click="runServerAction('delete')">
          <i class="iconfont icon-delete"></i>{{ $t('common.delete') }}
        </a>
      </contextmenu>
    </div>
  </div>
</template>

<script lang="ts">
import { Component, Vue } from 'vue-property-decorator'
import { Getter } from 'vuex-class'
import Contextmenu from '@/components/Contextmenu.vue'
import Editor from '@/components/Editor.vue'
import { MCPConfig, MCPServer } from '@/types/mcp'
import { ipcRenderer } from 'electron'

/**
 * MCP Settings Component - Provides interface for users to configure Model Context Protocol servers
 * Completely independent component, doesn't rely on parent component for configuration
 */
@Component({
  components: {
    Contextmenu,
    Editor,
  },
})
export default class MCPSettings extends Vue {
  @Getter('currentTheme') private currentTheme!: string

  private mcpEnabled = false
  private mcpConfigStr = ''
  private mcpConfigError = ''
  private mcpConfig: MCPConfig = { mcpServers: {} }
  private testingServer: string | null = null
  /** The server whose details are shown */
  private openServer = ''
  private menuVisible = false
  /** The server whose menu was opened last */
  private menuServer = ''
  private menuAnchor: DOMRect | null = null
  private serverResults: Record<string, any> = {}
  private serverEnabledStatus: Record<string, boolean> = {}

  /**
   * Lifecycle hook when component is created
   */
  created() {
    this.loadMCPConfig()
  }

  /**
   * Load MCP configuration from main process
   */
  private async loadMCPConfig() {
    try {
      // Get MCP enabled status
      this.mcpEnabled = await ipcRenderer.invoke('mcp:get-enabled')

      // Get MCP configuration
      this.mcpConfig = await ipcRenderer.invoke('mcp:get-config')
      this.mcpConfigStr = JSON.stringify(this.mcpConfig, null, 2)

      // After loading config, immediately load results and status
      await this.loadServerResults()
      await this.loadServerEnabledStatus()
    } catch (error) {
      this.$log.error(`[MCP] Failed to load MCP configuration: ${error}`)
      this.mcpConfigError = this.$t('agent.mcpFailedParseConfig').toString()
      this.mcpConfig = { mcpServers: {} }
      this.mcpConfigStr = JSON.stringify(this.mcpConfig, null, 2)
    }
  }

  /**
   * Load server test results from main process
   */
  private async loadServerResults() {
    // Iterate through all configured servers and load their test results
    if (this.mcpConfig && this.mcpConfig.mcpServers) {
      for (const serverName of Object.keys(this.mcpConfig.mcpServers)) {
        try {
          const results = await ipcRenderer.invoke('mcp:get-server-results', serverName)
          if (results) {
            this.$set(this.serverResults, serverName, results)
          }
        } catch (err) {
          this.$log.error(`[MCP] Failed to load test results for server ${serverName}: ${err}`)
        }
      }
    }
  }

  /**
   * Load server enabled status from main process
   */
  private async loadServerEnabledStatus() {
    // Iterate through all configured servers and load their enabled status
    if (this.mcpConfig && this.mcpConfig.mcpServers) {
      for (const serverName of Object.keys(this.mcpConfig.mcpServers)) {
        try {
          const enabled = await ipcRenderer.invoke('mcp:get-server-enabled', serverName)
          this.$set(this.serverEnabledStatus, serverName, enabled)
        } catch (err) {
          this.$log.error(`[MCP] Failed to load enabled status for server ${serverName}: ${err}`)
          // Default value is false, ensure each server has an enabled status
          this.$set(this.serverEnabledStatus, serverName, false)
        }
      }
    }
  }

  private isConnected(name: string): boolean {
    return Boolean(this.serverResults[name]?.success)
  }

  private isFailed(name: string): boolean {
    return this.serverResults[name]?.success === false
  }

  private serverTools(name: string) {
    return (this.isConnected(name) && this.serverResults[name].tools) || []
  }

  /** Empty before the first connection, when the row offers Connect */
  private serverState(name: string): string {
    if (this.isFailed(name)) return this.$t('connections.connectFailed') as string
    if (!this.isConnected(name)) return ''
    const count = this.serverTools(name).length
    return (count ? this.$tc('agent.mcpToolCount', count) : this.$t('connections.connected')) as string
  }

  /** The URL of a remote server, or the command line of a local one */
  private serverAddress(server: MCPServer): string {
    return server.url || [server.command, ...(server.args ?? [])].join(' ')
  }

  /** A server that is not connected shows its progress on the Connect button */
  private isRefreshing(name: string): boolean {
    return this.isConnected(name) && this.testingServer === name
  }

  private openServerMenu(name: string, event: MouseEvent) {
    if (this.menuVisible) {
      this.menuVisible = false
      return
    }
    this.menuAnchor = (event.currentTarget as HTMLElement).getBoundingClientRect()
    this.menuServer = name
    this.menuVisible = true
  }

  private runServerAction(action: 'copy' | 'refresh' | 'delete') {
    const name = this.menuServer
    const server = this.mcpConfig.mcpServers[name]
    this.menuVisible = false
    if (!server) return
    if (action === 'copy') this.copyText(this.serverAddress(server))
    if (action === 'refresh') this.testServerConnection(name, server)
    if (action === 'delete') this.removeMCPServer(name)
  }

  /**
   * Handle enable/disable MCP switch state change
   */
  private async handleMCPEnabledChange(value: boolean) {
    try {
      this.mcpEnabled = value
      await ipcRenderer.invoke('mcp:set-enabled', value)
    } catch (error) {
      this.$log.error(`[MCP] Failed to set MCP enabled status: ${error}`)
      this.$message({
        type: 'error',
        message: this.$t('common.failed').toString(),
      })
    }
  }

  /**
   * Handle server enabled status change
   */
  private async handleServerEnabledChange(serverName: string, enabled: boolean) {
    try {
      this.$set(this.serverEnabledStatus, serverName, enabled)
      await ipcRenderer.invoke('mcp:set-server-enabled', serverName, enabled)

      if (enabled) {
        this.$log.info(`[MCP] Server ${serverName} enabled`)
        this.$message({
          message: `${serverName} ${this.$t('agent.mcpServerTestSuccess').toString()}`,
          type: 'success',
        })
      } else {
        this.$log.info(`[MCP] Server ${serverName} disabled`)
        this.$message({
          message: `${serverName} ${this.$t('common.disable').toString()}`,
          type: 'info',
        })
      }
    } catch (error) {
      this.$log.error(`[MCP] Failed to set server enabled status: ${error}`)
      this.$message({
        type: 'error',
        message: this.$t('common.failed').toString(),
      })
    }
  }

  /**
   * Handle MCP configuration text change
   */
  private async handleMCPConfigChange(value: string) {
    this.mcpConfigStr = value
    this.mcpConfigError = ''

    try {
      const config = JSON.parse(value) as MCPConfig

      // Validate configuration format
      if (!config.mcpServers || typeof config.mcpServers !== 'object') {
        this.mcpConfigError = this.$t('agent.mcpConfigError').toString()
        return
      }

      // Validate each server configuration
      for (const [name, server] of Object.entries(config.mcpServers)) {
        if (!server.url && (!server.command || !Array.isArray(server.args))) {
          this.mcpConfigError = this.$t('agent.mcpServerConfigInvalid', [name]).toString()
          return
        }
      }

      // Find deleted servers
      const oldServerNames = Object.keys(this.mcpConfig.mcpServers || {})
      const newServerNames = Object.keys(config.mcpServers || {})
      const removedServers = oldServerNames.filter((name) => !newServerNames.includes(name))

      // Delete corresponding test results and enabled status
      for (const name of removedServers) {
        this.$delete(this.serverResults, name)
        this.$delete(this.serverEnabledStatus, name)
        await ipcRenderer.invoke('mcp:delete-server', name)
      }

      // Handle newly added servers
      for (const name of newServerNames) {
        if (!oldServerNames.includes(name)) {
          // Set default enabled status for new servers
          this.$set(this.serverEnabledStatus, name, false)
        }
      }

      // Configuration is valid, update state
      this.mcpConfig = config
      await ipcRenderer.invoke('mcp:set-config', value)
    } catch (error) {
      this.mcpConfigError = this.$t('agent.mcpInvalidJsonFormat').toString()
    }
  }

  /**
   * Handle editor focus
   */
  private handleEditorFocus() {
    // Clear error message
    this.mcpConfigError = ''
  }

  /**
   * Test connection to specified MCP server
   */
  private async testServerConnection(serverName: string, serverConfig: MCPServer) {
    try {
      this.testingServer = serverName
      this.$log.info(`[MCP] Testing connection to server: ${serverName}`)

      // Call main process via IPC to test connection
      const result = await ipcRenderer.invoke('mcp:test-connection', serverConfig, serverName)

      // Save test results in component state
      this.$set(this.serverResults, serverName, result)

      // A successful test enables the server; a failed test disables it
      const enabled = Boolean(result.success)
      this.$set(this.serverEnabledStatus, serverName, enabled)
      await ipcRenderer.invoke('mcp:set-server-enabled', serverName, enabled)

      if (enabled) {
        this.$log.info(`[MCP] Successfully connected to server ${serverName}`)
        this.$message({
          message: `${this.$t('agent.mcpServerTestSuccess').toString()}: ${serverName}`,
          type: 'success',
        })
      } else {
        this.openServer = serverName
        this.$log.error(`[MCP] Failed to connect to server ${serverName}: ${result.message}`)
        this.$message({
          message: `${this.$t('agent.mcpServerTestFailed').toString()}: ${serverName}: ${result.message}`,
          type: 'error',
        })
      }
    } catch (error) {
      this.$log.error(`[MCP] Error during connection test: ${error instanceof Error ? error.message : String(error)}`)
      this.$message({
        message: `${this.$t('agent.mcpConnectionFailed', [serverName]).toString()}: ${
          error instanceof Error ? error.message : String(error)
        }`,
        type: 'error',
      })
    } finally {
      this.testingServer = null
    }
  }

  /**
   * Copy text to clipboard
   */
  private copyText(text: string) {
    const textArea = document.createElement('textarea')
    textArea.value = text
    document.body.appendChild(textArea)
    textArea.select()

    try {
      const successful = document.execCommand('copy')
      if (successful) {
        this.$log.info('[MCP] Text copied to clipboard')
        this.$message({
          message: this.$t('agent.mcpCopySuccess').toString(),
          type: 'success',
          duration: 2000,
        })
      } else {
        this.$log.warn('[MCP] Copy failed, please select and copy manually')
        this.$message({
          message: this.$t('agent.mcpCopyFailed').toString(),
          type: 'warning',
        })
      }
    } catch (err) {
      this.$log.warn(`[MCP] Copy failed: ${err}`)
      this.$message({
        message: this.$t('agent.mcpCopyFailed').toString(),
        type: 'warning',
      })
    }

    document.body.removeChild(textArea)
  }

  /**
   * Remove specified MCP server
   */
  private async removeMCPServer(name: string) {
    if (this.mcpConfig.mcpServers && this.mcpConfig.mcpServers[name]) {
      this.$confirm(this.$t('agent.mcpDeleteConfirm', [name]).toString(), {
        type: 'warning',
      })
        .then(async () => {
          try {
            // Delete server via main process
            await ipcRenderer.invoke('mcp:delete-server', name)

            // Update local config
            delete this.mcpConfig.mcpServers[name]
            this.mcpConfigStr = JSON.stringify(this.mcpConfig, null, 2)
            await ipcRenderer.invoke('mcp:set-config', this.mcpConfigStr)

            // Clean up UI state
            this.$delete(this.serverResults, name)
            this.$delete(this.serverEnabledStatus, name)

            this.$log.info(`[MCP] Successfully deleted server ${name}`)
            this.$message({
              type: 'success',
              message: this.$t('common.deleteSuccess').toString(),
            })
          } catch (error) {
            this.$log.error(`[MCP] Error deleting server: ${error}`)
            this.$message({
              type: 'error',
              message: this.$t('common.deleteFailed').toString(),
            })
          }
        })
        .catch(() => {
          // User cancelled delete operation
        })
    }
  }
}
</script>

<style lang="scss">
.settings-mcp {
  padding-bottom: 42px;
  .settings-title {
    color: var(--color-text-light);
    margin-bottom: -5px;
  }

  .settings-item {
    label {
      color: var(--color-text-title);
    }
  }

  .section-header {
    display: flex;
    align-items: center;
  }

  .icon-oper {
    position: relative;
    top: 1px;
    left: 5px;
    color: var(--color-text-default);
  }

  .mcp-server-config {
    margin-top: 10px;

    .editor-container {
      height: 250px;
      border: 1px solid var(--color-border-default);
      border-radius: 8px;

      &.is-error {
        border-color: var(--color-minor-red);
      }
    }

    .mcp-config-error {
      color: var(--color-minor-red);
      font-size: 12px;
      line-height: 1;
      padding-top: 4px;
    }
  }

  .no-servers {
    color: var(--color-text-light);
    font-style: italic;
    text-align: center;
    padding: 10px 0;
  }

  .server-list {
    margin-top: 12px;
    border: 1px solid var(--color-border-default);
    border-radius: 8px;
    background: var(--color-bg-normal);
  }

  .server-item + .server-item {
    border-top: 1px solid var(--color-border-default);
  }

  .server-row {
    display: flex;
    align-items: center;
    gap: 16px;
    height: 52px; /* As tall as the other rows on the settings page */
    padding-right: 16px;
  }

  /* The whole row up to the switch opens the details */
  .server-toggle {
    flex: 1;
    min-width: 0;
    height: 100%;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 0 0 0 16px;
    border: 0;
    background: none;
    color: var(--color-text-light);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .server-row .server-toggle i {
    font-size: 14px;
    transition: transform 0.2s ease-in-out;

    &.is-open {
      transform: rotate(90deg);
    }
  }

  .server-name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--color-text-title);
  }

  .server-state {
    flex: none;
    font-size: 12px;

    &.is-failed {
      color: var(--color-minor-red);
    }
  }

  /* In step with the arrow */
  .server-list .collapse-transition {
    transition-duration: 0.2s;
  }
  @media (prefers-reduced-motion: reduce) {
    .server-toggle i,
    .server-list .collapse-transition {
      transition: none !important;
    }
  }

  /* Lines up with the server name */
  .server-detail {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 0 16px 16px 40px;
    font-size: 12px;
  }

  .server-error {
    color: var(--color-minor-red);
    word-break: break-word;
  }

  .server-detail code {
    color: var(--color-text-default);
    word-break: break-all;
  }

  .server-tools {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;

    .tool-tag {
      border: 0;
      background: color-mix(in srgb, var(--color-text-title) 8%, transparent);
      color: var(--color-text-tags);
      font-family: Menlo, Monaco, 'Courier New', monospace;
    }
  }
}
</style>
