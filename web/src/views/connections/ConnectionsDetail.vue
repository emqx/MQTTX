<template>
  <div class="connections-detail">
    <div ref="connectionTopbar" class="connections-topbar right-topbar">
      <div class="connections-info">
        <div class="topbar">
          <div class="connection-head">
            <el-tooltip
              v-if="!showConnectionList"
              placement="bottom"
              :effect="theme !== 'light' ? 'light' : 'dark'"
              :open-delay="500"
              :content="$t('connections.showConnections')"
            >
              <a
                href="javascript:;"
                class="show-connections-button"
                @click="toggleShowConnectionList({ showConnectionList: true })"
              >
                <i class="iconfont icon-show-connections"></i>
              </a>
            </el-tooltip>
            <el-tooltip
              :disabled="!showTitleTooltip"
              :effect="theme !== 'light' ? 'light' : 'dark'"
              :content="titleName"
              :open-delay="500"
              placement="top"
            >
              <h2 ref="title" :class="[{ offline: !client.connected }, 'title-name']">
                {{ titleName }}
              </h2>
            </el-tooltip>
            <a
              href="javascript:;"
              :class="['collapse-btn', showClientInfo ? 'top' : 'bottom']"
              @click="handleCollapse($route.params.id)"
            >
              <i class="el-icon-d-arrow-left"></i>
            </a>
          </div>
          <div class="connection-tail">
            <transition name="el-fade-in">
              <el-tooltip
                v-if="!showClientInfo && client.connected"
                placement="bottom"
                :effect="theme !== 'light' ? 'light' : 'dark'"
                :open-delay="1000"
                :content="$t('connections.disconnectedBtn')"
              >
                <a class="disconnect-btn" href="javascript:;" @click="disconnect">
                  <i v-if="!disconnectLoding" class="el-icon-switch-button"></i>
                  <i v-else class="iconfont icon-disconnect"></i>
                </a>
              </el-tooltip>
              <el-tooltip
                v-if="!showClientInfo && !client.connected"
                placement="bottom"
                :effect="theme !== 'light' ? 'light' : 'dark'"
                :open-delay="500"
                :content="$t('connections.connectBtn')"
              >
                <a class="connect-btn" href="javascript:;" @click="connect">
                  <i v-if="!connectLoading" class="el-icon-caret-right"></i>
                  <i v-else class="el-icon-loading"></i>
                </a>
              </el-tooltip>
            </transition>
            <el-tooltip
              placement="bottom"
              :effect="theme !== 'light' ? 'light' : 'dark'"
              :open-delay="1000"
              :content="$t('common.config')"
            >
              <a
                :class="['edit-btn', { disabled: client.connected || connectLoading }]"
                href="javascript:;"
                @click="handleEdit($route.params.id)"
              >
                <i class="iconfont icon-edit"></i>
              </a>
            </el-tooltip>
            <el-tooltip
              placement="bottom"
              :effect="theme !== 'light' ? 'light' : 'dark'"
              :open-delay="1000"
              :content="$t('connections.clearHistory')"
            >
              <a class="clear-history-btn" href="javascript:;" @click="handleMsgClear">
                <i class="iconfont icon-clear-history"></i>
              </a>
            </el-tooltip>
            <el-dropdown class="connection-oper" trigger="click" @command="handleCommand">
              <a href="javascript:;">
                <i class="iconfont icon-more"></i>
              </a>
              <el-dropdown-menu class="connection-oper-item" slot="dropdown">
                <el-dropdown-item command="searchByTopic">
                  <i class="iconfont icon-search"></i>{{ $t('connections.searchByTopic') }}
                </el-dropdown-item>
                <el-dropdown-item command="disconnect" :disabled="!client.connected">
                  <i class="el-icon-switch-button"></i>{{ $t('connections.disconnect') }}
                </el-dropdown-item>
                <el-dropdown-item class="delete-item" command="deleteConnect" divided>
                  <i class="iconfont icon-delete"></i>{{ $t('connections.deleteConnect') }}
                </el-dropdown-item>
              </el-dropdown-menu>
            </el-dropdown>
          </div>
        </div>
        <el-collapse-transition>
          <ConnectionInfo
            v-show="showClientInfo"
            class="connection-info"
            :connection="record"
            :titleName="titleName"
            :client="client"
            :btn-loading="connectLoading"
            @handleConnect="connect"
            @handleDisconnect="disconnect"
            @handleCancel="cancel"
          />
        </el-collapse-transition>
      </div>

      <transition name="el-zoom-in-top">
        <div v-show="searchVisible" class="connections-search topbar">
          <el-input
            id="searchTopic"
            v-model="searchTopic"
            size="small"
            :placeholder="$t('connections.searchByTopic')"
            @keyup.enter.native="searchByTopic"
            @keyup.esc.native="handleSearchClose"
          >
            <a class="search-btn" href="javascript:;" slot="suffix" @click="searchByTopic">
              <i v-if="!searchLoading" class="iconfont icon-search"></i>
              <i v-else class="el-icon-loading"></i>
            </a>
          </el-input>
          <a href="javascript:;" class="close-search" @click="handleSearchClose">
            <i class="el-icon-circle-close"></i>
          </a>
        </div>
      </transition>
    </div>

    <div
      class="connections-detail-main right-content"
      :style="{
        paddingTop: msgTopValue,
        paddingBottom: `${msgBottom}px`,
        marginLeft: marginLeft,
      }"
    >
      <div class="connections-body">
        <div ref="filterBar" class="filter-bar" :style="{ top: bodyTopValue }">
          <div class="message-type">
            <el-select class="received-type-select" size="mini" v-model="receivedMsgType">
              <el-option-group :label="$t('connections.receivedPayloadDecodedBy')">
                <el-option v-for="type in ['Plaintext', 'JSON', 'Base64', 'Hex']" :key="type" :value="type">
                </el-option>
              </el-option-group>
            </el-select>
            <div v-if="activeTopic" class="topic-filter">
              <el-tooltip
                placement="bottom"
                :effect="theme !== 'light' ? 'light' : 'dark'"
                :open-delay="500"
                :content="`${$t('connections.topicFilter')}: ${activeTopic}`"
              >
                <span class="topic-filter-chip">
                  <svg class="topic-filter-icon" viewBox="0 0 16 16" aria-hidden="true">
                    <path d="M2 3h12l-4.5 5.5V13l-3 1.5v-6z" />
                  </svg>
                  <span class="topic-filter-dot" :style="{ background: topicFilterColor }"></span>
                  <span class="topic-filter-value">{{ activeTopic }}</span>
                  <button
                    type="button"
                    class="clear-topic-filter"
                    :aria-label="$t('connections.clearTopicFilter')"
                    @click="clearTopicFilter"
                  >
                    <i class="el-icon-close"></i>
                  </button>
                </span>
              </el-tooltip>
            </div>
            <MsgTypeTabs v-model="msgType" @change="handleMsgTypeChanged" />
          </div>
        </div>
        <SubscriptionsList
          v-if="$route.params.id"
          ref="subList"
          :subsVisible.sync="showSubs"
          :connectionId="$route.params.id"
          :record="record"
          :activeTopic="activeTopic"
          :top="bodyTopValue"
          @onClickTopic="handleTopicClick"
          @deleteTopic="handleTopicDelete"
        />
        <MessageList
          ref="messagesDisplay"
          :key="$route.params.id"
          :subscriptions="record.subscriptions"
          :messages="messages"
          :height="messageListHeight"
          :marginTop="messageListMarginTop"
          :addNewMsg="messagesAddedNewItem"
          :receivedMsgType="receivedMsgType"
          @showContextMenu="handleContextMenu"
        />
        <contextmenu :visible.sync="showContextmenu" v-bind="contextmenuConfig">
          <a href="javascript:;" class="context-menu__item" @click="handleCopyPayload">
            <i class="iconfont icon-copy"></i>{{ $t('common.copyTarget', { target: 'Payload' }) }}
          </a>
          <a href="javascript:;" class="context-menu__item" @click="handleCopyTopic">
            <i class="iconfont icon-copy"></i>{{ $t('common.copyTarget', { target: 'Topic' }) }}
          </a>
          <a href="javascript:;" class="context-menu__item danger" @click="handleDeleteMessage">
            <i class="iconfont icon-delete"></i><span class="label-gap">{{ $t('common.delete') }}</span>
          </a>
        </contextmenu>
      </div>

      <div ref="connectionFooter" class="connections-footer" :style="{ marginLeft: marginLeft }">
        <ResizeHeight v-model="inputHeight" />
        <MsgPublish
          :mqtt5PropsEnable="record.mqttVersion === '5.0'"
          ref="msgPublish"
          :editor-height="inputHeight - 75"
          :subs-visible="showSubs"
          :style="{ height: `${inputHeight}px` }"
          @focus="scrollToBottom"
          @handleSend="sendMessage"
        />
      </div>
    </div>
  </div>
</template>

<script lang="ts">
import { Component, Vue, Prop, Watch } from 'vue-property-decorator'
import { Getter, Action } from 'vuex-class'
import { TranslateResult } from 'vue-i18n'
import { MqttClient, IPublishPacket, IClientPublishOptions, IDisconnectPacket } from 'mqtt'
import _ from 'lodash'
import { Subject } from 'rxjs'
import { throttleTime } from 'rxjs/operators'

import { deleteConnection, updateConnection, updateConnectionMessage } from '@/utils/api/connection'
import time from '@/utils/time'
import matchSearch from '@/utils/matchSearch'
import { matchTopicMethod } from '@/utils/topicMatch'
import { createClient } from '@/utils/mqttUtils'
import { getMessageId } from '@/utils/idGenerator'

import MessageList from '@/components/MessageList.vue'
import MsgPublish from '@/components/MsgPublish.vue'
import SubscriptionsList from '@/components/SubscriptionsList.vue'
import ResizeHeight from '@/components/ResizeHeight.vue'
import MsgTypeTabs from '@/components/MsgTypeTabs.vue'
import ConnectionInfo from './ConnectionInfo.vue'
import Contextmenu from '@/components/Contextmenu.vue'

import connectionMessageService from '@/utils/api/connectionMessageService'
import { hasMessagePayloadID, hasMessageHeaderID } from '@/utils/historyRecordUtils'
import historyMessageHeaderService from '@/utils/api/historyMessageHeaderService'
import historyMessagePayloadService from '@/utils/api/historyMessagePayloadService'
import { jsonParse, jsonStringify } from '@/utils/jsonUtils'
import getErrorReason from '@/utils/mqttErrorReason'
import { gunzipIfCompressed } from '@/utils/gzip'

type MessageType = 'all' | 'received' | 'publish'
type CommandType = 'searchByTopic' | 'disconnect' | 'deleteConnect'
type PayloadConvertType = 'base64' | 'hex'

// The list scrolls to a new message this long after rendering it.
const SCROLL_DELAY = 100

@Component({
  components: {
    MessageList,
    ConnectionInfo,
    Contextmenu,
    MsgPublish,
    SubscriptionsList,
    ResizeHeight,
    MsgTypeTabs,
  },
})
export default class ConnectionsDetail extends Vue {
  @Prop({ required: true }) public record!: ConnectionModel

  @Action('CHANGE_SUBSCRIPTIONS') private changeSubs!: (payload: Subscriptions) => void
  @Action('CHANGE_ACTIVE_CONNECTION') private changeActiveConnection!: (payload: Client) => void
  @Action('REMOVE_ACTIVE_CONNECTION') private removeActiveConnection!: (payload: { readonly id: string }) => void
  @Action('SHOW_CLIENT_INFO') private changeShowClientInfo!: (payload: ClientInfo) => void
  @Action('UNREAD_MESSAGE_COUNT_INCREMENT') private unreadMessageIncrement!: (payload: UnreadMessage) => void
  @Action('TOGGLE_SHOW_CONNECTION_LIST') private toggleShowConnectionList!: (payload: {
    showConnectionList: boolean
  }) => void

  @Getter('currentLang') private getterLang!: Language
  @Getter('activeConnection') private activeConnection: $TSFixed
  @Getter('autoScroll') private autoScroll!: boolean
  @Getter('autoScrollInterval') private autoScrollInterval!: number
  @Getter('maxReconnectTimes') private maxReconnectTimes!: number
  @Getter('currentTheme') private theme!: Theme
  @Getter('showClientInfo') private clientInfoVisibles!: {
    [id: string]: boolean
  }
  @Getter('showConnectionList') private showConnectionList!: boolean
  @Getter('decompressGzip') private decompressGzip!: boolean

  /**
   * Notice: when we jump order by `other page` -> `creation page` -> `connection page`,
   * MsgPublish/editor twice which is not we expected, it should be init only once.
   * `other page` -> `creation page` the MsgPublish/editor will init, `creation page` -> `connection page` init editor again.
   * So when route jump order by `other page` -> `creation page`, we need to operate editor creation and destroy manually by listening on route.
   * relative PR: https://github.com/emqx/MQTTX/pull/518 https://github.com/emqx/MQTTX/pull/446
   */
  @Watch('$route.path', { immediate: true, deep: true })
  private handleIdChanged(to: string, from: string) {
    // When route jump order by `other page` -> `creation page`
    if (!from && to && to === '/recent_connections/0') {
      // Destroy the MsgPublish/editor
      setTimeout(() => {
        const thisMsgPublish: MsgPublish = this.$refs.msgPublish as MsgPublish
        thisMsgPublish.editorDestory()
      }, 100)
      // When we jump order by `other page` -> `creation page` -> `connection page`, it's should only init once.
    }
  }

  private showSubs = true
  private showClientInfo = true
  private showContextmenu = false
  private showTitleTooltip = false

  private largeDesktop = false
  private screenWidth = document.body.clientWidth
  private connectLoading = false
  private disconnectLoding = false
  private isReconnect = false
  private searchVisible = false
  private searchLoading = false
  private receivedMsgType: PayloadType = 'Plaintext'
  private msgType: MessageType = 'all'
  private client: Partial<MqttClient> = {
    connected: false,
  }
  private messages: MessageModel[] = this.record.messages
  private searchTopic = ''
  private titleName: string = this.record.name
  private retryTimes = 0
  private inputHeight = 180
  private msgBottom = 160
  private messageListHeight = 284
  private messageListMarginTop = 19
  private messagesAddedNewItem = false
  private activeTopic = ''
  private messageQueryVersion = 0
  private connectionTopbarHeight = 0
  private topbarResizeObserver: ResizeObserver | null = null
  private selectedMessage: MessageModel | null = null
  private contextmenuConfig: ContextmenuModel = {
    top: 0,
    left: 0,
  }
  private mqttVersionDict = {
    '3.1.1': 4,
    '5.0': 5,
  }
  private scrollSubject = new Subject()

  get mqttxWebsite(): string {
    const link = 'https://mqttx.app'
    return this.getterLang === 'zh' ? `${link}/zh` : link
  }

  get wsAnnouncementLink() {
    const lang = this.getterLang === 'zh' ? 'zh' : 'en'
    return `https://www.emqx.com/${lang}/blog/mqttx-web-migration-announcement`
  }

  // Connect
  public async connect(): Promise<boolean | void> {
    if (process.env.VUE_APP_IS_ONLINE_ENV === 'true' && this.record.protocol === 'ws') {
      const desktop = `<a href="${this.mqttxWebsite}" target="_blank">MQTTX Desktop</a>`
      const cli = `<a href="${this.mqttxWebsite}/cli" target="_blank">MQTTX CLI</a>`
      const web = `<a href="${this.mqttxWebsite}/downloads?os=docker" target="_blank">MQTTX Web</a>`
      const announcement = `<a href="${this.wsAnnouncementLink}" target="_blank">${this.$tc(
        'connections.wsAnnouncement',
      )}</a>`
      const message = `<p>${this.$t('connections.wsProtocolNotAllowed', { desktop, cli, web, announcement })}</p>`
      this.$notify({
        title: this.$tc('common.warning'),
        message,
        dangerouslyUseHTMLString: true,
        type: 'warning',
        duration: 0,
        offset: 30,
      })
      return false
    }

    this.isReconnect = false
    if (this.client.connected || this.connectLoading) {
      return false
    }
    this.connectLoading = true
    // new client
    try {
      const { curConnectClient } = await createClient(this.record)
      this.client = curConnectClient
      const { id } = this.record
      if (id && this.client.on) {
        this.client.on('connect', this.onConnect)
        this.client.on('error', this.onError)
        this.client.on('reconnect', this.onReConnect)
        this.client.on('close', this.onClose)
        this.client.on('disconnect', this.onDisconnect)
        this.client.on('message', this.onMessageArrived(id))
      }
    } catch (error) {
      const err = error as Error
      this.connectLoading = false
      this.$notify({
        title: err.toString(),
        message: '',
        type: 'error',
        duration: 3000,
        offset: 30,
      })
    }
  }

  public removeConnection(currentConnection?: ConnectionModel) {
    let { id, name } = this.record
    if (currentConnection) {
      id = currentConnection.id
      name = currentConnection.name
    }
    const confirmDelete: string = this.$t('common.confirmDelete', { name }) as string
    this.$confirm(confirmDelete, this.$t('common.warning') as string, {
      type: 'warning',
    })
      .then(async () => {
        const res: ConnectionModel | null = await deleteConnection(id as string)
        if (res) {
          this.$emit('delete')
          this.$message.success(this.$t('common.deleteSuccess') as string)
          this.removeActiveConnection({ id: res.id as string })
        }
      })
      .catch((error) => {
        // ignore(error)
      })
  }

  // Set messages list height
  public setMessageListHeight() {
    const connectionFooter: HTMLElement = this.$refs.connectionFooter as HTMLElement
    const connectionTopbar: HTMLElement = this.$refs.connectionTopbar as HTMLElement
    const filterBar: HTMLElement = this.$refs.filterBar as HTMLElement
    this.connectionTopbarHeight = connectionTopbar.offsetHeight
    const filterBarOffsetHeight = filterBar.offsetHeight

    this.messageListMarginTop = filterBarOffsetHeight > 56 ? filterBarOffsetHeight - 37 : 19

    this.messageListHeight =
      document.body.offsetHeight - connectionTopbar.offsetHeight - connectionFooter.offsetHeight - filterBarOffsetHeight
  }

  // Show context menu
  private handleContextMenu(msgItemInfo: IArguments, message: MessageModel) {
    const [, event] = msgItemInfo
    if (!this.showContextmenu) {
      const { clientX, clientY } = event
      const width = window.innerWidth || document.documentElement.clientWidth || document.body.clientWidth
      const height = window.innerHeight || document.documentElement.clientHeight || document.body.clientHeight
      this.contextmenuConfig.left = width - clientX < 120 ? clientX - 95 : clientX
      this.contextmenuConfig.top = height - clientY < 112 ? clientY - 112 : clientY
      this.showContextmenu = true
      this.selectedMessage = message
    } else {
      this.showContextmenu = false
    }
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

  private handleCopyPayload() {
    this.copyText(this.selectedMessage?.payload, 'Payload')
  }

  private handleCopyTopic() {
    this.copyText(this.selectedMessage?.topic, 'Topic')
  }

  // Delete message
  private async handleDeleteMessage() {
    let id = ''
    if (this.selectedMessage && this.selectedMessage.id) {
      id = this.selectedMessage.id.toString()
    }
    const deleteMsg: MessageModel | undefined = await connectionMessageService.delete(this.$route.params.id, id)
    if (deleteMsg) {
      this.showContextmenu = false
      this.$message.success(this.$tc('common.deleteSuccess'))
      this.$emit('reload')
    } else {
      this.showContextmenu = false
      this.$message.error(this.$tc('common.deletefailed'))
    }
  }

  get bodyTopValue(): string {
    if (this.connectionTopbarHeight) return `${this.connectionTopbarHeight}px`
    return this.showClientInfo ? '249px' : '60px'
  }

  get msgTopValue(): string {
    if (this.connectionTopbarHeight) return `${this.connectionTopbarHeight + 27}px`
    return this.showClientInfo ? '277px' : '86px'
  }

  // Only the dot carries the subscription color: a fully tinted chip in red/orange reads as an error.
  get topicFilterColor(): string {
    return this.record.subscriptions.find((sub) => sub.topic === this.activeTopic)?.color ?? ''
  }

  get marginLeft(): string {
    if (!this.showConnectionList) {
      // ConnectionsList hidden: subtract its width (320px / 400px) from the offsets.
      return this.showSubs ? (this.largeDesktop ? '516px' : '356px') : this.largeDesktop ? '116px' : '76px'
    }
    return this.showSubs ? (this.largeDesktop ? '916px' : '676px') : this.largeDesktop ? '517px' : '397px'
  }

  get subListRef(): SubscriptionsList {
    return this.$refs.subList as SubscriptionsList
  }

  get curConnectionId(): string {
    return this.$route.params.id
  }

  @Watch('$route.params.id')
  private resetTopicFilter() {
    this.activeTopic = ''
    this.messageQueryVersion += 1
  }

  @Watch('record.subscriptions')
  private handleSubscriptionsChanged() {
    if (this.activeTopic && !this.record.subscriptions.some((sub) => sub.topic === this.activeTopic && !sub.disabled)) {
      this.clearTopicFilter()
    }
  }

  @Watch('record')
  private handleRecordChanged() {
    const id: string = this.$route.params.id
    this.titleName = this.record.name
    this.getConnectionValue(id)
    this.getMessages()
  }

  @Watch('inputHeight')
  private handleInputHeight(val: number) {
    const oldInputHeight = 155
    const oldMsgBottom = 160
    const offset = val - oldInputHeight
    this.msgBottom = oldMsgBottom + offset
    const timer = setTimeout(() => {
      this.setMessageListHeight()
      clearTimeout(timer)
    }, 500)
  }

  @Watch('titleName')
  private async checkTitleOverflow() {
    await this.$nextTick()
    const titleElement = this.$refs.title as HTMLElement
    if (titleElement?.scrollWidth > 200) {
      this.showTitleTooltip = true
    } else {
      this.showTitleTooltip = false
    }
  }

  private getConnectionValue(id: string) {
    const currentActiveConnection:
      | {
          id?: string
          client: MqttClient
        }
      | undefined = this.activeConnection[id]
    const $clientInfoVisible: boolean | undefined = this.clientInfoVisibles[id]
    if ($clientInfoVisible === undefined) {
      this.showClientInfo = true
    } else {
      this.showClientInfo = $clientInfoVisible
    }
    if (currentActiveConnection) {
      this.client = currentActiveConnection.client
      this.setClientsMessageListener()
    } else {
      this.client = {
        connected: false,
      }
    }
  }

  private handleCollapse(id: string) {
    this.showClientInfo = !this.showClientInfo
    this.changeShowClientInfo({
      id,
      showClientInfo: this.showClientInfo,
    })
  }

  private handleCommand(command: CommandType) {
    switch (command) {
      case 'disconnect':
        this.disconnect()
        break
      case 'deleteConnect':
        this.removeConnection()
        break
      case 'searchByTopic':
        this.handleSearchOpen()
        break
      default:
        break
    }
  }

  private handleEdit(id: string): boolean | void {
    if (this.client.connected || this.connectLoading) {
      return false
    }
    this.$router.push({
      path: `/recent_connections/${id}`,
      query: { oper: 'edit' },
    })
  }

  // Reapply all active filters together after every state transition.
  private async getMessages() {
    const version = ++this.messageQueryVersion
    this.messagesAddedNewItem = false
    let messages = this.record.messages.filter((message) => {
      const typeMatches = this.msgType === 'all' || message.out === (this.msgType === 'publish')
      return typeMatches && (!this.activeTopic || matchTopicMethod(this.activeTopic, message.topic))
    })
    if (this.searchVisible && this.searchTopic) {
      messages = (await matchSearch(messages, 'topic', this.searchTopic)) || []
    }
    if (version === this.messageQueryVersion) this.messages = _.cloneDeep(messages)
  }

  // Clear messages
  private handleMsgClear() {
    this.messages = []
    this.record.messages = []
    this.changeActiveConnection({
      id: this.$route.params.id,
      client: this.client,
      messages: this.messages,
    })
    updateConnection(this.record.id as string, this.record)
  }

  // Message type changed
  private handleMsgTypeChanged(type: MessageType) {
    this.msgType = type
    return this.getMessages()
  }

  // Search messages
  private async searchByTopic() {
    this.searchLoading = true
    try {
      await this.getMessages()
    } finally {
      this.searchLoading = false
    }
  }

  private clearTopicFilter() {
    this.activeTopic = ''
    return this.getMessages()
  }

  // Delete topic item
  private handleTopicDelete() {
    this.getMessages()
    this.scrollToBottom()
  }

  // Click topic item
  private handleTopicClick(sub: SubscriptionModel) {
    this.activeTopic = this.activeTopic === sub.topic ? '' : sub.topic
    return this.getMessages()
  }
  private handleSearchOpen() {
    this.searchVisible = true
    const $el = document.getElementById('searchTopic')
    this.$nextTick(() => {
      if ($el) {
        $el.focus()
      }
    })
  }
  private handleSearchClose() {
    this.searchVisible = false
    this.searchTopic = ''
    this.getMessages()
  }
  private cancel() {
    this.connectLoading = false
    this.client.end!(true)
    this.retryTimes = 0
  }
  private disconnect(): boolean | void {
    if (!this.client.connected || this.disconnectLoding) {
      return false
    }
    this.disconnectLoding = true
    this.client.end!(false, () => {
      this.disconnectLoding = false
      this.retryTimes = 0

      this.changeActiveConnection({
        id: this.curConnectionId,
        client: this.client,
        messages: this.record.messages,
      })
      this.$notify({
        title: this.$tc('connections.disconnected'),
        message: '',
        type: 'success',
        duration: 3000,
        offset: 30,
      })
      if (!this.showClientInfo) {
        this.setShowClientInfo(true)
      }
      this.$emit('reload')
    })
  }

  // Connect callback
  private onConnect() {
    this.connectLoading = false

    this.changeActiveConnection({
      id: this.$route.params.id,
      client: this.client,
      messages: this.record.messages,
    })
    this.$notify({
      title: this.$tc('connections.connected'),
      message: '',
      type: 'success',
      duration: 3000,
      offset: 30,
    })
    this.setShowClientInfo(false)
    this.$emit('reload', false, false, this.handleReSubTopics)
  }

  // Error callback
  private onError(error: Error) {
    const msgTitle = error.message || this.$tc('connections.connectFailed')
    this.client.end!(true)
    this.retryTimes = 0
    this.connectLoading = false
    this.$notify({
      title: msgTitle,
      message: '',
      type: 'error',
      duration: 3000,
      offset: 30,
    })
    this.$emit('reload')
  }

  // Reconnect callback
  private onReConnect() {
    this.isReconnect = true
    if (!this.record.reconnect) {
      this.client.end!(true)
      this.retryTimes = 0
      this.connectLoading = false
      this.$notify({
        title: this.$tc('connections.connectFailed'),
        message: '',
        type: 'error',
        duration: 3000,
        offset: 30,
      })
      this.$emit('reload')
    } else {
      if (this.retryTimes > this.maxReconnectTimes) {
        this.client.end!(true)
        this.retryTimes = 0
        this.connectLoading = false
      } else {
        this.retryTimes += 1
        this.connectLoading = true
        this.$notify({
          title: this.$tc('connections.reconnect'),
          message: '',
          type: 'warning',
          duration: 3000,
          offset: 30,
        })
      }
    }
  }

  // Close connection callback
  private onClose() {
    this.connectLoading = false
    this.isReconnect = false
  }

  // Emitted after receiving disconnect packet from broker. MQTT 5.0 feature.
  private onDisconnect(packet: IDisconnectPacket) {
    const reasonCode = packet.reasonCode!
    const reason = reasonCode === 0 ? 'Normal disconnection' : getErrorReason('5.0', reasonCode)
    this.$notify({
      title: this.$t('connections.onDisconnect', { reason, reasonCode }) as string,
      message: '',
      type: 'warning',
      duration: 3000,
      offset: 30,
    })
  }

  // Left undefined so Vue does not make it reactive: it changes on every message.
  private recentMsgTimes?: number[]

  /** Adds a live message and slides it in: sent from the right, received from the left. */
  private showNewMessage(message: MessageModel) {
    this.messages.push(message)
    const duration = 180
    const now = performance.now()
    const times = (this.recentMsgTimes = this.recentMsgTimes || [])
    times.push(now)
    if (times.length > 3) times.shift()
    // Two at once is a publish and its echo. A third one within the same animation is a burst.
    const isBurst = () => times.length > 2 && now - times[0] < duration
    // A hidden page would keep the animations and play them all when it is shown again.
    if (isBurst() || document.hidden || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    // The first message also mounts the scroller, which adds its rows some ticks later but before the next frame.
    requestAnimationFrame(() => {
      const list = (this.$refs.messagesDisplay as MessageList | undefined)?.$el
      const row = list?.querySelector(`[data-index="${message.id}"]`)
      if (!list || !row || isBurst()) return
      const needsScroll = row.getBoundingClientRect().bottom > list.getBoundingClientRect().bottom
      const from = `translateX(${message.out ? 12 : -12}px)`
      row.animate(
        { opacity: [0, 1], transform: [from, 'none'] },
        { duration, easing: 'ease-out', delay: needsScroll ? SCROLL_DELAY : 0, fill: 'backwards' },
      )
    })
  }

  private onMessageArrived(id: string) {
    return (topic: string, payload: Buffer, packet: IPublishPacket) => {
      const { qos, retain, properties } = packet
      if (this.decompressGzip) {
        try {
          payload = gunzipIfCompressed(payload)
        } catch (error) {
          this.$message.warning(`${this.$t('connections.receivedMsg')} ${error.toString()}`)
        }
      }
      const convertPayload = this.convertPayloadByType(payload, this.receivedMsgType, 'receive') as string
      const receivedMessage: MessageModel = {
        id: getMessageId(),
        out: false,
        createAt: time.getNowDate(),
        topic,
        payload: convertPayload,
        qos,
        retain,
        properties,
      }
      const connectionId = this.$route.params.id
      if (id === connectionId) {
        this.record.messages.push({ ...receivedMessage })
        this.messagesAddedNewItem = true
        updateConnectionMessage(connectionId, { ...receivedMessage })
        const isActiveTopicMessages = matchTopicMethod(this.activeTopic, topic)
        if (this.msgType !== 'publish' && !this.activeTopic) {
          this.showNewMessage(receivedMessage)
        } else if (this.activeTopic && isActiveTopicMessages && this.msgType !== 'publish') {
          this.showNewMessage(receivedMessage)
        }
      } else {
        updateConnectionMessage(id, { ...receivedMessage })
        this.unreadMessageIncrement({ id })
      }
      this.scrollToBottomThrottle()
    }
  }

  private async insertHistory(payload: HistoryMessagePayloadModel, header: HistoryMessageHeaderModel) {
    const willUpdatePayloadID: string | null = await hasMessagePayloadID(payload)
    const willUpdateHeaderID: string | null = await hasMessageHeaderID(header)

    willUpdatePayloadID
      ? await historyMessagePayloadService.updateCreateAt(willUpdatePayloadID)
      : await historyMessagePayloadService.create(payload)
    willUpdateHeaderID
      ? await historyMessageHeaderService.updateCreateAt(willUpdateHeaderID)
      : await historyMessageHeaderService.create(header)

    return { isNewPayload: !willUpdatePayloadID, isNewHeader: !willUpdateHeaderID }
  }

  private async sendMessage(
    message: MessageModel,
    type: PayloadType,
    afterSendCallback?: (isNewPayload: boolean) => void,
  ): Promise<void | boolean> {
    if (!this.client.connected) {
      this.$notify({
        title: this.$tc('connections.notConnect'),
        message: '',
        type: 'error',
        duration: 3000,
        offset: 30,
      })
      return false
    }

    const { id, topic, qos, payload, retain, properties } = message

    if (!topic && !properties?.topicAlias) {
      const msgPublish = this.$refs.msgPublish as MsgPublish
      if (msgPublish) {
        msgPublish.setTopicRequired()
      }
      this.$message.warning(this.$tc('connections.topicRequired'))
      return false
    }

    if (topic && (topic.includes('+') || topic.includes('#'))) {
      const msgPublish = this.$refs.msgPublish as MsgPublish
      if (msgPublish) {
        msgPublish.setTopicInvalid()
      }
      this.$message.warning(this.$tc('connections.topicCannotContain'))
      return false
    }

    let props: PushPropertiesModel | undefined = undefined
    if (properties && Object.entries(properties).filter(([_, v]) => v !== null && v !== undefined).length > 0) {
      const propRecords = Object.entries(properties).filter(([_, v]) => v !== null && v !== undefined)
      props = Object.fromEntries(propRecords)
      if (props.correlationData && typeof props.correlationData === 'string') {
        props.correlationData = Buffer.from(props.correlationData)
      }
      if (props.userProperties) {
        // For convert Vue object to normal JavaScript Object: https://github.com/vuejs/Discussion/issues/292
        props.userProperties = { ...props.userProperties }
      }
    }

    const $payload = this.convertPayloadByType(payload, type, 'publish')
    this.client.publish!(
      topic,
      $payload,
      { qos, retain, properties: props as IClientPublishOptions['properties'] },
      (error: Error) => {
        if (error) {
          const errorMsg = error.toString()
          this.$message.error(errorMsg)
          return false
        }
        const properties = this.record.mqttVersion === '5.0' ? props : undefined
        const publishMessage: MessageModel = {
          id,
          out: true,
          createAt: time.getNowDate(),
          topic,
          payload,
          qos,
          retain,
          properties,
        }
        const isActiveTopicMessages = matchTopicMethod(this.activeTopic, topic)
        this.record.messages.push({ ...publishMessage })
        updateConnectionMessage(this.record.id as string, { ...publishMessage })
        if (this.msgType !== 'received' && !this.activeTopic) {
          this.showNewMessage(publishMessage)
        } else if (this.activeTopic && isActiveTopicMessages && this.msgType !== 'received') {
          this.showNewMessage(publishMessage)
          this.messagesAddedNewItem = true
        }
        this.scrollToBottom()
      },
    )

    // insert message into local storage
    const { isNewPayload } = await this.insertHistory({ payload, payloadType: type }, { qos, topic, retain })

    afterSendCallback && afterSendCallback(isNewPayload)
  }

  // Scroll to page bottom
  private scrollToBottomThrottle = () => {
    this.scrollSubject.next()
  }

  private scrollToBottom() {
    if (this.autoScroll === false) {
      return
    }
    const timer = setTimeout(() => {
      const messagesDisplay = this.$refs.messagesDisplay as MessageList
      const messagesDisplayDOM = messagesDisplay.$el
      if (messagesDisplayDOM) {
        messagesDisplayDOM.scrollTo({
          top: messagesDisplayDOM.scrollHeight + 160,
          left: 0,
          behavior: 'smooth',
        })
      }
      clearTimeout(timer)
    }, SCROLL_DELAY)
  }

  private setShowClientInfo(show: boolean) {
    setTimeout(() => {
      this.showClientInfo = show
      this.changeShowClientInfo({
        id: this.record.id as string,
        showClientInfo: this.showClientInfo,
      })
    }, 500)
  }

  private convertPayloadByType(value: Buffer | string, type: PayloadType, way: 'publish' | 'receive'): Buffer | string {
    const validJSONType = (jsonValue: string, warnMessage: TranslateResult) => {
      try {
        return jsonParse(jsonValue)
      } catch (error) {
        this.$message.warning(`${warnMessage} ${error.toString()}`)
        return false
      }
    }
    const genPublishPayload = (publishType: PayloadType, publishValue: string) => {
      if (publishType === 'Base64' || publishType === 'Hex') {
        const $type = publishType.toLowerCase() as PayloadConvertType
        return Buffer.from(publishValue, $type)
      }
      if (publishType === 'JSON') {
        validJSONType(publishValue, this.$t('connections.publishMsg'))
      }
      return publishValue
    }
    const genReceivePayload = (receiveType: PayloadType, receiveValue: Buffer) => {
      if (receiveType === 'Base64' || receiveType === 'Hex') {
        const $type = receiveType.toLowerCase() as 'base64' | 'hex'
        return receiveValue.toString($type)
      }
      if (receiveType === 'JSON') {
        const jsonValue = validJSONType(receiveValue.toString(), this.$t('connections.receivedMsg'))
        if (jsonValue) {
          return jsonStringify(jsonValue, null, 2)
        }
      }
      return receiveValue.toString()
    }
    if (way === 'publish' && typeof value === 'string') {
      return genPublishPayload(type, value)
    } else if (way === 'receive' && typeof value !== 'string') {
      return genReceivePayload(type, value)
    }
    return value
  }

  // Re-subscribe topic
  private handleReSubTopics() {
    if (this.client.options) {
      const { resubscribe } = this.client.options
      const { subscriptions } = this.record
      const needResub = resubscribe && subscriptions.length
      if (needResub) {
        this.subListRef.resubscribe()
      }
    }
  }

  private created() {
    const { id } = this.$route.params
    this.getConnectionValue(id)
    this.autoScroll &&
      this.scrollSubject
        .asObservable()
        .pipe(throttleTime(this.autoScrollInterval * 1000))
        .subscribe(() => {
          this.scrollToBottom()
        })
  }

  private mounted() {
    this.topbarResizeObserver = new ResizeObserver(() => this.setMessageListHeight())
    this.topbarResizeObserver.observe(this.$refs.connectionTopbar as HTMLElement)

    this.setMessageListHeight()
    this.largeDesktop = document.body.clientWidth >= 1920 ? true : false
    window.onresize = () => {
      return (() => {
        this.screenWidth = document.body.clientWidth
        this.largeDesktop = this.screenWidth >= 1920 ? true : false
        this.setMessageListHeight()
      })()
    }
  }

  private setClientsMessageListener() {
    // Register connected clients message event listeners
    Object.keys(this.activeConnection).forEach((connectionID: string) => {
      const $connection: {
        id?: string
        client: MqttClient
      } = this.activeConnection[connectionID]
      const client: MqttClient = $connection.client
      let msgEventCount = 0
      if (client.listenerCount) {
        msgEventCount = client.listenerCount('message')
      }
      if (client.connected && client.on && msgEventCount === 0) {
        client.on('message', this.onMessageArrived(connectionID))
      }
      this.changeActiveConnection({
        id: connectionID,
        client,
        messages: this.messages,
      })
    })
  }

  private removeClinetsMessageListener() {
    // Remove connected clients message event listeners
    Object.keys(this.activeConnection).forEach((connectionID: string) => {
      const currentActiveConnection: {
        id?: string
        client: MqttClient
      } = this.activeConnection[connectionID]
      const client: MqttClient = currentActiveConnection.client
      if (client.removeAllListeners) {
        client.removeAllListeners('message')
      }
    })
  }

  private beforeDestroy() {
    this.topbarResizeObserver?.disconnect()
    // ipcRenderer.removeAllListeners('searchByTopic')
    this.removeClinetsMessageListener()
    this.scrollSubject.unsubscribe()
  }
}
</script>

<style lang="scss" scope>
@import '~@/assets/scss/variable.scss';
@import '~@/assets/scss/mixins.scss';

.connections-detail {
  .connections-topbar {
    border-bottom: 1px solid var(--color-border-default);
    .connections-info {
      background-color: var(--color-bg-normal);
      .topbar {
        border-bottom: 0px;
        -webkit-app-region: drag;
      }
      .connection-head {
        display: flex;
        align-items: center;
        h2.title-name {
          max-width: 200px;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
          margin-right: 12px;
          &.offline {
            color: var(--color-text-light);
          }
        }
        .icon-show-connections {
          font-size: 20px;
        }
        a.show-connections-button {
          color: var(--color-text-title);
          margin-right: 12px;
        }
        a.collapse-btn {
          font-size: 18px;
          float: right;
          margin-left: 12px;
          margin-top: -1px;
        }
        @include collapse-btn-transform(90deg, -90deg);
      }
      .connection-tail {
        i {
          font-size: 20px;
          color: var(--color-text-title);
          font-weight: 400;
        }
        .disconnect-btn {
          margin-right: 12px;
          i {
            color: var(--color-minor-red);
          }
        }
        .connect-loading,
        .edit-btn,
        .connect-btn,
        .new-window-btn,
        .clear-history-btn {
          margin-right: 12px;
        }
        .edit-btn {
          &.disabled {
            cursor: not-allowed;
            color: var(--color-text-light);
          }
        }
        .el-dropdown.connection-oper {
          a {
            width: 24px;
            display: inline-block;
            text-align: center;
            position: relative;
            top: -1px;
          }
        }
      }
      .connection-info {
        padding: 0 16px;
      }
    }
    .connections-search {
      padding: 13px 16px 13px 16px;
      height: auto;
      background-color: var(--color-bg-normal);
      &.topbar {
        border-bottom: 0px;
        min-height: 0px;
      }
      .icon-search,
      .el-icon-loading {
        line-height: 32px;
      }
      .el-icon-loading {
        margin-right: 10px;
      }
      .el-input {
        .el-input__inner {
          background: var(--color-bg-primary);
        }
        .search-btn {
          color: var(--color-text-default);
        }
      }
      .close-search {
        font-size: 18px;
        color: var(--color-text-default);
        margin-left: 10px;
      }
    }
    .icon-search {
      margin-right: 10px;
    }
  }

  .connections-detail-main {
    height: 100%;
    transition: all 0.5s;
    .connections-body {
      .filter-bar {
        padding: 6px 16px;
        background: var(--color-bg-normal);
        border-bottom: 1px solid var(--color-border-default);
        position: fixed;
        left: 397px;
        right: 0;
        z-index: 1;
        transition: all 0.4s;
        .subs-title {
          line-height: 32px;
          color: var(--color-text-title);
          position: absolute;
        }
        .subs-btn {
          position: relative;
          top: 2px;
          left: 3px;
          display: inline-block;
          transform: rotate(180deg);
          .icon-zhedie {
            display: inline-block;
            transform: rotate(180deg);
          }
        }
        .topic-filter {
          display: flex;
          flex: 1;
          min-width: 0;
          margin: 0 12px;
          .topic-filter-chip {
            display: inline-flex;
            align-items: center;
            max-width: 100%;
            height: 24px;
            padding: 0 2px 0 8px;
            border: 1px solid var(--color-border-default);
            border-radius: 12px;
            background: var(--color-bg-primary);
            color: var(--color-text-title);
            font-size: 12px;
          }
          .topic-filter-icon {
            flex-shrink: 0;
            width: 12px;
            height: 12px;
            margin-right: 6px;
            fill: none;
            stroke: var(--color-text-default);
            stroke-width: 1.5;
            stroke-linejoin: round;
          }
          .topic-filter-dot {
            flex-shrink: 0;
            width: 8px;
            height: 8px;
            margin-right: 6px;
            border-radius: 50%;
          }
          .topic-filter-value {
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
          }
          .clear-topic-filter {
            flex-shrink: 0;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            width: 18px;
            height: 18px;
            margin-left: 4px;
            padding: 0;
            border: 0;
            border-radius: 50%;
            background: transparent;
            color: inherit;
            cursor: pointer;
            &:hover,
            &:focus-visible {
              background: var(--color-border-default);
            }
          }
        }
        .message-type {
          @include flex-space-between;
          .received-type-select {
            width: 88px;
            margin-left: 276px;
            .el-input__inner {
              padding: 4px 10px;
            }
          }
          .icon-tip {
            position: absolute;
            left: 300px;
            font-size: 16px;
            color: var(--color-text-tips);
          }
        }
        @media (min-width: 1920px) {
          left: 517px;
          .message-type {
            .received-type-select {
              margin-left: 420px;
            }
            .icon-tip {
              left: 420px;
            }
          }
        }
      }
    }
    .connections-footer {
      transition: all 0.4s ease;
      position: fixed;
      width: inherit;
      bottom: 0;
      left: 0;
      right: 0;
    }
  }
}
.connection-oper-item.el-dropdown-menu {
  .iconfont,
  [class^='el-icon-'] {
    font-size: 18px;
    font-weight: 400;
  }
  .el-dropdown-menu__item {
    display: flex;
    align-items: center;
    .iconfont,
    [class^='el-icon-'] {
      margin-right: 8px;
    }
  }
  li.delete-item {
    display: block;
    color: var(--color-minor-red);
    &:hover {
      color: var(--color-minor-red);
      background: var(--color-light-red);
    }
  }
}
.el-popper li.delete-item {
  color: var(--color-minor-red);
  &:hover {
    color: var(--color-minor-red);
    background: var(--color-light-red);
  }
}
.el-select-group__title {
  padding-right: 20px;
  color: var(--color-text-light) !important;
  font-size: 13px;
  height: 34px;
  border-bottom: 1px solid var(--color-border-default);
}
</style>
