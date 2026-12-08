<template>
  <div
    ref="messageListBox"
    :class="['message-list', 'messages-display', isScrolling ? 'scrolling' : 'still']"
    :style="{ height: `${height}px`, marginTop: `${marginTop}px` }"
  >
    <span v-show="showBeforeLoadingIcon" class="loading-icon"><i class="el-icon-loading"></i></span>
    <div v-if="messages.length" class="scroller">
      <template v-for="item in messages">
        <MsgLeftItem
          v-if="!item.out"
          ref="receivedItems"
          :key="item.id"
          :msgId="item.id"
          :color="topicColor(item.topic)"
          :searchParams="searchParams"
          v-bind="item"
          @showmenu="handleShowContextMenu(arguments, item)"
        />
        <MsgRightItem
          v-else
          :key="item.id"
          :color="topicColor(item.topic)"
          :searchParams="searchParams"
          v-bind="item"
          @showmenu="handleShowContextMenu(arguments, item)"
        />
      </template>
    </div>
    <span v-show="showAfterLoadingIcon" class="loading-icon after"><i class="el-icon-loading"></i></span>
  </div>
</template>

<script lang="ts">
import _ from 'lodash'
import { Component, Vue, Prop, Watch } from 'vue-property-decorator'
import MsgRightItem from '@/components/MsgRightItem.vue'
import MsgLeftItem from '@/components/MsgLeftItem.vue'
import { matchTopicMethod } from '@/utils/topicMatch'
import { MAX_MESSAGES_COUNT, SCROLL_OFFSET_MAX_NUM } from '@/utils/constant'

@Component({
  components: {
    MsgRightItem,
    MsgLeftItem,
  },
})
export default class MessageList extends Vue {
  @Prop({ required: true }) messages!: MessageModel[]
  @Prop({ required: true }) height!: number
  @Prop({ required: true }) subscriptions!: SubscriptionModel[]
  @Prop({ required: true }) marginTop!: number
  @Prop({ required: false, default: () => ({ topic: '', payload: '' }) }) searchParams!: {
    topic: string
    payload: string
  }

  public showBeforeLoadingIcon = false
  public showAfterLoadingIcon = false
  public loadSwitch = true
  private scrollOffset: { offset: number; mode: 'before' | 'after' } = {
    offset: Number.MAX_SAFE_INTEGER,
    mode: 'before',
  }
  private isScrolling = false
  private timeout: undefined | number = undefined
  private throttledGetScrollOffset = _.throttle(this.getScrollOffset, 200)

  @Watch('searchParams', { deep: true })
  private async handleSearchParamsChanged() {
    await this.$nextTick()
    const items = this.$refs.receivedItems as MsgLeftItem[] | undefined
    items?.forEach((item) => item.applyHighlighting())
  }

  @Watch('scrollOffset')
  private async handleScrollOffsetChanged(val: MessageList['scrollOffset'], oldVal: MessageList['scrollOffset']) {
    if (
      this.loadSwitch &&
      this.showBeforeLoadingIcon === false &&
      this.showAfterLoadingIcon === false &&
      val.offset === 0
    ) {
      this.$emit('loadMoreMsg', val.mode)
    }
  }

  private handleShowContextMenu(msgItemInfo: IArguments, message: MessageModel) {
    this.$emit('showContextMenu', msgItemInfo, message)
  }

  get topicColor(): (topic: string) => string {
    const subscriptions = this.subscriptions.map(({ topic, color }) => ({ topic, color }))
    const colors = new Map<string, string>()
    return (topic) => {
      if (!colors.has(topic)) {
        if (colors.size >= MAX_MESSAGES_COUNT) colors.delete(colors.keys().next().value!)
        colors.set(topic, subscriptions.find((sub) => matchTopicMethod(sub.topic, topic))?.color || '')
      }
      return colors.get(topic)!
    }
  }

  private getScrollBox() {
    return this.$refs.messageListBox as Element
  }

  private getScrollOffset() {
    this.isScrolling = true
    window.clearTimeout(this.timeout)
    this.timeout = undefined
    const { scrollTop, scrollHeight, clientHeight } = this.getScrollBox()
    const scrollBottom = scrollHeight - scrollTop - clientHeight
    if (scrollTop <= SCROLL_OFFSET_MAX_NUM) {
      this.scrollOffset = { offset: scrollTop, mode: 'before' }
    } else if (scrollBottom <= SCROLL_OFFSET_MAX_NUM) {
      this.scrollOffset = { offset: scrollBottom, mode: 'after' }
      this.$emit('hideNewMsgsTip')
    }
    if (this.timeout === undefined) {
      this.timeout = window.setTimeout(() => {
        this.isScrolling = false
        window.clearTimeout(this.timeout)
        this.timeout = undefined
      }, 3000)
    }
  }

  private mounted() {
    this.$nextTick(() => {
      const scrollRef = this.getScrollBox()
      scrollRef.addEventListener('scroll', this.throttledGetScrollOffset)
    })
  }

  private beforeDestroy() {
    this.getScrollBox()?.removeEventListener('scroll', this.throttledGetScrollOffset)
    this.throttledGetScrollOffset.cancel()
    window.clearTimeout(this.timeout)
  }
}
</script>

<style lang="scss">
.message-list {
  padding: 0 16px;
  overflow-y: scroll;
  overflow-x: hidden;

  .loading-icon {
    position: absolute;
    top: 6px;
    display: inline-block;
    width: 100%;
    text-align: center;
    font-size: 14px;
    color: var(--color-main-green);
    &.after {
      top: unset;
      bottom: 6px;
    }
  }
}
</style>
