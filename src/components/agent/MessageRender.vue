<template>
  <div class="message-render">
    <template v-for="(block, index) in blocks">
      <MCP-call-card v-if="block.type === 'mcp'" :key="`mcp-${index}`" :content="block.content" />
      <agent-code-block
        v-else-if="block.type === 'code'"
        :key="`code-${index}`"
        :code="block.content"
        :language="block.language"
        :closed="block.closed || !streaming"
        :copy-text="copyText"
        :copied-text="copiedText"
      />
      <div
        v-else
        :key="`md-${index}`"
        class="chat-content"
        v-html="renderMarkdownBlock(block.content, streaming && index === blocks.length - 1 && !block.closed)"
      ></div>
    </template>
  </div>
</template>

<script lang="ts">
import { Component, Vue, Prop } from 'vue-property-decorator'
import { MarkdownBlock, renderSafeMarkdown, splitMarkdownBlocks } from '@/utils/ai/agent/markdown'
import AgentCodeBlock from './AgentCodeBlock.vue'
import MCPCallCard from './MCPCallCard.vue'

@Component({
  components: {
    AgentCodeBlock,
    MCPCallCard,
  },
})
export default class MessageRender extends Vue {
  @Prop({ required: true }) readonly content!: string
  @Prop({ default: false }) readonly streaming!: boolean
  @Prop({ default: 'Copy' }) readonly copyText!: string
  @Prop({ default: 'Copy failed' }) readonly copyFailedText!: string
  @Prop({ default: 'Copied' }) readonly copiedText!: string

  get blocks(): MarkdownBlock[] {
    return splitMarkdownBlocks(this.content)
  }

  private renderMarkdownBlock(source: string, isStreamingTail: boolean): string {
    return renderSafeMarkdown(source, isStreamingTail)
  }
}
</script>

<style lang="scss">
/* Legacy MCP Tool Call result styles kept for historical messages */
mcp-result {
  display: block;
  background-color: var(--color-bg-primary);
  border-radius: 8px;
  padding: 16px;
  margin: 12px 0;
  border: 1px solid var(--color-border-default);
  max-height: 320px;
  overflow: auto;
}

mcp-result[success='true'] {
  background-color: #13ce661a;
  border: 1px solid #13ce664d;
}

mcp-result[success='false'] {
  background-color: #f56c6c1a;
  border: 1px solid #f56c6c4d;
}

mcp-result server,
mcp-result tool,
mcp-result args {
  display: block;
  margin-bottom: 10px;
  color: var(--color-text-default);
}

mcp-result server::before {
  content: 'Server: ';
  color: var(--color-text-light);
  margin-right: 4px;
}

mcp-result tool::before {
  content: 'Tool: ';
  color: var(--color-text-light);
  margin-right: 4px;
}

mcp-result args::before {
  content: 'Arguments: ';
  color: var(--color-text-light);
  margin-right: 4px;
}

mcp-result result,
mcp-result error {
  display: block;
  margin-top: 10px;
  background-color: transparent;
  border-radius: 0;
  overflow-x: auto;
  color: var(--color-text-default);
  font-size: 14px;
}

mcp-result result::before {
  content: 'Result:';
  display: block;
  margin-bottom: 8px;
  color: var(--color-text-light);
}

mcp-result error::before {
  content: 'Error:';
  display: block;
  margin-bottom: 8px;
  color: var(--color-text-light);
}
</style>
