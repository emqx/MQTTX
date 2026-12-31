<template>
  <div class="connections-detail">
    <div
      ref="connectionTopbar"
      class="connections-topbar right-topbar"
      :style="{
        left: leftValue,
      }"
    >
      <div class="connections-info">
        <div class="topbar">
          <div class="connection-head">
            <el-tooltip
              placement="bottom"
              :effect="theme !== 'light' ? 'light' : 'dark'"
              :open-delay="500"
              :content="$t('connections.showConnections')"
            >
              <a
                v-if="!showConnectionList"
                href="javascript:;"
                class="show-connections-button"
                @click="
                  toggleShowConnectionList({
                    showConnectionList: true,
                  })
                "
              >
                <i class="iconfont icon-show-connections"></i>
              </a>
            </el-tooltip>
            <el-tooltip
              v-if="showConnectionList"
              :disabled="!showTitleTooltip"
              :effect="theme !== 'light' ? 'light' : 'dark'"
              :content="titleName"
              :open-delay="500"
              placement="top"
            >
              <h2 ref="title" :class="[{ offline: !clientConnected }, 'title-name']">
                {{ titleName }}
              </h2>
            </el-tooltip>
            <ConnectionSelect v-else size="mini" width="180px" @change="handleConnectionSelect" />
            <a
              href="javascript:;"
              :class="['collapse-btn', showClientInfo ? 'top' : 'bottom']"
              @click="handleCollapse($route.params.id)"
            >
              <i class="iconfont icon-collapse"></i>
            </a>
            <transition name="el-fade-in">
              <el-popover
                v-if="clientConnected"
                :title="$t('connections.messageCount')"
                popper-class="message-popover"
                placement="right"
                trigger="hover"
              >
                <div class="popover-item">
                  <label>{{ $t('connections.received') }}:</label>
                  <span>{{ messagesCount.received }}</span>
                </div>
                <div class="popover-item">
                  <label>{{ $t('connections.published') }}:</label>
                  <span>{{ messagesCount.publish }}</span>
                </div>
                <el-badge slot="reference" :value="messagesCount.count" class="connection-message-count" type="primary">
                </el-badge>
              </el-popover>
            </transition>
            <ResponseInformation :key="curConnectionId" :response-information="responseInformation" />
          </div>
          <div class="connection-tail">
            <el-tooltip
              v-if="enableAgent"
              placement="bottom"
              :effect="theme !== 'light' ? 'light' : 'dark'"
              :open-delay="500"
              content="MQTTX Agent"
            >
              <a href="javascript:;" class="agent-btn" @click="toggleAgent">
                <agent-icon />
                <span>MQTTX Agent</span>
              </a>
            </el-tooltip>
            <transition name="el-fade-in">
              <template v-if="!showClientInfo && clientConnected">
                <el-tooltip
                  v-if="sendTimeId"
                  placement="bottom"
                  :effect="theme !== 'light' ? 'light' : 'dark'"
                  :open-delay="500"
                  :content="$t('connections.clearIntervalBtn')"
                >
                  <a class="stop-interval-btn" href="javascript:;" @click="stopTimedSend">
                    <i class="iconfont icon-stop-timing"></i>
                  </a>
                </el-tooltip>
                <el-tooltip
                  v-else
                  placement="bottom"
                  :effect="theme !== 'light' ? 'light' : 'dark'"
                  :open-delay="500"
                  :content="$t('connections.disconnectedBtn')"
                >
                  <a class="disconnect-btn" href="javascript:;" @click="disconnect">
                    <i v-if="!disconnectLoding" class="el-icon-switch-button"></i>
                    <i v-else class="el-icon-loading"></i>
                  </a>
                </el-tooltip>
              </template>
              <el-tooltip
                v-if="!showClientInfo && !clientConnected"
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
              v-if="scriptOption !== null"
              placement="bottom"
              :effect="theme !== 'light' ? 'light' : 'dark'"
              :open-delay="500"
              :content="$t('script.removeScript')"
            >
              <a class="remove-script-btn" href="javascript:;" @click="removeScript">
                <i class="iconfont icon-stop-script"></i>
              </a>
            </el-tooltip>
            <template v-if="!isNewWindow">
              <el-tooltip
                placement="bottom"
                :effect="theme !== 'light' ? 'light' : 'dark'"
                :open-delay="500"
                :content="$t('common.config')"
              >
                <a
                  :class="['edit-btn', { disabled: clientConnected || connectLoading }]"
                  href="javascript:;"
                  @click="handleEdit($route.params.id)"
                >
                  <i class="iconfont icon-edit"></i>
                </a>
              </el-tooltip>
              <el-tooltip
                placement="bottom"
                :effect="theme !== 'light' ? 'light' : 'dark'"
                :open-delay="500"
                :content="$t('connections.clearHistory')"
              >
                <a class="clear-history-btn" href="javascript:;" @click="handleMsgClear">
                  <i class="iconfont icon-clear-history"></i>
                </a>
              </el-tooltip>
              <el-dropdown class="connection-oper" trigger="click" @command="handleCommand">
                <a href="javascript:;" class="row-action-trigger">
                  <i class="iconfont icon-more"></i>
                </a>
                <el-dropdown-menu class="connection-oper-item" slot="dropdown">
                  <el-dropdown-item command="searchContent">
                    <i class="iconfont icon-search"></i>{{ $t('connections.searchContent') }}
                  </el-dropdown-item>
                  <el-dropdown-item
                    command="useScript"
                    :disabled="!clientConnected || batchPublishing"
                    :title="batchPublishing ? $t('connections.batchProcessingDisabled') : ''"
                  >
                    <i class="iconfont icon-use-script"></i>{{ $t('script.useScript') }}
                  </el-dropdown-item>
                  <el-dropdown-item command="newWindow">
                    <i class="iconfont icon-new-window"></i>{{ $t('common.newWindow') }}
                  </el-dropdown-item>
                  <el-dropdown-item command="exportData">
                    <i class="iconfont icon-export-data"></i>{{ $t('connections.exportData') }}
                  </el-dropdown-item>
                  <el-dropdown-item command="importData">
                    <i class="iconfont icon-import-data"></i>{{ $t('connections.importData') }}
                  </el-dropdown-item>
                  <el-dropdown-item command="syncToTopicTree">
                    <i class="iconfont icon-tree-view"></i>{{ $t('connections.syncToTopicTree') }}
                  </el-dropdown-item>
                  <el-dropdown-item command="trafficMonitor" :disabled="!clientConnected">
                    <i class="iconfont icon-bytes-statistics"></i>{{ $t('viewer.trafficMonitor') }}
                  </el-dropdown-item>
                  <el-dropdown-item command="disconnect" :disabled="!clientConnected">
                    <i class="el-icon-switch-button"></i
                    ><span class="label-gap">{{ $t('connections.disconnect') }}</span>
                  </el-dropdown-item>
                  <el-dropdown-item class="delete-item" command="deleteConnect" divided>
                    <i class="iconfont icon-delete"></i>{{ $t('connections.deleteConnect') }}
                  </el-dropdown-item>
                </el-dropdown-menu>
              </el-dropdown>
            </template>
          </div>
        </div>
        <el-collapse-transition>
          <ConnectionInfo
            v-show="showClientInfo"
            class="connection-info"
            :connection="record"
            :titleName="titleName"
            :client-connected="clientConnected"
            :batch-negotiation="batchNegotiation"
            :maximum-packet-size="brokerMaximumPacketSize"
            :btn-loading="connectLoading"
            @handleConnect="connect"
            @handleDisconnect="disconnect"
            @handleCancel="cancel"
          />
        </el-collapse-transition>
      </div>
      <transition name="el-zoom-in-top">
        <div v-show="searchVisible" class="connections-search">
          <el-input
            id="searchTopic"
            v-model="searchParams.topic"
            size="small"
            :placeholder="$t('connections.inputTopic')"
            @keyup.enter.native="searchContent"
            @keyup.esc.native="handleSearchClose"
          >
          </el-input>
          <el-input
            v-model="searchParams.payload"
            size="small"
            :placeholder="$t('connections.inputMsgContent')"
            @keyup.enter.native="searchContent"
            @keyup.esc.native="handleSearchClose"
            class="content-search"
          >
          </el-input>
          <a href="javascript:;" class="search-btn" @click="searchContent">
            <i v-if="!searchLoading" class="iconfont icon-search"></i>
            <i v-else class="el-icon-loading"></i>
          </a>
          <a href="javascript:;" class="close-search" @click="handleSearchClose">
            <i class="el-icon-circle-close"></i>
          </a>
        </div>
      </transition>
    </div>
    <div
      class="connections-detail-main"
      :style="{
        paddingTop: msgTopValue,
        paddingBottom: `${msgBottom}px`,
        marginLeft: detailLeftValue,
      }"
    >
      <div class="connections-body">
        <div ref="filterBar" class="filter-bar" :style="{ top: bodyTopValue, left: detailLeftValue }">
          <div class="message-type">
            <el-select
              class="received-type-select"
              size="mini"
              v-model="receivedMsgType"
              @change="handleReceivedMsgTypeChange"
            >
              <el-option-group :label="$t('connections.receivedPayloadDecodedBy')">
                <el-option
                  v-for="type in ['Plaintext', 'JSON', 'Base64', 'Hex', 'CBOR', 'MsgPack']"
                  :key="type"
                  :value="type"
                >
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
                  <span class="topic-filter-value ellipsis">{{ activeTopic }}</span>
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
          :record="record"
          :activeTopic="activeTopic"
          :top="bodyTopValue"
          @onClickTopic="handleTopicClick"
          @onSubError="handleSubTopicError"
          @onSubRejected="handleSubRejected"
        />
        <MessageList
          ref="msgList"
          :key="$route.params.id"
          :subscriptions="record.subscriptions"
          :messages="recordMsgs.list"
          :height="messageListHeight"
          :marginTop="messageListMarginTop"
          :searchParams="searchParams"
          @showContextMenu="handleContextMenu"
          @loadMoreMsg="loadMoreMessages"
          @hideNewMsgsTip="hideNewMsgsTip"
          @scroll.native.passive="isScrollBottom"
        />
        <MsgTip :count="newMsgsCount" @loadNewMsg="loadNewMsg" />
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

      <div ref="connectionFooter" class="connections-footer" :style="{ marginLeft: detailLeftValue }">
        <ResizeHeight v-model="inputHeight" />
        <MsgPublish
          :mqtt5PropsEnable="publishMqttVersion === '5.0'"
          :mqtt-version="publishMqttVersion"
          :batch-processing-active="batchProcessingActive"
          :batch-negotiation-rejected="batchNegotiationRejected"
          :maximum-packet-size="brokerMaximumPacketSize"
          @batchChange="batchPublishing = $event"
          ref="msgPublish"
          :editor-height="inputHeight - 75"
          :style="{ height: `${inputHeight}px` }"
          :disabled="sendTimeId !== null"
          :clientConnected="clientConnected"
          :sendTimeId="sendTimeId"
          @focus="loadMessages"
          @handleSend="throttleSendMessage"
          @handleSendTimedMessage="handleCommand('timedMessage')"
        />
      </div>
    </div>
    <ExportData :visible.sync="showExportData" :connection="record" />
    <ImportData :visible.sync="showImportData" />
    <TimedMessage ref="timedMessage" :visible.sync="showTimedMessage" @setTimerSuccess="setTimerSuccess" />
    <UseScript ref="useScript" :visible.sync="showUseScript" @setScript="handleSetScript" />
    <SyncTopicTreeDialog
      :visible.sync="showSyncTopicTreeDialog"
      :auto-sync="true"
      :sync-connection-id="curConnectionId"
      @success="handleSyncTopicTreeSuccess"
    />
  </div>
</template>

<script lang="ts">
import { Component, Vue, Prop, Watch } from 'vue-property-decorator'
import { Getter, Action } from 'vuex-class'
import { ipcRenderer } from 'electron'
import { MqttClient, IConnackPacket, IPublishPacket, IClientPublishOptions, IDisconnectPacket, Packet } from 'mqtt'
import _ from 'lodash'
import { Subject, Subscription, fromEvent, merge, timer } from 'rxjs'
import { Logger } from 'log4js'
import { bufferTime, bufferWhen, map, filter, takeUntil, shareReplay, distinctUntilChanged } from 'rxjs/operators'

import time from '@/utils/time'
import matchMultipleSearch from '@/utils/matchMultipleSearch'
import { matchTopicMethod } from '@/utils/topicMatch'
import { createClient, ignoreQoS0Message } from '@/utils/mqttUtils'
import { onWebSocketRefused } from '@/utils/webSocketErrors'
import { setPublishMQTT5Properties } from '@/utils/mqtt5Properties'
import {
  bindMessagePipeline,
  flushReceivedMessages,
  receiveWrites,
  tearDownMessagePipeline,
} from '@/utils/connectionMessagePipeline'
import { decodePayloadByType, encodePayloadByType } from '@/utils/payloadEncoder'
import { createMessageScroll } from '@/utils/messageScroll'
import { decodeBatch, encodeBatchPayload, validateBatchSelection } from '@/utils/batchPublishing'
import { batchPublishLimit, createBatchSessionGuard, publishQos1Batch } from '@/utils/batchSession'
import {
  batchHexPreview,
  storeBatchItems,
  prepareBatchPublish,
  formatBatchPublishError,
  BatchInput,
  inspectBatchLines,
  BATCH_SUMMARY_ITEMS,
  getBatchNegotiationStatus,
} from '@/utils/batchPayload'
import type { BatchStorageMode } from '@/utils/data'

import MessageList from '@/components/MessageList.vue'
import MsgPublish from '@/components/MsgPublish.vue'
import SubscriptionsList from '@/components/SubscriptionsList.vue'
import {
  connectionBridge,
  connectionErrorSummary,
  ConnectionView,
  OpenedConnection,
} from '@/utils/ai/agent/connectionBridge'
import ResizeHeight from '@/components/ResizeHeight.vue'
import ConnectionInfo from './ConnectionInfo.vue'
import ResponseInformation from './ResponseInformation.vue'
import Contextmenu from '@/components/Contextmenu.vue'
import ExportData from '@/components/ExportData.vue'
import ImportData from '@/components/ImportData.vue'
import TimedMessage from '@/components/TimedMessage.vue'
import UseScript from '@/components/UseScript.vue'
import MsgTypeTabs from '@/components/MsgTypeTabs.vue'
import MsgTip from '@/components/MsgTip.vue'
import type AgentPanel from '@/components/agent/AgentPanel.vue'
import AgentIcon from '@/components/agent/AgentIcon.vue'

import sandbox from '@/utils/sandbox'
import { hasMessagePayloadID, hasMessageHeaderID, compareMessageOrder } from '@/utils/historyRecordUtils'
import useServices from '@/database/useServices'
import { getOrderedMessageId, getSubscriptionId } from '@/utils/idGenerator'
import getContextmenuPosition from '@/utils/getContextmenuPosition'
import { deserializeBufferToProtobuf, printObjectAsString, serializeProtobufToBuffer } from '@/utils/protobuf'
import { jsonStringify } from '@/utils/jsonUtils'
import { LeftValues, BodyTopValues, MsgTopValues, DetailLeftValues } from '@/utils/styles'
import getErrorReason from '@/utils/mqttErrorReason'
import { subscribeTopics } from '@/utils/subscriptionUtils'
import { isLargeData } from '@/utils/data'
import { gunzipIfCompressed } from '@/utils/gzip'
import { serializeAvroToBuffer, deserializeBufferToAvro } from '@/utils/avro'
import { globalEventBus } from '@/utils/globalEventBus'
import { AGENT_DATA_CHANGED, AgentDataChangedPayload } from '@/utils/ai/agent/agentEvents'
import SyncTopicTreeDialog from '@/widgets/SyncTopicTreeDialog.vue'
import ConnectionSelect from '@/components/ConnectionSelect.vue'
import {
  MAX_MESSAGES_COUNT,
  SCROLL_BOTTOM_THRESHOLD,
  SCROLL_HEIGHT_COMPENSATION,
  MESSAGE_RATE_THRESHOLD,
  MESSAGES_BUFFER_TIME,
  mqttVersionDict,
} from '@/utils/constant'

/** Keep handshake diagnostics without logging credentials, authentication data or the will payload. */
const packetForLog = (packet: Packet) =>
  ['connect', 'connack', 'auth', 'disconnect'].includes(packet.cmd)
    ? _.pick(packet, ['cmd', 'protocolVersion', 'clean', 'keepalive', 'sessionPresent', 'returnCode', 'reasonCode'])
    : packet

interface PublishOptions {
  /** The lines of a batch, when they are already inspected */
  batchInput?: BatchInput
  /** The index that a publish script gets when no running timer counts the message */
  timedIndex?: number
  /** The interval that the message stops when it fails, null before it starts. Asked only then */
  timerId?: () => number | null
  /** Asked right before sending, because the publish can be stopped while the history is saved */
  cancelled?: () => boolean
  /** Called with the answer of the broker, or with the reason why nothing was sent */
  onResult?: (error?: Error) => void
}

const NO_CLIENT: Partial<MqttClient> = Object.freeze({ connected: false, options: {} as MqttClient['options'] })

type CommandType =
  | 'searchContent'
  | 'disconnect'
  | 'deleteConnect'
  | 'exportData'
  | 'importData'
  | 'timedMessage'
  | 'syncToTopicTree'
  | 'trafficMonitor'
  | 'useScript'
  | 'newWindow'

const retryableSocketErrors = [
  'ECONNREFUSED',
  'ECONNRESET',
  'EADDRINUSE',
  'ENOTFOUND',
  'ETIMEDOUT',
  'EPIPE',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EAI_AGAIN',
  'ECONNABORTED',
  'ENETDOWN',
  'EHOSTDOWN',
]

@Component({
  components: {
    AgentIcon,
    ConnectionInfo,
    ResponseInformation,
    MsgPublish,
    SubscriptionsList,
    ResizeHeight,
    Contextmenu,
    ExportData,
    ImportData,
    TimedMessage,
    MessageList,
    UseScript,
    MsgTypeTabs,
    MsgTip,
    SyncTopicTreeDialog,
    ConnectionSelect,
  },
})
export default class ConnectionsDetail extends Vue {
  @Prop({ required: true }) public record!: ConnectionModel

  @Action('CHANGE_ACTIVE_CONNECTION') private changeActiveConnection!: (payload: Client) => void
  @Action('REMOVE_ACTIVE_CONNECTION') private removeActiveConnection!: (payload: { readonly id: string }) => void
  @Action('SHOW_CLIENT_INFO') private changeShowClientInfo!: (payload: ClientInfo) => void
  @Action('UNREAD_MESSAGE_COUNT_INCREMENT') private unreadMessageIncrement!: (payload: UnreadMessage) => void
  @Action('SET_SCRIPT') private setScript!: (payload: { currentScript: ScriptState | null }) => void
  @Action('TOGGLE_SHOW_CONNECTION_LIST') private toggleShowConnectionList!: (payload: {
    showConnectionList: boolean
  }) => void

  @Getter('activeConnection') private activeConnection!: ActiveConnection
  @Getter('maxReconnectTimes') private maxReconnectTimes!: number
  @Getter('currentTheme') private theme!: Theme
  @Getter('showClientInfo') private clientInfoVisibles!: { [id: string]: boolean }
  @Getter('currentScript') private scriptOption!: ScriptState | null
  @Getter('enableAgent') private enableAgent!: boolean
  @Getter('showConnectionList') private showConnectionList!: boolean
  @Getter('maxPayloadDisplaySize') private maxPayloadDisplaySize!: number
  @Getter('decompressGzip') private decompressGzip!: boolean
  @Getter('batchPublishEnabled') private batchPublishEnabled!: boolean
  @Getter('batchMaxItems') private batchMaxItems!: number
  @Getter('batchMaxBytes') private batchMaxBytes!: number
  @Getter('batchStorageMode') private batchStorageMode!: BatchStorageMode

  private batchPublishing = false
  private messageErrorToastAt = new Map<string, number>()

  get batchProcessingActive(): boolean {
    return Boolean(
      this.scriptOption &&
        ['all', 'publish'].includes(this.scriptOption.apply) &&
        (this.scriptOption.function || this.scriptOption.schema),
    )
  }

  /**
   * Notice: when we jump order by `other page` -> `creation page` -> `connection page`,
   * MsgPublish/editor twice which is not we expected, it should be init only once.
   * `other page` -> `creation page` the MsgPublish/editor will init, `creation page` -> `connection page` init editor again.
   * So when route jump order by `other page` -> `creation page`, we need to operate editor creation and destroy manually by listening on route.
   * relative PR: https://github.com/emqx/MQTTX/pull/518 https://github.com/emqx/MQTTX/pull/446
   */
  @Watch('$route.path', { immediate: true, deep: true })
  private handleIdChanged(to: string, from: string) {
    // Stop reconnection attempts if the page changes, as reconnection only works on the current connection page
    this.forceStopToReconnect()
    // When route jump order by `other page` -> `creation page`
    if (!from && to && to === '/recent_connections/0') {
      // Destroy the MsgPublish/editor
      setTimeout(() => {
        const msgPublishRef: MsgPublish = this.$refs.msgPublish as MsgPublish
        msgPublishRef.editorDestory()
      }, 100)
    }
  }

  private showClientInfo = true
  private showExportData = false
  private showImportData = false
  private showTimedMessage = false
  private showUseScript = false
  private showTitleTooltip = false
  private showSyncTopicTreeDialog = false

  /** The IDs of the connections that are connecting or reconnecting, also while another one is shown */
  private connecting: Record<string, boolean> = {}
  private connectionView: ConnectionView | null = null
  private disconnectLoding = false
  private searchVisible = false
  private searchLoading = false

  private sendFrequency: number | undefined = undefined
  private sendTimeId: number | null = null
  private sendTimedMessageCount = 0
  /** Changes when a timed publish starts or stops, so one that still waits for its first message knows it is outdated */
  private timedStartId = 0
  private receivedMsgType: PayloadType = this.getReceivedMsgType()
  private msgType: MessageType = 'all'

  /** The clients that are not in the store yet, because they never connected. Frozen, so Vue does not observe them */
  private pendingClients: Readonly<Record<string, MqttClient | undefined>> = Object.freeze({})

  private setPendingClient(id: string, client?: MqttClient) {
    this.pendingClients = Object.freeze({ ...this.pendingClients, [id]: client })
  }

  private clientOf(id?: string): Partial<MqttClient> {
    return (id && (this.pendingClients[id] ?? this.activeConnection[id]?.client)) || NO_CLIENT
  }

  /** The client of the connection in `record`. It follows the record and not the route, which changes first */
  get client(): Partial<MqttClient> {
    return this.clientOf(this.record.id)
  }

  private setConnecting(id: string | undefined, connecting: boolean) {
    if (id) this.connecting = { ...this.connecting, [id]: connecting }
  }

  private isConnecting(id?: string): boolean {
    return Boolean(id && this.connecting[id])
  }

  get connectLoading(): boolean {
    return this.isConnecting(this.record.id)
  }

  get clientConnected(): boolean {
    return this.activeConnection[this.curConnectionId]?.connected === true
  }
  private recordMsgs: MessagePaginationModel = {
    total: 0,
    publishedTotal: 0,
    receivedTotal: 0,
    limit: 20,
    page: 1,
    list: [],
  }
  private moreMsgBefore = true
  private moreMsgAfter = true
  private newMsgsCount = 0
  private searchParams = {
    topic: '',
    payload: '',
  }

  private inputHeight = 180
  private msgBottom = 166
  private messageListHeight = 284
  private messageListMarginTop = 19

  private activeTopic = ''
  private messageQueryVersion = 0
  private connectionTopbarHeight = 0
  private topbarResizeObserver: ResizeObserver | null = null
  private showContextmenu = false
  private selectedMessage: MessageModel | null = null
  private contextmenuConfig: ContextmenuModel = {
    top: 0,
    left: 0,
  }

  get titleName() {
    return this.record.name
  }

  get responseInformation(): string {
    const connection = this.activeConnection[this.curConnectionId]
    if (connection?.connected === false || !this.client.connected || this.record.mqttVersion !== '5.0') return ''
    return connection?.responseInformation || ''
  }

  /** The Agent can save another version while the connection stays open with the old one */
  get publishMqttVersion(): string {
    const { protocolVersion } = this.client.options ?? {}
    const open = this.clientConnected && _.findKey(mqttVersionDict, (version) => version === protocolVersion)
    return open || this.record.mqttVersion
  }

  get brokerMaximumPacketSize() {
    const connection = this.activeConnection[this.curConnectionId]
    return connection?.connected !== false && this.client.connected ? connection?.maximumPacketSize : undefined
  }

  get batchNegotiation(): string {
    const connection = this.activeConnection[this.curConnectionId]
    return getBatchNegotiationStatus(this.record.mqttVersion, connection?.batchRequested, connection?.batchSelected)
  }

  get batchNegotiationRejected(): boolean {
    const connection = this.activeConnection[this.curConnectionId]
    return Boolean(connection?.batchRequested && !connection.batchSelected)
  }

  get bodyTopValue(): string {
    if (this.connectionTopbarHeight) return `${this.connectionTopbarHeight}px`
    return this.showClientInfo ? BodyTopValues.Open : BodyTopValues.Close
  }

  get msgTopValue(): string {
    if (this.connectionTopbarHeight) return `${this.connectionTopbarHeight + 32}px`
    return this.showClientInfo ? MsgTopValues.Open : MsgTopValues.Close
  }

  // Only the dot carries the subscription color: a fully tinted chip in red/orange reads as an error.
  get topicFilterColor(): string {
    return this.record.subscriptions.find((sub) => sub.topic === this.activeTopic)?.color ?? ''
  }

  get leftValue(): string {
    return this.showConnectionList ? LeftValues.Show : LeftValues.Hide
  }

  get detailLeftValue(): string {
    return this.showConnectionList ? DetailLeftValues.Show : DetailLeftValues.Hide
  }

  get isNewWindow(): boolean {
    return this.$route.name === 'newWindow'
  }

  get messagesCount(): {
    count: number
    received: number
    publish: number
  } {
    const count = this.recordMsgs.total
    const received = this.recordMsgs.receivedTotal
    const publish = this.recordMsgs.publishedTotal
    return {
      count,
      received,
      publish,
    }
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
  private async handleRecordChanged() {
    this.getConnectionValue(this.curConnectionId)
    this.loadMessages()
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

  private checkScriptOption(optionName: 'function' | 'schema', optionMethod: 'received' | 'publish') {
    const applyOption: any = this.scriptOption?.apply
    const optionNameExists = Boolean(this.scriptOption?.[optionName]?.name)

    return this.scriptOption && ['all', optionMethod].includes(applyOption) && optionNameExists
  }

  private updateMeta(message: MessageModel, optionName: 'function' | 'schema', optionMethod: 'received' | 'publish') {
    if (this.checkScriptOption(optionName, optionMethod)) {
      const metaObj = JSON.parse(message.meta || '{}')
      metaObj[`${optionName}Name`] = this.scriptOption?.[optionName]?.name
      message.meta = JSON.stringify(metaObj)
    }
  }

  private updateMetaMsgType(message: MessageModel, msgType: PayloadType) {
    const metaObj = JSON.parse(message.meta || '{}')
    metaObj['msgType'] = msgType
    message.meta = JSON.stringify(metaObj)
  }

  private updateMetaError(message: MessageModel, error: string) {
    const metaObj = JSON.parse(message.meta || '{}')
    metaObj['msgError'] = error
    message.meta = JSON.stringify(metaObj)
  }

  private updateMetaBigData(message: MessageModel) {
    const metaObj = JSON.parse(message.meta || '{}')
    metaObj['isLargeData'] = true
    message.meta = JSON.stringify(metaObj)
  }

  // Connect
  public async connect(): Promise<boolean | void> {
    if (this.client.connected || this.connectLoading) {
      return false
    }
    const { record } = this
    const { id, name, host, protocol, port, path, clientId } = record
    this.setConnecting(id, true)
    try {
      // A manual connection supersedes the old client's scheduled automatic retry.
      if (this.client.reconnecting && !this.client.disconnecting) {
        tearDownMessagePipeline(this.client)
        this.client.end?.(true)
      }
      const { curConnectClient } = await createClient(record)
      if (id) {
        const connection: OpenedConnection = { client: curConnectClient, record }
        this.setPendingClient(id, curConnectClient)
        createBatchSessionGuard(
          curConnectClient,
          () => this.$tc('connections.batchDeliveryUnknown'),
          () => {
            this.setConnecting(id, false)
            this.$message.error(this.$tc('connections.batchResumeRejected'))
          },
        )
        for (const event of ['connect', 'close', 'offline', 'reconnect'] as const) {
          curConnectClient.on(event, () => {
            if (this.activeConnection[id]?.client !== curConnectClient) return
            if (event === 'connect' && curConnectClient.disconnecting) return
            this.changeActiveConnection({ id, client: curConnectClient, connected: event === 'connect' })
          })
        }
        this.$log.info(`Assigned ID ${id} to MQTTX client`)
        curConnectClient.on('connect', (conBack) => this.onConnect(conBack, connection))
        // The store has it now, or it was given up
        for (const event of ['connect', 'end'] as const) {
          curConnectClient.once(event, () => {
            if (this.pendingClients[id] === curConnectClient) this.setPendingClient(id)
          })
        }
        curConnectClient.on('error', (error) => {
          // A rejected batch resume is already closing this transport.
          if (!curConnectClient.disconnecting) this.onError(error, connection)
        })
        onWebSocketRefused(curConnectClient, (reason) => this.onWebSocketRefused(reason, connection))
        let attempts = 0
        curConnectClient.on('reconnect', () => this.onReConnect(++attempts, connection))
        curConnectClient.on('disconnect', (packet) => this.onDisconnect(packet, connection))
        curConnectClient.on('offline', () => this.onOffline(connection))
        curConnectClient.on('close', () => {
          this.$log.info(`Connection for ${name}@${host} closed, MQTT.js onClose trigger`)
        })
        this.onMessageArrived(curConnectClient as MqttClient, id)
        // Debug MQTT Packet Log
        curConnectClient.on('packetsend', (packet) => this.onPacketSent(packet, name))
        curConnectClient.on('packetreceive', (packet) => {
          this.onPacketReceived(packet, { host, name, clientId, id, protocol, port, path })
        })
      }

      const protocolLogMap: ProtocolMap = {
        mqtt: 'MQTT/TCP connection',
        mqtts: 'MQTT/SSL connection',
        ws: 'MQTT/WS connection',
        wss: 'MQTT/WSS connection',
      }
      const curOptionsProtocol: Protocol = (curConnectClient as MqttClient).options.protocol as Protocol
      this.$log.info(`Client ${name} connected using ${protocolLogMap[curOptionsProtocol]} at ${host}:${port}`)
    } catch (error) {
      const err = error as Error
      this.setConnecting(id, false)
      this.notifyMsgWithAgent(err.toString(), { prompt: connectionErrorSummary(err), connection: record })
    }
  }

  // Delete connection
  public removeConnection(currentConnection?: ConnectionModel) {
    const target = currentConnection ?? this.record
    const confirmDelete: string = this.$t('common.confirmDelete', { name: target.name }) as string
    this.$confirm(confirmDelete, this.$tc('common.warning'), {
      type: 'warning',
    })
      .then(async () => {
        await this.deleteConnection(target)
      })
      .catch((error) => {
        this.$log.error(error.toString())
      })
  }

  // Delete a connection without asking for confirmation, used by the agent
  public async deleteConnection(connection: ConnectionModel): Promise<void> {
    const { id } = connection
    if (!id) return
    const client = this.activeConnection[id]?.client
    const { connectionService, topicNodeService } = useServices()
    const res = await Promise.all([topicNodeService.deleteTopicNodesForConnection(id), connectionService.delete(id)])
    const [, deleted] = res
    if (deleted) {
      // The client is gone from the app, so its message pipeline must not keep saving messages
      if (client) tearDownMessagePipeline(client)
      this.$emit('delete')
      this.$message.success(this.$tc('common.deleteSuccess'))
      if (deleted.id) {
        this.removeActiveConnection({ id: deleted.id })
        this.$log.info(
          `Successfully removed MQTTX connection ${deleted.name}@${deleted.host} with clientID ${deleted.clientId}`,
        )
      }
    }
  }

  /** Stops the timed publish and one that still waits for its first message */
  public stopTimedSend() {
    this.timedStartId += 1
    this.clearTimedSend()
  }

  // Clean interval
  private clearTimedSend() {
    const timedMessageRef: TimedMessage = this.$refs.timedMessage as TimedMessage
    timedMessageRef['record'] = {
      sendFrequency: undefined,
    }
    this.sendFrequency = undefined
    this.sendTimedMessageCount = 0
    if (this.sendTimeId) {
      window.clearInterval(this.sendTimeId)
      this.sendTimeId = null
      this.$message.success(this.$tc('connections.stopTimedMessage'))
      this.$log.info(`Timed messages sending stopped for ${this.record.name}@${this.record.host}`)
    }
  }

  // Set messages list height
  public setMessageListHeight() {
    const connectionFooter: HTMLElement = this.$refs.connectionFooter as HTMLElement
    const connectionTopbar: HTMLElement = this.$refs.connectionTopbar as HTMLElement
    const filterBar: HTMLElement = this.$refs.filterBar as HTMLElement
    this.connectionTopbarHeight = connectionTopbar.offsetHeight
    const filterBarOffsetHeight = filterBar.offsetHeight

    this.messageListMarginTop = filterBarOffsetHeight > 56 ? filterBarOffsetHeight - 37 : 19
    try {
      this.messageListHeight =
        document.body.offsetHeight -
        connectionTopbar.offsetHeight -
        connectionFooter.offsetHeight -
        filterBarOffsetHeight -
        8
    } catch (error) {
      // ignore(error)
    }
  }

  // Show context menu
  private handleContextMenu(msgItemInfo: IArguments, message: MessageModel) {
    const [, event] = msgItemInfo
    if (!this.showContextmenu) {
      const { x, y } = getContextmenuPosition(event as MouseEvent, 120, 112)
      this.contextmenuConfig.left = x
      this.contextmenuConfig.top = y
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
    let isOut = false
    if (this.selectedMessage && this.selectedMessage.id) {
      id = this.selectedMessage.id.toString()
      isOut = this.selectedMessage.out
    }
    const { messageService } = useServices()
    let res: MessageModel | undefined
    if (isOut) {
      res = await messageService.delete(id)
    } else {
      const { topicNodeService } = useServices()
      const [_res, _] = await Promise.all([messageService.delete(id), topicNodeService.updateTopicNodeByMessageId(id)])
      res = _res
    }
    if (res) {
      this.showContextmenu = false
      this.$message.success(this.$tc('common.deleteSuccess'))
      this.$emit('reload')
      this.$log.info(
        `Successfully deleted message from ${this.record.name} with ClientID ${
          this.record.clientId
        } and payload ${jsonStringify(res.payload)}`,
      )
    } else {
      this.showContextmenu = false
      this.$message.error(this.$tc('common.deletefailed'))
      this.$log.info('Message deletion failed')
    }
  }

  // Get current connection
  private getConnectionValue(id: string) {
    const $clientInfoVisible: boolean | undefined = this.clientInfoVisibles[id]
    if ($clientInfoVisible === undefined) {
      this.showClientInfo = true
    } else {
      this.showClientInfo = $clientInfoVisible
    }
    if (this.activeConnection[id]) this.setClientsMessageListener()
  }

  // Collapse top client info
  private handleCollapse(id: string) {
    this.showClientInfo = !this.showClientInfo
    this.changeShowClientInfo({
      id,
      showClientInfo: this.showClientInfo,
    })
  }

  // New window
  private handleNewWindow() {
    ipcRenderer.send('newWindow', this.curConnectionId)
  }

  // Dropdown command
  private async handleCommand(command: CommandType) {
    switch (command) {
      case 'disconnect':
        this.disconnect()
        break
      case 'deleteConnect':
        this.removeConnection()
        break
      case 'searchContent':
        this.handleSearchOpen()
        break
      case 'exportData':
        this.handleExportData()
        break
      case 'importData':
        this.handleImportData()
        break
      case 'timedMessage':
        this.handleTimedMessage()
        break
      case 'syncToTopicTree':
        this.showSyncTopicTreeDialog = true
        break
      case 'trafficMonitor':
        this.handleSubSystemTopic()
        break
      case 'useScript':
        this.handleUseScript()
        break
      case 'newWindow':
        this.handleNewWindow()
        break
      default:
        break
    }
  }

  private handleSyncTopicTreeSuccess() {
    setTimeout(() => {
      this.$router.push({
        name: 'TopicTree',
      })
    }, 1000)
  }

  // Route to edit page
  private handleEdit(id: string): boolean | void {
    if (this.client.connected || this.connectLoading) {
      return false
    }
    this.$router.push({
      path: `/recent_connections/${id}`,
      query: { oper: 'edit' },
    })
  }

  private hideNewMsgsTip() {
    if (!this.moreMsgAfter && this.newMsgsCount > 0) {
      this.loadMessages()
    }
  }

  // Return messages
  private async getMessages(limit = 20) {
    this.newMsgsCount = 0
    const { messageService } = useServices()
    const version = ++this.messageQueryVersion
    this.moreMsgBefore = false
    this.moreMsgAfter = false
    const messages = await messageService.get(this.curConnectionId, {
      limit,
      msgType: this.msgType,
      topic: this.activeTopic,
      searchParams: { ...this.searchParams },
    })
    if (version !== this.messageQueryVersion) return
    this.recordMsgs = { ...messages, list: messages.list.map((message) => Object.freeze({ ...message })) }
    this.moreMsgAfter = true
    // The total includes messages outside the current filter.
    this.moreMsgBefore = messages.list.length === limit && messages.total > limit
  }

  // Load More Messages after and before
  private async loadMoreMessages(mode: 'before' | 'after' = 'before') {
    if (this.shouldSkipLoading(mode)) return
    if (this.recordMsgs.list.length === 0) {
      this.loadMessages()
      return
    }
    const msgListRef = this.getMsgListRef()
    try {
      this.setLoadingState(mode, msgListRef, true)
      const version = this.messageQueryVersion
      const current = this.recordMsgs.list
      const isStale = () =>
        version !== this.messageQueryVersion ||
        (mode === 'before' && (current !== this.recordMsgs.list || msgListRef.$el?.scrollTop > 0))

      if (mode === 'before') {
        // Read only after both buffered and in-flight rows are available to the history cursor.
        const pending = flushReceivedMessages(this.client)
        if (pending.length) {
          await Promise.all(pending)
          if (isStale()) return
        }
      }
      const { curMsgId, list, moreMsg } = await this.fetchMoreMessages(mode, current)
      if (isStale()) return
      this.updatePaginationFlags(mode, moreMsg)
      if (list.length > 0) {
        this.updateRecordMsgList(list, mode, current.slice())
        this.scrollToMessage(curMsgId as string, mode)
      }
    } catch (error) {
      const err = error as Error
      this.$log.error(`Failed to load more messages: ${err.toString()} on scroll ${mode === 'before' ? 'up' : 'down'}`)
    } finally {
      this.setLoadingState(mode, msgListRef, false)
    }
  }
  private shouldSkipLoading(mode: 'before' | 'after'): boolean {
    return (mode === 'before' && !this.moreMsgBefore) || (mode === 'after' && !this.moreMsgAfter)
  }
  private setLoadingState(mode: 'before' | 'after', msgListRef: MessageList, isLoading: boolean): void {
    if (mode === 'before') {
      msgListRef.showBeforeLoadingIcon = isLoading
    } else {
      msgListRef.showAfterLoadingIcon = isLoading
    }
  }
  private async fetchMoreMessages(mode: 'before' | 'after', messages: MessageModel[]) {
    const { messageService } = useServices()
    const currentMsg = mode === 'before' ? messages[0] : messages[messages.length - 1]
    const { id, createAt } = currentMsg
    const { list, moreMsg } = await messageService.loadMore(this.curConnectionId, createAt, mode, {
      msgType: this.msgType,
      topic: this.activeTopic,
      searchParams: this.searchParams,
      cursorId: id,
    })
    return { curMsgId: id, list, moreMsg }
  }
  private updatePaginationFlags(mode: 'before' | 'after', moreMsg: 'before' | 'after' | false): void {
    moreMsg === 'before' && (this.moreMsgBefore = true)
    moreMsg === 'after' && (this.moreMsgAfter = true)
    moreMsg === false && mode === 'before' && (this.moreMsgBefore = false)
    moreMsg === false && mode === 'after' && (this.moreMsgAfter = false)
    mode === 'before' && (this.moreMsgAfter = true)
    mode === 'after' && (this.moreMsgBefore = true)
  }
  private updateRecordMsgList(
    newMessages: MessageModel[],
    mode: 'before' | 'after',
    currentMessages: MessageModel[],
  ): void {
    const displayMessages = newMessages.map((message) => Object.freeze({ ...message }))
    let updatedMessages = currentMessages
    if (mode === 'before') {
      updatedMessages.unshift(...displayMessages)
      updatedMessages = updatedMessages.slice(0, MAX_MESSAGES_COUNT)
    } else {
      updatedMessages.push(...displayMessages)
      updatedMessages = updatedMessages.slice(-MAX_MESSAGES_COUNT)
    }
    this.recordMsgs.list = updatedMessages
  }
  private async scrollToMessage(messageId: string, mode: 'before' | 'after'): Promise<void> {
    const timer = setTimeout(() => {
      this.$nextTick(() => {
        const msgIdBox = document.querySelector(`#${messageId}`)
        msgIdBox && msgIdBox.scrollIntoView({ behavior: 'auto', block: mode === 'before' ? 'start' : 'end' })
      })
      clearTimeout(timer)
    }, 50)
  }

  private async loadMessages(opts: { limit?: number } = {}) {
    const defaultOpts: { limit?: number } = { limit: 20 }
    const { limit } = { ...defaultOpts, ...opts }
    await this.getMessages(limit)
    this.scrollToBottom()
  }

  private loadNewMsg() {
    this.msgType = 'all'
    this.loadMessages()
  }

  private getReceivedMsgType(): PayloadType {
    const _receivedMsgType = localStorage.getItem('receivedMsgType')
    if (!_receivedMsgType) {
      return 'Plaintext'
    }
    return _receivedMsgType as PayloadType
  }

  private handleReceivedMsgTypeChange(receivedMsgType: PayloadType) {
    localStorage.setItem('receivedMsgType', receivedMsgType)
  }

  // Clear messages
  private async handleMsgClear() {
    try {
      await this.$confirm(
        this.$t('connections.confirmClearHistory', { name: this.record.name }) as string,
        this.$tc('common.warning'),
        { type: 'warning' },
      )
    } catch (error) {
      return
    }
    this.resetMessages()
    if (this.record.id) {
      const { messageService, topicNodeService } = useServices()
      await Promise.all([
        topicNodeService.deleteTopicNodesForConnection(this.record.id),
        messageService.cleanInConnection(this.record.id),
      ])
      this.$log.info(
        `History connection messages and topic tree nodes were cleaned for ${this.record.name}@${this.record.host}`,
      )
    }
  }

  // Message type changed
  private handleMsgTypeChanged(type: MessageType) {
    this.msgType = type
    this.loadMessages()
  }

  // Search messages
  private async searchContent() {
    this.searchLoading = true
    await this.loadMessages()
    this.searchLoading = false
  }

  private clearTopicFilter() {
    this.activeTopic = ''
    this.loadMessages()
  }

  // Click topic item
  private handleTopicClick(sub: SubscriptionModel) {
    this.activeTopic = this.activeTopic === sub.topic ? '' : sub.topic
    this.loadMessages()
  }

  private handleSubTopicError(errMsg: string, info: string, connection: ConnectionModel) {
    this.notifyMsgWithAgent(errMsg, {
      prompt: `${info}\n${errMsg}`,
      connection,
      callback: () => {
        // The page can be closed by now
        if (this.subListRef) this.subListRef.showDialog = false
      },
    })
  }

  // The broker rejected a topic
  private handleSubRejected(topic: string, code: number, connection: ConnectionModel) {
    const aclSubFailed = [128, 135].includes(code)
    const errorReasonMsg = aclSubFailed ? `. ${this.$t('connections.aclSubFailed')}` : ''
    const errorReason = getErrorReason(connection.mqttVersion as '3.1' | '3.1.1' | '5.0', code)
    const errorMsg: string = this.$t('connections.subFailed', [topic, errorReason, code]) + errorReasonMsg
    this.handleSubTopicError(errorMsg, `Topics: ${topic}`, connection)
    this.$log.error(
      `Failed to subscribe: ${topic}, Error: ${errorReason} (Code: ${code})${
        aclSubFailed ? '. Make sure the permissions are correct, and check MQTT broker ACL configuration' : ''
      }`,
    )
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

  // Close search bar
  private handleSearchClose() {
    this.searchVisible = false
    this.searchParams = {
      topic: '',
      payload: '',
    }
    this.loadMessages()
  }

  // Cancel connect
  private cancel() {
    this.forceCloseTheConnection()
    this.$log.info(`Cancelled connection for MQTTX client named ${this.record.name}`)
  }

  // Disconnect
  public disconnect(): boolean | void {
    if (!this.client.connected || this.disconnectLoding) {
      return false
    }
    this.stopTimedSend()
    this.disconnectLoding = true
    // The page can show another connection before this one is closed
    const { client, record } = this
    client.end!(false, () => {
      tearDownMessagePipeline(client)
      this.disconnectLoding = false

      this.changeActiveConnection({ id: record.id!, client })
      this.$notify({
        title: this.$tc('connections.disconnected'),
        message: '',
        type: 'success',
        duration: 3000,
        offset: 30,
      })
      this.setShowClientInfo(true, record.id!)
      this.$emit('reload')
      this.$log.info(`MQTTX client named ${record.name} with client ID ${record.clientId} disconnected`)
    })
  }

  // Connect callback
  private onConnect(conBack: IConnackPacket, connection: OpenedConnection) {
    const { client, record } = connection
    if (client.disconnecting) return
    const { mqttVersion } = record
    const id = record.id!
    this.setConnecting(id, false)

    const batchRequested = client.options?.properties?.userProperties?.['batch-publish'] !== undefined
    const batchSelected = validateBatchSelection(
      client.options?.properties?.userProperties,
      conBack.properties?.userProperties,
    )
    this.changeActiveConnection({
      id,
      client,
      responseInformation: mqttVersion === '5.0' ? conBack.properties?.responseInformation || '' : '',
      maximumPacketSize: mqttVersion === '5.0' ? conBack.properties?.maximumPacketSize : undefined,
      batchRequested,
      batchSelected,
    })
    if (mqttVersion === '5.0' && batchRequested && !batchSelected) {
      this.$message.warning(this.$t('connections.batchNegotiationRejected') as string)
    }
    this.$notify({
      title: this.$tc('connections.connected'),
      message: '',
      type: 'success',
      duration: 3000,
      offset: 30,
    })
    this.$log.info(`Successful connection for ${record.name}@${record.host}, MQTT.js onConnect trigger`)
    this.setShowClientInfo(false, id)
    if (this.record.id === id) this.$emit('reload')
    this.resubscribe(connection).catch((error: Error) => this.$log.error(`Failed to resubscribe: ${error}`))
  }

  // Error callback
  private onError(error: Error, connection: OpenedConnection) {
    const { client, record } = connection
    const summary = connectionErrorSummary(error)
    const code = (error as NodeJS.ErrnoException)?.code
    if (code && retryableSocketErrors.includes(code) && (client.options?.reconnectPeriod ?? 0) > 0) {
      this.$log.warn(`Connection for ${record.name} interrupted: ${summary}`)
      return
    }
    this.forceCloseTheConnection(connection)
    this.notifyMsgWithAgent(error?.toString() || this.$tc('connections.connectFailed'), {
      prompt: summary,
      connection: record,
    })
    this.$log.error(`Connection for ${record.name}@${record.host} failed, MQTT.js onError trigger, Error: ${summary}`)
    this.$emit('reload')
  }

  // The server refused the WebSocket connection. MQTT.js closes it and reconnects if enabled.
  private onWebSocketRefused(reason: string, { record }: OpenedConnection) {
    this.notifyMsgWithAgent(this.$t('connections.webSocketRefused', { reason }) as string, {
      prompt: reason,
      connection: record,
    })
    this.$log.error(`WebSocket connection for ${record.name}@${record.host} was refused: ${reason}`)
  }

  // Reconnect callback
  private onReConnect(attempt: number, connection: OpenedConnection) {
    const { record } = connection
    // The Agent can turn it off on the shown connection while the client retries
    const { reconnect } = this.record.id === record.id ? this.record : record
    if (!reconnect) {
      this.forceCloseTheConnection(connection)
      this.$notify({
        title: this.$tc('connections.connectFailed'),
        message: '',
        type: 'error',
        duration: 3000,
        offset: 30,
      })
      this.$emit('reload')
    } else {
      if (attempt > this.maxReconnectTimes) {
        this.$log.warn('Max reconnect limit reached, stopping retries')
        this.forceCloseTheConnection(connection)
      } else {
        this.$log.info(
          `Retrying connection for ${record.name}@${record.host}, attempt: [${attempt}/${this.maxReconnectTimes}]`,
        )
        this.setConnecting(record.id, true)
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

  // Emitted after receiving disconnect packet from broker. MQTT 5.0 feature.
  private onDisconnect(packet: IDisconnectPacket, { record }: OpenedConnection) {
    const reasonCode = packet.reasonCode!
    const reason = reasonCode === 0 ? 'Normal disconnection' : getErrorReason('5.0', reasonCode)
    this.notifyMsgWithAgent(this.$t('connections.onDisconnect', { reason, reasonCode }) as string, {
      type: 'warning',
      connection: record,
    })
    const logMessage = 'Received disconnect packet from Broker. MQTT.js onDisconnect trigger'
    this.$log.warn(logMessage)
  }

  // Emitted when the client goes offline.
  private onOffline({ record }: OpenedConnection) {
    this.$log.info(`The connection ${record.name} (clientID ${record.clientId}) is offline. MQTT.js onOffline trigger`)
  }

  /**
   * Handles the event when a packet is sent.
   * @param {Packet} packet - The packet that was sent.
   * @param {string} name - The name of the connection.
   */
  private onPacketSent(packet: Packet, name: string) {
    if ((this.$log as Logger).isDebugEnabled()) {
      this.$log.debug(`[${name}] Sent packet: ${JSON.stringify(packetForLog(packet))}`)
    }
  }

  /**
   * Handles the event when a packet is received.
   *
   * @param {Packet} packet - The received packet.
   * @param {string} name - The name of the connection.
   */
  private onPacketReceived(
    packet: Packet,
    {
      name,
      host,
      id,
      clientId,
      protocol,
      port,
      path,
    }: {
      name: string
      host: string
      id: string
      clientId: string
      protocol?: string
      port: number
      path: string
    },
  ) {
    globalEventBus.emit('packetReceive', packet, {
      name,
      clientId,
      host,
      id,
      protocol,
      port,
      path,
    })
    if ((this.$log as Logger).isDebugEnabled()) {
      this.$log.debug(`[${name}] Received packet: ${JSON.stringify(packetForLog(packet))}`)
    }
  }

  private forceCloseTheConnection({ client, record }: OpenedConnection = this) {
    client.end?.(true, () => {
      this.setConnecting(record.id, false)
      this.$log.warn(`MQTTX force closed the connection ${record.name} (Client ID: ${record.clientId})`)
    })
  }

  public forceStopToReconnect() {
    if (this.client.reconnecting && this.client.connected === false) {
      this.client.reconnecting = false
      this.forceCloseTheConnection()
      this.$log.warn(
        `MQTTX force stopped reconnecting for ${this.record.name}@${this.record.host} - Client ID: ${this.record.clientId}`,
      )
    }
  }

  // Search message
  private searchMessage(oneMessage: MessageModel): boolean {
    const res = matchMultipleSearch([oneMessage], this.searchParams)
    return res && res.length ? true : false
  }

  private messageScroll?: ReturnType<typeof createMessageScroll>
  private followingBottom = true

  private scrollToBottom() {
    this.$nextTick(() => this.messageScroll?.request())
  }

  // Set script
  private handleSetScript(func: ScriptModel, schema: ScriptModel, config: any, applyType: MessageType) {
    const currentScript: ScriptState = {
      apply: applyType,
      function: func,
      schema: schema,
      config: config,
    }
    this.setScript({ currentScript })
    this.$message.success(this.$tc('script.startScript'))
    this.$log.info(`Script set successfully for ${this.record.name}@${this.record.host}`)
  }

  // Remove script
  private removeScript() {
    this.setScript({ currentScript: null })
    this.$message.success(this.$tc('script.stopScirpt'))
    this.$log.info(`Script removed successfully from ${this.record.name}@${this.record.host}`)
  }

  /*
   * Handles the processing of received MQTT messages
   * according to the specified schema, type, and user-defined function
   */
  private processReceivedMessage(topic: string, payload: Buffer, packet: IPublishPacket, mqttVersion?: number) {
    const { qos, retain, properties } = packet
    const batch = decodeBatch(
      { topic, payload, qos, retain, properties },
      mqttVersion ?? mqttVersionDict[this.record?.mqttVersion] ?? 4,
      { maxItems: this.batchMaxItems, maxBytes: this.batchMaxBytes },
      this.batchStorageMode === 'summary' ? BATCH_SUMMARY_ITEMS : Infinity,
    )
    if (batch) {
      const { items, ...metadata } = batch
      const summary = this.batchStorageMode === 'summary' && !batch.error
      const stored = items ? storeBatchItems(items, summary ? 'summary' : 'full', this.receivedMsgType) : undefined
      const receivedMessage: MessageModel = {
        id: getOrderedMessageId(),
        out: false,
        createAt: time.getNowDate(),
        topic,
        qos,
        retain,
        properties,
        payload: stored ? JSON.stringify(stored.items) : batchHexPreview(payload, this.maxPayloadDisplaySize),
        meta: JSON.stringify({
          ...(stored?.conversionFallback ? { batchConversionFallback: true } : {}),
          batch: { ...metadata, count: metadata.count ?? 0, ...(summary ? { summary: true } : {}) },
          payloadBytes: payload.length,
          msgType: this.receivedMsgType,
          ...(batch.error ? { msgError: batch.error } : {}),
        }),
      }
      return receivedMessage
    }
    let receivedPayload
    let jsonMsgError = ''
    let gzipError = ''
    let gzipDecompressed = false
    /*
     * Payload processing pipeline for receiving a message:
     *      1. Raw Payload
     *           ⬇️
     *      2. [GZIP]: Decompress gzip payloads (if enabled in settings)
     *           ⬇️
     *      3. [Schema | Type]: Decoding via custom schema (if defined) or default payload type conversion
     *           ⬇️
     *      4. [Function]: User-defined script processing to possibly further modify the payload
     *           ⬇️
     *      5. Final Payload: Ready for use in the application
     * Note:
     * - Function processing happens after schema/type decoding to allow the function to work with a more structured data.
     */
    if (this.decompressGzip) {
      try {
        const decompressedPayload = gunzipIfCompressed(payload)
        gzipDecompressed = decompressedPayload !== payload
        payload = decompressedPayload
      } catch (e) {
        gzipError = (e as Error).toString()
      }
    }
    if (
      (this.scriptOption?.function && ['all', 'received'].includes(this.scriptOption.apply)) ||
      this.receivedMsgType !== 'Plaintext'
    ) {
      const schemaPayload = this.convertPayloadBySchema(payload, 'received', this.receivedMsgType)
      if (!schemaPayload) {
        return
      }
      let convertedPayload
      try {
        convertedPayload = decodePayloadByType(schemaPayload as Buffer, this.receivedMsgType)
      } catch (e) {
        jsonMsgError = (e as Error).toString()
      }
      if (!convertedPayload) {
        convertedPayload = schemaPayload
      }
      receivedPayload = this.convertPayloadByFunction(convertedPayload.toString(), 'received')
      if (this.scriptOption?.schema && this.receivedMsgType === 'Plaintext') {
        try {
          receivedPayload = this.scriptOption?.config?.name + ' ' + printObjectAsString(JSON.parse(receivedPayload))
        } catch (error) {
          this.reportMessageError('received', 'schema', (error as Error).toString())
          return
        }
      }
    } else {
      receivedPayload = this.convertPayloadBySchema(payload, 'received')
      if (!receivedPayload) {
        return
      }
    }
    const receivedMessage: MessageModel = {
      id: getOrderedMessageId(),
      out: false,
      createAt: time.getNowDate(),
      topic,
      payload: receivedPayload.toString(),
      qos,
      retain,
      properties,
    }
    if (gzipDecompressed) {
      receivedMessage.meta = JSON.stringify({ gzipDecompressed: true })
    }
    this.updateMeta(receivedMessage, 'function', 'received')
    this.updateMeta(receivedMessage, 'schema', 'received')
    this.updateMetaMsgType(receivedMessage, this.receivedMsgType)
    if (gzipError) {
      this.updateMetaError(receivedMessage, gzipError)
    } else if (['JSON', 'CBOR', 'MsgPack'].includes(this.receivedMsgType) && jsonMsgError) {
      this.updateMetaError(receivedMessage, jsonMsgError)
    }
    if (isLargeData(receivedMessage.payload, this.maxPayloadDisplaySize)) {
      this.updateMetaBigData(receivedMessage)
    }

    return receivedMessage
  }

  // Save message
  private async saveMessage(id: string, messages: MessageModel[]) {
    try {
      if (messages.length) {
        const { messageService } = useServices()
        await messageService.pushMsgsToConnection(messages, id)
        globalEventBus.emit('messagesSaved', id, messages)
      }
    } catch (error) {
      this.$log.error((error as Error).toString())
    }
  }

  // Print message log
  private printMessageLog(id: string, message: MessageModel) {
    try {
      const { topic, retain } = message
      const meta = message.meta && JSON.parse(message.meta)
      if (meta?.batch) {
        this.$log.info(
          `Batch received: count=${meta.batch.count ?? 0}, bytes=${meta.payloadBytes}, error=${meta.batch.error || ''}`,
        )
        return
      }
      if (id === this.curConnectionId) {
        const isActiveTopicMessages = matchTopicMethod(this.activeTopic, topic)
        const isFromActiveTopic = this.msgType !== 'publish' && this.activeTopic && isActiveTopicMessages
        const isFromNotActiveTopic = this.msgType !== 'publish' && !this.activeTopic
        if (isFromActiveTopic || isFromNotActiveTopic) {
          let receivedLog = `Message arrived for ${this.record.name}@${
            this.record.host
          } with topic: "${topic}". Message ID: "${message.id}", payload: ${jsonStringify(
            message.payload,
          )}. MQTT.js onMessageArrived trigger`
          this.$log.info(receivedLog)
        }
      } else {
        this.$log.info(`Connection with ID: ${id} has received a new, unread message`)
      }
    } catch (error) {
      this.$log.error((error as Error).toString())
      return
    }
  }

  private getMsgListRef() {
    return this.$refs.msgList as MessageList
  }

  private isScrollBottom() {
    // New messages can change scrollHeight before the scheduled scroll runs.
    if (document.hidden || this.messageScroll?.pending) return this.followingBottom
    const msgListRef = this.getMsgListRef()
    const msgListDOM = msgListRef?.$el
    if (msgListDOM) {
      const { scrollTop, scrollHeight, clientHeight } = msgListDOM
      const isScrollBottom = scrollTop + clientHeight >= scrollHeight - SCROLL_BOTTOM_THRESHOLD
      this.followingBottom = isScrollBottom
      return isScrollBottom
    }
  }

  private isMessageTypeActive(msg: MessageModel): boolean {
    return (
      this.msgType === 'all' || (this.msgType === 'publish' && msg.out) || (this.msgType === 'received' && !msg.out)
    )
  }

  // Push messages to the list
  private batchUpdateMsgs(incomingMsgs: MessageModel[]) {
    const matching = incomingMsgs.filter((msg) => {
      if (!this.isMessageTypeActive(msg) || (this.activeTopic && !matchTopicMethod(this.activeTopic, msg.topic))) {
        return false
      }
      return (this.searchParams.topic === '' && this.searchParams.payload === '') || this.searchMessage(msg)
    })
    // Count matches before either trim. A first-page reload pauses both directions until it finishes.
    const paginationPaused = !this.moreMsgBefore && !this.moreMsgAfter
    if (!paginationPaused && this.recordMsgs.list.length + matching.length > MAX_MESSAGES_COUNT) {
      this.moreMsgBefore = true
    }

    // Keep the database-order tail (createAt, then id) even when a single batch overflows the window.
    const appended = matching
      .sort(compareMessageOrder)
      .slice(-MAX_MESSAGES_COUNT)
      .map((msg) => Object.freeze({ ...msg }))
    const sorted = this.recordMsgs.list.concat(appended).sort(compareMessageOrder)
    this.recordMsgs.list = sorted.slice(-MAX_MESSAGES_COUNT)
  }

  // Render message
  private renderMessage(id: string, msgs: MessageModel | MessageModel[], msgType: 'received' | 'publish' = 'received') {
    try {
      const isScrollBottom = this.isScrollBottom()
      // Convert single message to array if needed
      if (!Array.isArray(msgs)) msgs = [msgs]

      // Handle unread messages for non-current connections
      const unreadMsgIncrement = (count: number) => this.unreadMessageIncrement({ id, increasedCount: count })
      if (id !== this.curConnectionId) {
        unreadMsgIncrement(msgs.length)
        return
      }

      // Increment total message count
      const totalCountIncrement = (count: number) => (this.recordMsgs.total += count)
      totalCountIncrement(msgs.length)

      // Handle received messages count
      const receivedTotalIncrement = (count: number) => (this.recordMsgs.receivedTotal += count)
      const receivedMsgs = msgs.filter((msg: MessageModel) => !msg.out)
      receivedTotalIncrement(receivedMsgs.length)

      // Handle published messages count
      const publishedTotalIncrement = (count: number) => (this.recordMsgs.publishedTotal += count)
      const publishedMsgs = msgs.filter((msg: MessageModel) => msg.out)
      publishedTotalIncrement(publishedMsgs.length)

      // Check scroll position and handle new message notifications
      const newMsgsCountIncrement = (count: number) => (this.newMsgsCount += count)
      const isReceivedMsg = msgType === 'received'
      if (isReceivedMsg && !isScrollBottom) {
        newMsgsCountIncrement(receivedMsgs.length)
        return
      }
      // A late ACK can sort before an entire unloaded page. Prepending it would
      // move the history cursor past that page. Let the next history reads load it.
      const first = this.recordMsgs.list[0]
      if (!isReceivedMsg && this.moreMsgBefore && first && compareMessageOrder(msgs[0], first) < 0) return
      this.newMsgsCount = 0
      this.batchUpdateMsgs(msgs)
      this.scrollToBottom()
      if (msgs.length === 1) this.animateNewMessage(msgs[0])
    } catch (error) {
      this.$log.error((error as Error).toString())
    }
  }

  // Left undefined so Vue does not make it reactive: it changes on every message.
  private recentMsgTimes?: number[]

  /**
   * Slides a live message in: sent from the right, received from the left.
   * Not a CSS class: Vue moves every kept row once the list is full, and a move replays CSS animations.
   */
  private animateNewMessage({ id, out }: MessageModel) {
    const duration = 180
    const now = performance.now()
    const times = (this.recentMsgTimes = this.recentMsgTimes || [])
    times.push(now)
    if (times.length > 3) times.shift()
    // Two at once is a publish and its echo. A third one within the same animation is a burst.
    const isBurst = () => times.length > 2 && now - times[0] < duration
    if (isBurst()) return
    this.$nextTick(() => {
      // A hidden window would keep the animations and play them all when it is shown again.
      if (isBurst() || document.hidden || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
      const from = `translateX(${out ? 12 : -12}px)`
      document
        .getElementById(id as string)
        ?.animate({ opacity: [0, 1], transform: [from, 'none'] }, { duration, easing: 'ease-out' })
    })
  }

  // received message
  private onMessageArrived(client: MqttClient, id: string) {
    const unsubscribe$ = new Subject<void>()
    const messageBuffer$ = new Subject<MessageModel>()
    const subscriptions = new Subscription()
    let isBufferEnabled = false
    let receivedCount = 0
    let receivedBytes = 0
    const receivedTopics = new Set<string>()

    const stopReceiving = () => {
      unsubscribe$.next()
      unsubscribe$.complete()
    }

    // These handlers are part of `subscriptions`, so a rebind removes only our own listeners
    subscriptions.add(
      fromEvent(client, 'close').subscribe(() => {
        // MQTT.js reconnects the same client. No page may be mounted to rebind it, so keep receiving.
        if (client.disconnecting || !client.options?.reconnectPeriod) stopReceiving()
        this.setConnecting(id, false)
      }),
    )
    // Giving up while waiting to reconnect ends the client without another close event
    subscriptions.add(fromEvent(client, 'end').subscribe(stopReceiving))

    // Process message stream
    const messageSubject$ = fromEvent(client, 'message').pipe(
      takeUntil(unsubscribe$),
      map(([topic, payload, packet]: [string, Buffer, IPublishPacket]) => {
        if (isBufferEnabled) {
          receivedCount++
          receivedBytes += payload.length
          receivedTopics.add(topic)
        }
        return this.processReceivedMessage(topic, payload, packet, client.options?.protocolVersion)
      }),
      filter((message): message is MessageModel => message !== undefined),
      shareReplay(1),
    )

    // Save once per second, or earlier when the user scrolls up for history.
    const writes = receiveWrites.get(client) ?? { flush: new Subject<void>(), pending: new Set<Promise<void>>() }
    receiveWrites.set(client, writes)
    subscriptions.add(
      messageSubject$
        .pipe(
          filter((message: MessageModel) => !ignoreQoS0Message(message.qos)),
          bufferWhen(() => merge(timer(MESSAGES_BUFFER_TIME), writes.flush)),
        )
        .subscribe(async (messages: MessageModel[]) => {
          if (!messages.length) return
          const save = this.saveMessage(id, messages)
          writes.pending.add(save)
          try {
            await save
          } finally {
            writes.pending.delete(save)
          }
        }),
    )

    // Rate monitoring stream
    const rateCheck$ = messageSubject$.pipe(
      bufferTime(MESSAGES_BUFFER_TIME),
      map((messages) => {
        if (receivedCount) {
          this.$log.info(
            `Connection with ID: ${id} received messages: count=${receivedCount}, topics=${receivedTopics.size}, bytes=${receivedBytes}`,
          )
          receivedCount = 0
          receivedBytes = 0
          receivedTopics.clear()
        }
        return messages.length
      }),
      map((rate) => rate > MESSAGE_RATE_THRESHOLD),
      distinctUntilChanged(),
    )

    // Toggle buffer mode based on message rate
    subscriptions.add(
      rateCheck$.subscribe((shouldEnableBuffer) => {
        isBufferEnabled = shouldEnableBuffer
        if (isBufferEnabled) {
          this.$log.info(`Message buffer mode enabled (> ${MESSAGE_RATE_THRESHOLD}/s)`)
        }
      }),
    )

    // Handle message rendering with dynamic buffering
    subscriptions.add(
      messageSubject$.subscribe((message) => {
        if (!message) return
        if (isBufferEnabled) {
          messageBuffer$.next(message)
        } else {
          this.printMessageLog(id, message)
          this.renderMessage(id, message)
        }
      }),
    )

    // Buffer rendering stream
    subscriptions.add(
      messageBuffer$
        .pipe(
          bufferTime(MESSAGES_BUFFER_TIME),
          filter((messages) => messages.length > 0),
        )
        .subscribe((messages) => {
          if (messages.length) {
            this.renderMessage(id, messages)
          }
        }),
    )

    // Rebinding on another page tears this down first, so the client always keeps a single pipeline
    bindMessagePipeline(client, () => {
      stopReceiving()
      subscriptions.unsubscribe()
    })
  }

  // Set timed message success
  private setTimerSuccess(time: number) {
    this.sendFrequency = time
  }

  /**
   * Sends a message. If a send frequency is defined, it also sets up a timed message.
   */
  private async sendMessage(
    message: PublishDraft,
    type: PayloadType,
    afterpublishMessageCallback?: () => void,
    afterCallback?: () => void,
    input?: BatchInput,
  ): Promise<void> {
    const batchInput = message.batch ? input ?? inspectBatchLines(message.payload, type) : undefined
    let timerId = this.sendTimeId
    const published = await this.publishMessage({ ...message }, type, { batchInput, timerId: () => timerId })
    if (!published) return
    afterpublishMessageCallback?.()
    if (this.sendFrequency) {
      this.notifyTimedMessageSuccess(this.sendFrequency)
      this.timedSendMessage(this.sendFrequency, message, type, batchInput)
      // This message is the first one of the timer, so its failure stops the timer too
      timerId = this.sendTimeId
    }
    afterCallback?.()
  }

  private throttleSendMessage = _.throttle(this.sendMessage, 200, { leading: true, trailing: false })

  /**
   * Notifies the user about the successful setup of a timed message.
   */
  private notifyTimedMessageSuccess(seconds: number) {
    this.$message.success(`${this.$t('connections.startTimedMessage')}${seconds}`)
    this.$log.info(
      `Timed message for ${this.record.name}@${this.record.host} started successfully with a frequency of ${seconds} seconds.`,
    )
  }

  /**
   * Sets up a message to be sent at regular intervals defined by the 'time' parameter.
   */
  private timedSendMessage(time: number, message: PublishDraft, type: PayloadType, input?: BatchInput) {
    this.stopTimedSend()
    this.sendTimedMessageCount += 1
    let inspectedPayload = message.payload
    const timerId = window.setInterval(() => {
      if (message.batch && (!input || message.payload !== inspectedPayload)) {
        input = inspectBatchLines(message.payload, type)
        inspectedPayload = message.payload
      }
      this.publishMessage({ ...message }, type, {
        batchInput: input,
        timerId: () => timerId,
        cancelled: () => timerId !== this.sendTimeId,
      })
    }, time * 1000)
    this.sendTimeId = timerId
  }

  /**
   * Inserts the message history into local storage.
   */
  private async insertHistory(payload: HistoryMessagePayloadModel, header: HistoryMessageHeaderModel) {
    const { historyMessagePayloadService, historyMessageHeaderService } = useServices()
    const payloadIdToUpdate = await hasMessagePayloadID(payload)
    const headerIdToUpdate = await hasMessageHeaderID(header)

    payloadIdToUpdate
      ? await historyMessagePayloadService.updateCreateAt(payloadIdToUpdate)
      : await historyMessagePayloadService.create(payload)

    headerIdToUpdate
      ? await historyMessageHeaderService.updateCreateAt(headerIdToUpdate)
      : await historyMessageHeaderService.create(header)
  }

  /**
   * Publih a single message to the MQTT topic. Inserts the message to the history,
   * processes the payload, and handles the publish process.
   * @returns Whether the message was sent; the broker can still reject it, see `onResult`.
   */
  private async publishMessage(
    message: PublishDraft,
    type: PayloadType,
    { batchInput, timedIndex, timerId, cancelled, onResult }: PublishOptions = {},
  ): Promise<boolean> {
    const { topic, qos, payload, retain, properties } = message

    let props = properties ? setPublishMQTT5Properties(properties) : undefined

    // The page can show another connection before this publish is sent or acknowledged
    const { record } = this
    const connectionId = record.id
    const fail = (error: Error) => {
      // A late failure leaves a newer timed publish alone, also one that still waits for its first message
      const stopTimer = this.curConnectionId === connectionId && timerId?.() === this.sendTimeId
      this.handleErrorOnPublish(error, Boolean(message.batch), record, stopTimer)
      onResult?.(error)
      return false
    }
    await this.insertHistory(
      { payload, payloadType: type, connectionId } as HistoryMessagePayloadModel,
      { qos, topic, retain, batch: Boolean(message.batch), connectionId } as HistoryMessageHeaderModel,
    )
    if (cancelled?.()) {
      onResult?.(
        new Error('Nothing was published: the publish was stopped or replaced, or another connection was opened.'),
      )
      return false
    }
    // The record follows the route only after the page has loaded it
    if (this.curConnectionId !== connectionId || this.record.id !== connectionId) {
      return fail(new Error(String(this.$t('connections.publishConnectionChanged'))))
    }
    // Read only now, because a reconnect while the history was saved replaces the client
    const { client } = this

    let wireTopic = topic
    let convertedPayload = ''
    let finalPayload: string | Buffer | undefined = payload

    if (message.batch) {
      const reject = (reason: string) => fail(new Error(reason))
      // A timed send or a pending history write may outlive the negotiated connection.
      if (!this.batchPublishEnabled) return reject(String(this.$t('connections.batchPublishingDisabled')))
      if (!this.clientConnected) return reject(String(this.$t('connections.notConnect')))
      const limits = { maxItems: this.batchMaxItems, maxBytes: this.batchMaxBytes }
      const prepared = prepareBatchPublish(
        message,
        type,
        // The Agent can save another version while this one stays connected
        client.options?.protocolVersion ?? 4,
        props,
        limits,
        this.brokerMaximumPacketSize,
        batchInput,
        this.batchNegotiationRejected,
      )
      if (!prepared.packet) {
        return reject(
          formatBatchPublishError(prepared, limits, this.brokerMaximumPacketSize, (key, values) =>
            String(this.$t(key, values)),
          ),
        )
      }
      const limit = batchPublishLimit(client, prepared.packet)
      if (limit) return reject(String(this.$t('connections.batchBrokerLimit', { limit })))
      wireTopic = prepared.packet.topic
      finalPayload = encodeBatchPayload(prepared.items!, limits)
      props = prepared.packet.properties
      convertedPayload = payload
      message.meta = JSON.stringify({
        ...JSON.parse(message.meta || '{}'),
        batch: { carrier: prepared.carrier!, logicalTopic: topic, count: prepared.count ?? 0, payloadType: type },
        payloadBytes: finalPayload.length,
      })
    } else if (payload) {
      /*
       * Payload processing pipeline for publishing:
       *      1. Raw Payload
       *           ⬇️
       *      2. [Function]: user-defined script processing
       *           ⬇️
       *      3. [Schema | Type]: decoding via custom schema (if defined) or default payload type conversion
       *           ⬇️
       *      4. Final Payload: ready for publishing
       * Note:
       * - Empty payloads are allowed to facilitate the clearing of retained messages.
       */
      convertedPayload = this.convertPayloadByFunction(payload as string, 'publish', type, timedIndex)
      finalPayload = this.handlePayloadBySchemaOrType(convertedPayload, type)
      if (finalPayload === undefined) {
        onResult?.(new Error(`The payload could not be converted to ${type}`))
        return false
      }
    }

    const options = { qos, retain, properties: props as IClientPublishOptions['properties'] }
    const outgoing = { ...message, id: getOrderedMessageId(), createAt: time.getNowDate() }
    if (message.batch) {
      outgoing.properties = props
    } else {
      // The user can apply another script before the broker answers
      this.updateMeta(outgoing, 'function', 'publish')
      this.updateMeta(outgoing, 'schema', 'publish')
    }
    const onPublish = async (error?: Error) => {
      if (error) {
        fail(error)
        return
      }
      /*
       * Store the message in the database and update the UI. We store the convertedPayload instead of the finalPayload for these reasons:
       * 1. The finalPayload might be a Buffer, which isn't suitable for storage.
       * 2. To retain a human-readable payload that reflects the original or the user-script processed data.
       */
      await this.handleSuccessfulPublish(outgoing, convertedPayload, record, client)
      onResult?.()
    }
    if (message.batch && qos === 1) {
      publishQos1Batch(client, wireTopic, finalPayload as Buffer, options, onPublish)
    } else {
      // MQTT.js can invoke the callback again when removing a rejected packet from its store.
      client.publish!(wireTopic, finalPayload, options, _.once(onPublish))
    }
    return true
  }

  /**
   * Converts the given payload based on the specified option. Can return string, undefined or void.
   */
  private handlePayloadBySchemaOrType(convertedPayload: string, type: PayloadType): Buffer | string | undefined {
    const payload =
      this.scriptOption?.schema && ['all', 'publish'].includes(this.scriptOption.apply)
        ? this.convertPayloadBySchema(convertedPayload, 'publish', type)
        : this.convertPayloadByType(convertedPayload, type)

    return payload
  }

  /**
   * Handles errors that occur during the message publish process.
   */
  private handleErrorOnPublish(error: Error, batch: boolean, record: ConnectionModel, stopTimer: boolean) {
    if (stopTimer && batch && this.sendTimeId != null) {
      this.$message.warning(this.$t('connections.batchTimedStopped') as string)
    }
    const errorMsg = error.toString()
    this.notifyMsgWithAgent(errorMsg, { connection: record })
    if (stopTimer) this.clearTimedSend()
    this.$log.error(
      `Failed to publish message for ${record.name}@${record.host}. Error: ${errorMsg}. Stack trace: ${error.stack}`,
    )
  }

  /**
   * Handles the operations after a successful message publish on the connection it was sent on.
   */
  private async handleSuccessfulPublish(
    message: MessageModel,
    publishedPayload: string | undefined,
    record: ConnectionModel,
    client: Partial<MqttClient>,
  ) {
    if (publishedPayload === undefined) {
      return
    }
    const { id, topic, qos, retain } = message

    const properties =
      client.options?.protocolVersion === 5 && message.properties
        ? setPublishMQTT5Properties(message.properties)
        : undefined
    const publishMessage: MessageModel = {
      id,
      out: true,
      createAt: message.createAt,
      topic,
      payload: publishedPayload.toString(),
      qos,
      retain,
      properties,
      meta: message.meta,
    }

    if (record.id) {
      if (!ignoreQoS0Message(qos)) {
        const save = this.saveMessage(record.id, [publishMessage])
        // An immediate scroll must wait for the confirmed row as well as buffered echoes.
        const pending = receiveWrites.get(client)?.pending
        if (pending) {
          pending.add(save)
          void save.finally(() => pending.delete(save))
        }
      }
      if (record.id === this.curConnectionId) this.renderMessage(record.id, publishMessage, 'publish')
      this.logSuccessfulPublish(publishMessage, record)
    }
  }

  /**
   * Logs details of a successfully published message.
   */
  private logSuccessfulPublish(publishMessage: MessageModel, record: ConnectionModel) {
    const meta = publishMessage.meta && JSON.parse(publishMessage.meta)
    if (meta?.batch) {
      this.$log.info(`Batch published: count=${meta.batch.count}, bytes=${meta.payloadBytes}`)
      return
    }
    const logPayload = jsonStringify(publishMessage.payload)
    let pubLog = `Message with payload ${logPayload} was successfully published to topic "${publishMessage.topic}" by ${record.name}`
    this.$log.info(pubLog)
  }

  // Show the client info of a connection. The page can show another connection by the time it changes
  private setShowClientInfo(show: boolean, id: string) {
    setTimeout(() => {
      if (this.record.id === id) this.showClientInfo = show
      this.changeShowClientInfo({ id, showClientInfo: show })
    }, 500)
  }

  // Convert payload by type
  private convertPayloadByType(value: string, type: PayloadType): Buffer | string | undefined {
    try {
      return encodePayloadByType(value, type)
    } catch (error) {
      const err = error as Error
      let errorMessage = `${this.$t('connections.publishMsg')} ${err.toString()}`
      this.$message.error(errorMessage)
      return undefined
    }
  }

  // Use function to apply to payload. `timedIndex` is the index of a message that no running timer counts
  private convertPayloadByFunction(
    payload: string,
    msgType: MessageType,
    type?: PayloadType,
    timedIndex?: number,
  ): string {
    let convertedPayload = payload
    if (this.scriptOption?.function && ['all', msgType].includes(this.scriptOption.apply)) {
      if (this.sendFrequency || this.sendTimeId !== null) {
        msgType === 'publish' && !timedIndex && (this.sendTimedMessageCount += 1)
      } else {
        this.sendTimedMessageCount = 0
      }
      const count = timedIndex || this.sendTimedMessageCount || undefined
      // Enable script function
      try {
        convertedPayload = sandbox.executeScript(
          this.scriptOption.function.script,
          type || this.receivedMsgType,
          payload,
          msgType,
          count,
        )
      } catch (error) {
        this.reportMessageError(msgType, 'function', `Function Error: ${(error as Error).toString()}`)
      }
    }
    return convertedPayload
  }

  private serializeWithSchema(
    payload: string,
    rawSchema: string,
    schemaType: SchemaType,
    protobufMessageName?: string,
    format?: PayloadType,
  ): string | Buffer {
    switch (schemaType) {
      case 'protobuf':
        if (!protobufMessageName) {
          this.$message.error(`Serialization: No protobuf message name found when serializing message.`)
          return payload
        }
        return serializeProtobufToBuffer(payload as string, rawSchema, protobufMessageName, format)

      case 'avro':
        return serializeAvroToBuffer(payload as string, rawSchema, format)

      default:
        this.$message.error(`Serialization: Schema type is not defined or is not supported.`)
        return payload
    }
  }

  private deserializeWithSchema(
    payload: Buffer,
    rawSchema: string,
    schemaType: SchemaType,
    protobufMessageName?: string,
    format?: PayloadType,
  ): string | Buffer {
    switch (schemaType) {
      case 'protobuf':
        if (!protobufMessageName) {
          this.reportMessageError('received', 'schema', this.$t('viewer.noProtobufMessageName') as string)
          return payload
        }

        return deserializeBufferToProtobuf(payload, rawSchema, protobufMessageName, format)

      case 'avro':
        return deserializeBufferToAvro(payload, rawSchema, format)

      default:
        this.reportMessageError(
          'received',
          'schema',
          `Deserialization: Schema type is not defined or is not supported.`,
        )
        return payload
    }
  }

  // Use schema to apply to payload
  private convertPayloadBySchema(
    payload: Buffer | string,
    msgType: MessageType,
    to?: PayloadType,
  ): string | Buffer | undefined {
    // Do nothing if no schema is defined or script type does not apply to this message type
    if (!this.scriptOption?.schema || !['all', msgType].includes(this.scriptOption.apply)) {
      return payload
    }

    try {
      // TODO: separate Function and Schema from `ScriptState`
      if (!this.scriptOption.schema.type || this.scriptOption.schema.type === 'javascript') {
        throw new Error('Conversion: Schema type is not defined or not supported.')
      }

      switch (msgType) {
        case 'publish': {
          return this.serializeWithSchema(
            payload as string,
            this.scriptOption.schema.script,
            this.scriptOption.schema.type as SchemaType,
            this.scriptOption.config?.name,
            to,
          )
        }
        case 'received': {
          return this.deserializeWithSchema(
            payload as Buffer,
            this.scriptOption.schema.script,
            this.scriptOption.schema.type as SchemaType,
            this.scriptOption.config?.name,
            to,
          )
        }

        default:
          return payload
      }
    } catch (error) {
      this.reportMessageError(msgType, 'schema', (error as Error).toString())
      return undefined
    }
  }

  private reportMessageError(msgType: MessageType, kind: 'schema' | 'function', message: string) {
    if (msgType === 'received') {
      this.$log.error(message)
      const now = Date.now()
      const previous = this.messageErrorToastAt.get(kind)
      if (previous !== undefined && now - previous < 5000) return
      this.messageErrorToastAt.set(kind, now)
    }
    this.$message.error(message)
  }

  // Show export data dialog
  private handleExportData() {
    this.showExportData = true
  }

  // Show import data dialog
  private handleImportData() {
    this.showImportData = true
  }

  // Show timed message dialog
  private handleTimedMessage() {
    this.showTimedMessage = true
  }

  // Auto subscribe system topic and show dialog
  private async handleSubSystemTopic() {
    const sysTopic: SubscriptionModel = {
      topic: '$SYS/#',
      id: getSubscriptionId(),
      qos: 0,
      createAt: time.getNowDate(),
      disabled: false,
    }
    await this.subListRef.subscribe(sysTopic)
    this.$router.push({ name: 'TrafficMonitor', query: { connectionId: this.record.id } })
  }

  // Subscribe the saved topics of a connection that has just connected, also when another one is shown
  private async resubscribe({ client, record }: OpenedConnection) {
    if (!client.options?.resubscribe) return
    const { subscriptionService } = useServices()
    // The topics can have changed since the client was created
    const saved = await subscriptionService.getSubscriptions(record.id!)
    // All are sent at once: one that is removed or disabled from now on is unsubscribed after that
    await Promise.all(
      saved
        .filter(({ disabled }) => !disabled)
        .map(async (sub) => {
          this.$log.info(`Resubscription in progress for topic: ${sub.topic}`)
          const { error, rejected } = await subscribeTopics(client as MqttClient, sub.topic, sub, record.mqttVersion)
          if (error) this.handleSubTopicError(error.toString(), `Topics: ${sub.topic}`, record)
          for (const { topic, code } of rejected) this.handleSubRejected(topic, code, record)
        }),
    )
  }

  // Show use script dialog
  private handleUseScript() {
    this.showUseScript = true
  }

  // Register connected clients message event listeners
  private setClientsMessageListener() {
    Object.keys(this.activeConnection).forEach((connectionID: string) => {
      const $connection = this.activeConnection[connectionID]
      const { client } = $connection
      const isReconnecting = client.reconnecting && !client.disconnecting
      if (client.connected || isReconnecting) {
        // The client outlives the page, so it may still hold the previous page's pipeline; onMessageArrived
        // replaces it, which keeps exactly one message listener bound to the page that is currently mounted
        this.onMessageArrived(client, connectionID)
      } else {
        // A stopped client has no messages to process; drop any pipeline a previous page left behind
        tearDownMessagePipeline(client)
      }
      this.changeActiveConnection({
        id: connectionID,
        client,
      })
    })
  }

  /** Use a separate prompt when the local notification contains private diagnostic details. */
  private notifyMsgWithAgent(
    msgTitle: string,
    options: {
      prompt?: string
      callback?: () => void
      type?: 'error' | 'warning'
      connection?: ConnectionModel
    } = {},
  ) {
    const { prompt = msgTitle, callback, type = 'error', connection = this.record } = options
    const click = () => {
      this.askAgent(`${this.$tc('agent.promptError')}\n\`\`\`${prompt}\`\`\``, connection)
      notify.close()
      callback?.()
    }
    const notify = this.$notify({
      title: msgTitle,
      message: this.enableAgent
        ? this.$createElement('button', { class: 'notify-agent-button', on: { click } }, 'Ask Agent')
        : '',
      type,
      duration: 4000,
      offset: 30,
    })
  }

  /**
   * Asks Agent a question about this connection and shows the Agent panel. The connection is
   * mentioned, so the Agent reads it with get_connection.
   * @param askMsg The question to ask Agent.
   */
  private askAgent(askMsg: string, connection = this.record) {
    const agentRef = this.toggleAgent()
    if (!agentRef) return
    agentRef.sendMessage({
      content: askMsg,
      attachments: [],
      connections: connection.id ? [{ id: connection.id, name: connection.name }] : [],
    })
  }

  private getAncestorRef(refName: string) {
    let parent = this.$parent
    while (parent) {
      if (parent.$refs[refName]) {
        return parent.$refs[refName]
      }
      parent = parent.$parent
    }
    return null
  }

  private toggleAgent() {
    const agentRef = this.getAncestorRef('agent') as AgentPanel | null
    if (!agentRef) return null
    agentRef.open('float')
    return agentRef
  }

  private handleConnectionSelect(connectionId: string) {
    this.$router.push({ path: `/recent_connections/${connectionId}` })
  }

  private created() {
    this.getConnectionValue(this.curConnectionId)
    this.connectionView = this.createConnectionView()
    connectionBridge.register(this.connectionView)
    globalEventBus.on(AGENT_DATA_CHANGED, this.onAgentDataChanged)
    ipcRenderer.on('searchContent', () => {
      this.handleSearchOpen()
    })
  }

  /** The agent cleared this connection's messages: empty the list without touching the database again */
  private onAgentDataChanged({ domain, connectionId }: AgentDataChangedPayload) {
    if (domain === 'messages' && connectionId === this.curConnectionId) this.resetMessages()
  }

  private resetMessages() {
    this.recordMsgs.list = []
    this.recordMsgs.total = 0
    this.recordMsgs.publishedTotal = 0
    this.recordMsgs.receivedTotal = 0
    this.recordMsgs.page = 1
  }

  /**
   * Exposes this component to the agent. State is read through getters so it always reflects the live values.
   */
  private createConnectionView(): ConnectionView {
    const getConnectionId = (): string => this.curConnectionId
    const getRecord = (): ConnectionModel => this.record
    const publish = (message: PublishDraft, type: PayloadType, options: PublishOptions) =>
      new Promise<void>((resolve, reject) => {
        const onResult = (error?: Error) => (error ? reject(error) : resolve())
        this.publishMessage(message, type, { ...options, onResult }).catch(reject)
      })
    return {
      get connectionId() {
        return getConnectionId()
      },
      get record() {
        return getRecord()
      },
      getClient: (id = this.record.id) => this.clientOf(id),
      isConnecting: (id) => this.isConnecting(id),
      connect: () => this.connect(),
      cancelConnect: (connection) => this.forceCloseTheConnection(connection),
      disconnect: () => this.disconnect(),
      subscribe: (sub) =>
        this.subListRef.subscribe({ disabled: false, createAt: time.getNowDate(), ...sub } as SubscriptionModel),
      unsubscribe: async (topic) => {
        const subList = this.subListRef as unknown as {
          subsList: SubscriptionModel[]
          removeSubscription: (row: SubscriptionModel) => Promise<boolean>
        }
        const row = (subList.subsList ?? []).find((item) => item.topic === topic)
        if (!row) return false
        return subList.removeSubscription(row)
      },
      publish: (message, type, abortSignal) => publish(message, type, { cancelled: () => !!abortSignal?.aborted }),
      startTimedPublish: async (message, type, seconds, abortSignal) => {
        const startId = ++this.timedStartId
        // Opening another connection stops timed publishing as well
        const cancelled = () => !!abortSignal?.aborted || startId !== this.timedStartId
        await publish({ ...message }, type, { timedIndex: 1, cancelled })
        if (cancelled()) {
          throw new Error(
            'The first message was published, but timed publishing did not start: ' +
              'it was stopped or replaced, or another connection was opened.',
          )
        }
        this.notifyTimedMessageSuccess(seconds)
        this.timedSendMessage(seconds, message, type)
      },
      stopTimedPublish: () => this.stopTimedSend(),
      isTimedPublishing: () => this.sendTimeId !== null,
      deleteConnection: (connection) => this.deleteConnection(connection),
      reload: () => new Promise<void>((resolve) => this.$emit('reload', false, false, resolve)),
    }
  }

  private mounted() {
    this.messageScroll = createMessageScroll(
      () => {
        const msgListRef = this.getMsgListRef()
        const msgListDOM = msgListRef?.$el
        if (msgListDOM) {
          msgListRef.loadSwitch = false
          try {
            msgListDOM.scrollTo({ top: msgListDOM.scrollHeight + SCROLL_HEIGHT_COMPENSATION, left: 0 })
            this.followingBottom = true
          } finally {
            msgListRef.loadSwitch = true
          }
        }
      },
      () => this.followingBottom,
    )
    this.topbarResizeObserver = new ResizeObserver(() => this.setMessageListHeight())
    this.topbarResizeObserver.observe(this.$refs.connectionTopbar as HTMLElement)
    this.setMessageListHeight()
    window.addEventListener('resize', this.setMessageListHeight)
  }

  private beforeDestroy() {
    this.messageScroll?.dispose()
    this.messageScroll = undefined
    this.topbarResizeObserver?.disconnect()
    if (this.connectionView) {
      connectionBridge.unregister(this.connectionView)
      this.connectionView = null
    }
    ipcRenderer.removeAllListeners('searchContent')
    globalEventBus.off(AGENT_DATA_CHANGED, this.onAgentDataChanged)
    // The message listeners stay on the clients: leaving the page must not stop receiving and saving
    // messages. The next page instance rebinds them (see onMessageArrived).
    this.stopTimedSend()
    this.forceStopToReconnect()
    window.removeEventListener('resize', this.setMessageListHeight)
  }

  get activeSearchTerms() {
    const terms = []
    if (this.searchParams.payload && this.searchParams.payload.trim()) {
      terms.push(this.searchParams.payload.trim())
    }
    if (this.searchParams.topic && this.searchParams.topic.trim()) {
      terms.push(this.searchParams.topic.trim())
    }
    return terms
  }
}
</script>

<style lang="scss" scoped>
@import '~@/assets/scss/mixins.scss';

.connections-detail {
  .connections-topbar {
    border-bottom: 1px solid var(--color-border-default);
    .connections-info {
      background-color: var(--color-bg-normal);
      .topbar {
        @include flex-space-between;
        min-height: 60px;
        padding: 0 16px;
        border-bottom: 0px;
        -webkit-app-region: drag;
        a {
          -webkit-app-region: no-drag;
        }
      }
      .connection-head {
        display: flex;
        align-items: center;
        min-width: 0;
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
        .connection-select {
          margin-right: 12px;
        }
        .icon-show-connections,
        .icon-collapse {
          font-size: 20px;
        }
        a.show-connections-button {
          color: var(--color-text-title);
          margin-right: 12px;
        }
        .icon-collapse {
          font-weight: bold;
        }
        .connection-message-count {
          margin-left: 12px;
          display: flex;
        }
        @include collapse-btn-transform(0deg, 180deg);
      }
      .connection-tail {
        flex-shrink: 0;
        margin-left: 12px;
        // Center the Agent pill and the icon buttons on the same line as the connection select
        display: flex;
        align-items: center;
        i {
          font-size: 20px;
          color: var(--color-text-title);
          font-weight: 400;
        }
        .remove-script-btn,
        .disconnect-btn,
        .stop-interval-btn {
          margin-right: 16px;
          i {
            color: var(--color-minor-red);
          }
        }
        .edit-btn,
        .connect-btn,
        .agent-btn,
        .new-window-btn,
        .clear-history-btn {
          margin-right: 16px;
        }
        .agent-btn {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          // Same height as the connection select on the left
          height: 28px;
          padding: 0 12px;
          border-radius: 999px;
          border: 1px solid var(--color-border-default);
          background: var(--color-bg-normal);
          color: var(--color-text-title);
          font-size: 13px;
          svg {
            color: var(--color-main-green);
          }
          &:hover {
            border-color: var(--color-main-green);
            color: var(--color-main-green);
          }
        }
        .edit-btn {
          &.disabled {
            cursor: not-allowed;
            color: var(--color-text-light);
          }
        }
      }
      .connection-info {
        padding: 0 16px;
      }
    }
    .connections-search {
      @include flex-space-between;
      padding: 13px 16px 12px 16px;
      height: auto;
      background-color: var(--color-bg-normal);
      ::v-deep .el-input .el-input__inner {
        background: var(--color-bg-primary);
      }
      .content-search {
        margin: 0 19px 0 20px;
      }
      .search-btn {
        color: var(--color-text-default);
        margin-right: 10px;
        .icon-search,
        .el-icon-loading {
          font-size: 18px;
          line-height: 32px;
        }
      }
      .el-icon-circle-close {
        font-size: 16px;
        color: var(--color-text-default);
      }
    }
  }

  .connections-detail-main {
    height: 100%;
    transition: all 0.5s;
    .connections-body {
      position: relative;
      .filter-bar {
        padding: 7px 16px;
        background: var(--color-bg-normal);
        border-bottom: 1px solid var(--color-border-default);
        box-shadow: #00000010 0px 2px 4px;
        position: fixed;
        right: 0;
        z-index: 1;
        transition: all 0.4s;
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
            ::v-deep .el-input__inner {
              padding: 4px 10px;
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
      z-index: 3;
    }
  }
}
</style>

<style lang="scss">
// Rendered in poppers appended to body, outside this component's root.
.message-popover {
  .popover-item {
    margin-top: 10px;
    &:last-child {
      margin-bottom: 0px;
    }
    label,
    span {
      color: var(--color-text-default);
    }
    label {
      margin-right: 8px;
    }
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
