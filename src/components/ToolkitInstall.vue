<template>
  <el-dialog
    :title="$t(installing ? 'connections.toolkitDownload' : 'connections.installToolkit')"
    :visible="true"
    width="466px"
    append-to-body
    :close-on-click-modal="false"
    :show-close="!installing"
    :close-on-press-escape="!installing"
    @close="$emit('close')"
  >
    <div class="toolkit-install">
      <template v-if="installing">
        <el-progress :percentage="progress" :stroke-width="6" color="var(--color-main-green)" />
        <p>{{ $t('connections.verifyToolkit') }}</p>
      </template>
      <template v-else>
        {{ $t('connections.toolkitPrompt') }}
        <div v-if="error" class="error">{{ error }}</div>
      </template>
    </div>
    <template slot="footer" v-if="!installing">
      <el-button type="text" class="cancel" @click="$emit('close')">{{ $t('common.cancel') }}</el-button>
      <el-button type="text" @click="install">
        <slot>{{ $t('connections.install') }}</slot>
      </el-button>
    </template>
  </el-dialog>
</template>
<script lang="ts">
import { Vue, Component } from 'vue-property-decorator'
import { ipcRenderer } from 'electron'

@Component
export default class ToolkitInstall extends Vue {
  private installing = false
  private progress = 0
  private error = ''

  private async install() {
    this.installing = true
    this.progress = 0
    this.error = ''
    const update = (_: Electron.IpcRendererEvent, progress: number) => {
      this.progress = progress
    }
    ipcRenderer.on('toolkit-progress', update)
    try {
      await ipcRenderer.invoke('install-toolkit')
      this.$emit('installed')
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error)
    } finally {
      ipcRenderer.removeListener('toolkit-progress', update)
      this.installing = false
    }
  }
}
</script>
<style scoped lang="scss">
.toolkit-install {
  color: var(--color-text-default);
  word-break: normal;
  overflow-wrap: anywhere;
  line-height: 1.55;
  p {
    margin: 10px 0 0;
    color: var(--color-text-light);
    font-size: 13px;
  }
  .error {
    color: var(--color-minor-red);
  }
}
.cancel {
  color: var(--color-text-default);
}
</style>
