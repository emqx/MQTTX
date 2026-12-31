<template>
  <div class="connections">
    <transition name="slide">
      <div v-show="showConnectionList" class="left-list">
        <ConnectionsList ref="connectionList" @delete="onDelete" @reload="loadData(true, false)" />
      </div>
    </transition>
    <div class="connections-view">
      <template v-if="isLoadingData">
        <el-skeleton
          class="connection-skeleton-page"
          :row="8"
          animated
          :style="{
            marginLeft: showConnectionList ? '370px' : '96px',
          }"
        />
      </template>
      <template v-else>
        <EmptyPage
          v-if="isEmpty && !oper"
          :btn-title="$t('connections.newConnections')"
          :click-method="toCreateConnection"
          @quick-connect="quickConnect"
        />
        <template v-else>
          <ConnectionForm v-if="oper" ref="connectionForm" :oper="oper" @connect="onConnect" @refresh="loadData" />
          <ConnectionsDetail
            v-show="!oper"
            ref="connectionsDetail"
            :record="currentConnection"
            @reload="loadData"
            @delete="loadData(true, true)"
          />
        </template>
      </template>
    </div>
  </div>
</template>

<script lang="ts">
import { Component, Vue, Watch } from 'vue-property-decorator'
import { Action, Getter } from 'vuex-class'
import EmptyPage from '@/components/EmptyPage.vue'
import ConnectionsList from './ConnectionsList.vue'
import ConnectionsDetail from './ConnectionsDetail.vue'
import useServices from '@/database/useServices'
import { getDefaultRecord } from '@/utils/mqttUtils'
import time from '@/utils/time'

@Component({
  components: {
    ConnectionsList,
    ConnectionsDetail,
    ConnectionForm: () => import(/* webpackChunkName: "connection-form" */ './ConnectionForm.vue'),
    EmptyPage,
  },
})
export default class Connections extends Vue {
  @Getter('showConnectionList') private showConnectionList!: boolean

  @Action('SET_CURRENT_CONNECTION_ID') private setCurrentConnectionId!: (id: string) => void
  @Action('CHANGE_ACTIVE_CONNECTION') private changeActiveConnection!: (payload: Client) => void
  @Action('SET_DATABASE_FAIL_MESSAGE') private setDatabaseFailMessage!: ({
    connectDatabaseFailMessage,
  }: {
    connectDatabaseFailMessage: string
  }) => void

  private isEmpty = false
  private isLoadingData = true
  private isQuickConnecting = false
  public currentConnection: ConnectionModel = { ...getDefaultRecord() }

  @Watch('$route.params.id')
  private handleIdChanged(val: string) {
    const connectionsDetailRef: ConnectionsDetail = this.$refs.connectionsDetail as ConnectionsDetail
    if (connectionsDetailRef) {
      connectionsDetailRef.stopTimedSend()
    }
    if (val === '0' || val === undefined) {
      return
    }
    const isFirstLoad = this.isEmpty && val !== '0'
    this.loadData(false, isFirstLoad)
  }

  @Watch('oper')
  private handleOperChange(val: string | undefined) {
    if (val === undefined) {
      setTimeout(() => {
        const connectionsDetailRef: ConnectionsDetail | undefined = this.$refs.connectionsDetail as ConnectionsDetail
        if (connectionsDetailRef !== undefined) {
          connectionsDetailRef.setMessageListHeight()
        }
      }, 500)
    } else if (val === 'edit') {
      // Stop reconnecting with the old config while the connection is being edited
      const connectionsDetailRef: ConnectionsDetail | undefined = this.$refs.connectionsDetail as ConnectionsDetail
      if (connectionsDetailRef !== undefined) {
        connectionsDetailRef.forceStopToReconnect()
      }
    }
  }

  get oper(): string | Array<string | null> {
    return this.$route.query.oper
  }

  get connectionId(): string {
    return this.$route.params.id
  }

  private async loadDetail(id: string): Promise<void> {
    // Connection ID only needs to be set for non-new connections.
    if (id !== '0') {
      this.setCurrentConnectionId(id)
    }
    const { connectionService } = useServices()
    const res = await connectionService.get(id)
    // The user can open another connection while this one loads
    if (res && id === this.connectionId) {
      this.currentConnection = res
    }
  }

  private async loadData(shouldLoadLatest = false, firstLoad = false, callback?: () => void): Promise<void> {
    try {
      if (firstLoad) {
        this.isLoadingData = true
      }
      const { connectionService } = useServices()
      const tree = await this.refreshConnectionList(firstLoad)
      const hasConnection = (nodes: ConnectionModelTree[]): boolean =>
        nodes.some((node) => !node.isCollection || hasConnection(node.children || []))
      const hasConnections = hasConnection(tree)
      this.isLoadingData = false
      if (hasConnections && shouldLoadLatest) {
        const latestId = await connectionService.getLeatestId()
        this.$router.push({ path: `/recent_connections/${latestId}` })
      }
      if (hasConnections && this.connectionId !== 'create') {
        this.isEmpty = false
        await this.loadDetail(this.connectionId)
      } else {
        if (this.oper === 'edit') {
          this.$router.push({ path: '/recent_connections' })
        }
        this.isEmpty = true
      }
    } catch (error) {
      const err = error as any
      this.$log.error(`Failed to load data: ${JSON.stringify(err, null, 2)}`)
      if (err.code === 'SQLITE_ERROR') {
        this.setDatabaseFailMessage({ connectDatabaseFailMessage: `Failed to load data: ${error}` })
      }
    } finally {
      callback && callback()
    }
  }

  private toCreateConnection() {
    this.$router.push({ path: '/recent_connections/0?oper=create' })
  }

  private async quickConnect() {
    if (this.isQuickConnecting) {
      return
    }
    this.isQuickConnecting = true
    try {
      const { connectionService } = useServices()
      const now = time.getNowDate()
      const res = await connectionService.create({
        ...getDefaultRecord(),
        name: 'broker.emqx.io',
        parentId: null,
        createAt: now,
        updateAt: now,
      })
      if (!res?.id) {
        throw new Error('no connection id returned')
      }
      this.changeActiveConnection({ id: res.id, client: { connected: false } })
      this.$router.push(`/recent_connections/${res.id}`)
      this.onConnect()
    } catch (error) {
      this.$message.error(this.$tc('common.createfailed'))
      this.$log.error(`Failed to create a connection for the public broker: ${error}`)
    } finally {
      this.isQuickConnecting = false
    }
  }

  private async onConnect() {
    this.isEmpty = false
    await this.loadData()
    setTimeout(() => {
      const connectionsDetailRef = this.$refs.connectionsDetail as ConnectionsDetail
      connectionsDetailRef.connect()
    }, 500)
  }

  private onDelete(data: ConnectionModel) {
    const connectionsDetailRef = this.$refs.connectionsDetail as ConnectionsDetail
    connectionsDetailRef.removeConnection(data)
  }

  private refreshConnectionList(firstLoad = false) {
    const connectionListRef = this.$refs.connectionList as ConnectionsList
    if (firstLoad && connectionListRef.initialLoad) {
      const initialLoad = connectionListRef.initialLoad
      connectionListRef.initialLoad = null
      return initialLoad
    }
    return connectionListRef.loadData(firstLoad)
  }

  private mounted() {
    this.loadData(false, true)
  }
}
</script>

<style lang="scss">
@import '~@/assets/scss/connections.scss';
</style>
