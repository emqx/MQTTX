<template>
  <li class="ft-item">
    <button
      v-if="node.type === 'folder'"
      type="button"
      class="ft-row ft-folder"
      :style="{ paddingLeft: `${depth * 14 + 8}px` }"
      :aria-expanded="String(isExpanded)"
      @click="$emit('toggle-folder', node.path)"
    >
      <i class="ft-chev" :class="isExpanded ? 'el-icon-arrow-down' : 'el-icon-arrow-right'" aria-hidden="true"></i>
      <i class="ft-ico" :class="isExpanded ? 'el-icon-folder-opened' : 'el-icon-folder'" aria-hidden="true"></i>
      <span class="ft-name" :title="node.path">{{ node.name }}</span>
    </button>
    <button
      v-else
      type="button"
      class="ft-row ft-file"
      :class="{ selected: selectedPath === node.path }"
      :style="{ paddingLeft: `${depth * 14 + 22}px` }"
      @click="$emit('select-file', node.path)"
    >
      <i class="ft-ico el-icon-document" aria-hidden="true"></i>
      <span class="ft-name" :title="node.path">{{ node.name }}</span>
      <span v-if="typeof node.size === 'number'" class="ft-size">{{ formatSize(node.size) }}</span>
    </button>
    <ul v-if="node.type === 'folder' && isExpanded && node.children && node.children.length" class="ft-children">
      <agent-file-tree-node
        v-for="child in node.children"
        :key="child.path"
        :node="child"
        :depth="depth + 1"
        :expanded-folders="expandedFolders"
        :selected-path="selectedPath"
        @toggle-folder="$emit('toggle-folder', $event)"
        @select-file="$emit('select-file', $event)"
      />
    </ul>
  </li>
</template>

<script lang="ts">
import { Component, Vue, Prop } from 'vue-property-decorator'
import type { FileTreeNode } from '@/utils/ai/agent/fileTree'
import { formatBytes } from '@/utils/formatter'

@Component({ name: 'AgentFileTreeNode' })
export default class AgentFileTreeNode extends Vue {
  @Prop({ required: true, type: Object }) readonly node!: FileTreeNode
  @Prop({ default: 0 }) readonly depth!: number
  @Prop({ required: true }) readonly expandedFolders!: Record<string, boolean>
  @Prop({ default: null }) readonly selectedPath!: string | null

  get isExpanded(): boolean {
    return Boolean(this.expandedFolders[this.node.path])
  }

  private formatSize(size: number): string {
    return formatBytes(size)
  }
}
</script>
