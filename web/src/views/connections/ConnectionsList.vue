<template>
  <div class="connections-list">
    <div v-if="!data.length" class="no-data">{{ $t('common.noData') }}</div>
    <template v-else>
      <div
        v-for="item in data"
        :key="item.id"
        :class="['connection-item', { active: item.id === connectionId, 'has-ssl': item.ssl }]"
        @click="handleSelectConnection(item)"
        @contextmenu.prevent="handleContextMenu(item, $event)"
      >
        <div class="client-info">
          <el-tooltip
            :effect="theme !== 'light' ? 'light' : 'dark'"
            :disabled="truncatedId !== item.id"
            :content="`${item.name}@${item.host}:${item.port}`"
            :open-delay="500"
            placement="top"
          >
            <div
              :class="[
                'client-name',
                {
                  online: activeConnection[item.id] ? activeConnection[item.id].client.connected : false,
                },
              ]"
              @mouseenter="checkTruncated(item, $event)"
              @focus="checkTruncated(item, $event)"
            >
              {{ item.name }}@{{ item.host }}:{{ item.port }}
            </div>
          </el-tooltip>
        </div>
        <div v-if="item.ssl" class="ssl-tag">
          <span>SSL</span>
        </div>
        <div v-if="unreadMessageCount[item.id] > 0" class="new-msg-count">
          {{ unreadMessageCount[item.id] }}
        </div>
      </div>
    </template>
    <contextmenu :visible.sync="showContextmenu" v-bind="contextmenuConfig">
      <a href="javascript:;" class="context-menu__item" @click="handleCopyHost">
        <i class="iconfont icon-copy"></i>{{ $t('common.copyTarget', { target: 'Host' }) }}
      </a>
      <a href="javascript:;" class="context-menu__item" @click="handleCopyBrokerAddress">
        <i class="iconfont icon-copy"></i>{{ $t('common.copyTarget', { target: 'Broker' }) }}
      </a>
      <a href="javascript:;" class="context-menu__item danger" @click="handleDelete">
        <i class="iconfont icon-delete"></i><span class="label-gap">{{ $t('common.delete') }}</span>
      </a>
    </contextmenu>
  </div>
</template>

<script lang="ts">
import { Component, Vue, Prop, Watch } from 'vue-property-decorator'
import { Getter, Action } from 'vuex-class'
import Contextmenu from '@/components/Contextmenu.vue'

@Component({
  components: {
    Contextmenu,
  },
})
export default class ConnectionsList extends Vue {
  @Prop({ required: true }) public data!: ConnectionModel[] | []
  @Prop({ required: true }) public connectionId!: string

  @Action('UNREAD_MESSAGE_COUNT_INCREMENT') private unreadMessageIncrement!: (payload: UnreadMessage) => void

  @Getter('activeConnection') private activeConnection: Client | undefined
  @Getter('unreadMessageCount') private unreadMessageCount: UnreadMessage | undefined
  @Getter('currentTheme') private theme!: Theme

  private truncatedId = ''
  private showContextmenu = false
  private selectedConnection: ConnectionModel | null = null
  private contextmenuConfig: ContextmenuModel = {
    top: 0,
    left: 0,
  }

  @Watch('showContextmenu')
  private handleShowContextmenuChange(val: boolean) {
    if (!val) {
      this.selectedConnection = null
    }
  }

  private checkTruncated(row: ConnectionModel, { target }: { target: HTMLElement }) {
    this.truncatedId = target.scrollWidth > target.clientWidth ? (row.id as string) : ''
  }

  private handleSelectConnection(row: ConnectionModel) {
    this.initUnreadMessageCount(row.id as string)
    this.$router.push({ path: `/recent_connections/${row.id}` })
  }

  private initUnreadMessageCount(id: string) {
    this.unreadMessageIncrement({ id, unreadMessageCount: 0 })
  }

  private handleContextMenu(row: ConnectionModel, event: MouseEvent) {
    if (!this.showContextmenu) {
      const { clientX, clientY } = event
      this.contextmenuConfig.top = clientY
      this.contextmenuConfig.left = clientX
      this.showContextmenu = true
      this.selectedConnection = row
    } else {
      this.showContextmenu = false
    }
  }

  private handleDelete() {
    this.$emit('delete', this.selectedConnection)
  }

  private copyText(text?: string, target?: string) {
    if (!text || !target) {
      return
    }
    this.$copyText(text)
      .then(() => {
        this.$message.success(this.$t('common.copyTargetSuccess', { target }) as string)
      })
      .catch(() => {
        this.$message.error(this.$t('common.copyTargetFailed', { target }) as string)
      })
      .finally(() => {
        this.showContextmenu = false
      })
  }

  private getBrokerAddress(connection?: ConnectionModel | null) {
    if (!connection) {
      return ''
    }
    const protocol = connection.protocol || 'mqtt'
    return `${protocol}://${connection.host}:${connection.port}`
  }

  private handleCopyHost() {
    this.copyText(this.selectedConnection?.host, 'Host')
  }

  private handleCopyBrokerAddress() {
    this.copyText(this.getBrokerAddress(this.selectedConnection), 'Broker')
  }
}
</script>

<style lang="scss" scope>
@import '~@/assets/scss/variable.scss';

.connections-list {
  .connection-item {
    overflow: hidden;
    display: flex;
    align-items: center;
    height: 40px;
    padding: 0 12px;
    margin: 0 8px;
    border-radius: 8px;
    &:hover {
      background-color: var(--color-bg-item);
    }
    cursor: pointer;
    position: relative;
    transition: background 0.3s ease;
    user-select: none;
    &.has-ssl {
      padding-right: 38px;
    }
    &.active {
      background-color: var(--color-bg-item);
      .client-name:not(.online) {
        color: var(--color-text-title);
      }
    }
    .client-info {
      flex: 1;
      min-width: 0;
      .client-name {
        font-size: 13px;
        font-weight: 500;
        color: var(--color-text-default);
        white-space: nowrap;
        text-overflow: ellipsis;
        overflow: hidden;
        &.online {
          color: var(--color-main-green);
        }
      }
    }
    .ssl-tag {
      position: absolute;
      right: 0;
      top: 0;
      width: 30px;
      height: 30px;
      pointer-events: none;
      // Hard stop at 50% paints the top-right half as the corner triangle.
      background: linear-gradient(to bottom left, var(--color-main-green) 50%, transparent 50%);
      span {
        position: absolute;
        top: 5px;
        right: 1px;
        font-size: 10px;
        line-height: 10px;
        font-weight: 600;
        transform: rotate(45deg);
        color: var(--color-text-active);
      }
    }
    .new-msg-count {
      flex: none;
      margin-left: 8px;
      min-width: 18px;
      height: 18px;
      line-height: 18px;
      background: var(--color-bg-unreadmsg);
      border-radius: 9px;
      padding: 0 5px;
      color: var(--color-text-active);
      font-size: $font-size--tips;
      text-align: center;
    }
  }
}
</style>
