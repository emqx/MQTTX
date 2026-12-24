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
            <span
              class="server-dot"
              :class="{ 'is-on': isConnected(name) && serverEnabledStatus[name], 'is-failed': isFailed(name) }"
              role="img"
              :title="serverState(name)"
              :aria-label="serverState(name)"
            ></span>
            <span class="server-name">{{ name }}</span>
            <span class="server-address" :title="serverAddress(server)">{{ serverAddress(server) }}</span>
            <div class="server-actions">
              <el-button
                type="text"
                icon="iconfont icon-copy"
                :title="$t('common.copy')"
                :aria-label="$t('common.copy')"
                @click="copyText(serverAddress(server))"
              ></el-button>
              <el-button
                v-if="isConnected(name)"
                type="text"
                icon="iconfont icon-refresh"
                :title="$t('common.refresh')"
                :aria-label="$t('common.refresh')"
                :loading="testingServer === name"
                @click="testServerConnection(name, server)"
              ></el-button>
              <el-button
                type="text"
                icon="iconfont icon-delete"
                class="btn-delete"
                :title="$t('common.delete')"
                :aria-label="$t('common.delete')"
                @click="removeMCPServer(name)"
              ></el-button>
            </div>
            <button
              v-if="serverTools(name).length"
              type="button"
              class="server-tools-toggle"
              :aria-expanded="String(openServer === name)"
              @click="openServer = openServer === name ? '' : name"
            >
              {{ $tc('agent.mcpToolCount', serverTools(name).length) }}
              <i :class="openServer === name ? 'el-icon-arrow-up' : 'el-icon-arrow-down'"></i>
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
          </div>
          <div v-if="isFailed(name)" class="server-error">{{ serverResults[name].message }}</div>
          <div v-else-if="openServer === name" class="server-tools">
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
    </div>
  </div>
</template>

<script lang="ts">
import { Component, Vue } from 'vue-property-decorator'
import { Getter } from 'vuex-class'
import Editor from '@/components/Editor.vue'
import { MCPConfig, MCPServer } from '@/types/mcp'
import { ipcRenderer } from 'electron'

/**
 * MCP Settings Component - Provides interface for users to configure Model Context Protocol servers
 * Completely independent component, doesn't rely on parent component for configuration
 */
@Component({
  components: {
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
  /** The server whose tools are listed */
  private openServer = ''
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

  private serverState(name: string): string {
    if (this.isFailed(name)) return this.$t('connections.connectFailed') as string
    const connected = this.isConnected(name) && this.serverEnabledStatus[name]
    return this.$t(connected ? 'connections.connected' : 'connections.noConnection') as string
  }

  /** The URL of a remote server, or the command line of a local one */
  private serverAddress(server: MCPServer): string {
    return server.url || [server.command, ...(server.args ?? [])].join(' ')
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

  .server-item {
    font-size: 12px;

    & + .server-item {
      border-top: 1px solid var(--color-border-default);
    }

    .server-row i {
      font-size: 16px;
    }
    .server-row .server-tools-toggle i {
      font-size: 12px;
    }
  }

  .server-row {
    display: flex;
    align-items: center;
    gap: 12px;
    height: 52px; /* As tall as the other rows on the settings page */
    padding: 0 16px;
  }

  .server-dot {
    flex: none;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--color-text-light);

    &.is-on {
      background: var(--color-main-green);
    }
    &.is-failed {
      background: var(--color-minor-red);
    }
  }

  .server-name {
    flex: none;
    max-width: 40%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 14px;
    font-weight: 500;
    color: var(--color-text-title);
  }

  .server-address {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: Menlo, Monaco, 'Courier New', monospace;
    font-size: 12px;
    color: var(--color-text-light);
  }

  /* Shown while the row is hovered or has the focus, so the list stays quiet */
  .server-actions {
    flex: none;
    display: flex;
    gap: 16px;
    margin-right: 8px;
    opacity: 0;

    .el-button {
      margin-left: 0;
      padding: 0;
      color: var(--color-text-default);

      &:hover {
        color: var(--color-main-green);
      }
      &.btn-delete:hover {
        color: var(--color-minor-red);
      }
    }
  }
  .server-row:hover .server-actions,
  .server-row:focus-within .server-actions {
    opacity: 1;
  }

  .server-tools-toggle {
    flex: none;
    padding: 0;
    border: 0;
    background: none;
    color: var(--color-text-default);
    font-size: 12px;
    cursor: pointer;

    &:hover {
      color: var(--color-text-title);
    }
  }

  .server-error,
  .server-tools {
    padding: 0 16px 16px 34px;
  }

  .server-error {
    color: var(--color-minor-red);
    word-break: break-word;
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
