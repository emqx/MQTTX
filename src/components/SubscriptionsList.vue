<template>
  <div>
    <el-card
      shadow="never"
      class="subscriptions-list-view"
      :style="{
        top,
        left: leftValue,
      }"
    >
      <div slot="header" class="clearfix">
        <el-button class="btn new-subs-btn" icon="el-icon-plus" plain type="outline" size="mini" @click="openDialog">
          {{ $t('connections.newSubscription') }}
        </el-button>
      </div>
      <div
        v-for="(sub, index) in subsList"
        :key="index"
        :class="[
          'topics-item',
          {
            active: sub.topic === activeTopic,
            disabled: sub.disabled,
          },
        ]"
        :style="{
          background: `${sub.color}${TOPIC_TINT_ALPHA}`,
        }"
        @click="handleClickTopic(sub)"
        @contextmenu.prevent="handleContextMenu(sub, $event)"
      >
        <div
          :style="{
            background: sub.color,
          }"
          class="topics-color-line"
        ></div>
        <el-popover placement="top" trigger="hover" popper-class="topic-tooltip" :open-delay="600">
          <div class="topic-tooltip-content">
            <div :class="{ invisible: copySuccess }">
              <p v-if="sub.alias">{{ $t('connections.alias') }}: {{ sub.alias }}</p>
              <p>Topic: {{ sub.topic }}</p>
              <p v-if="sub.subscriptionIdentifier">
                {{ $tc('connections.subscriptionIdentifier') }}: {{ sub.subscriptionIdentifier }}
              </p>
              <template v-if="Object.keys(sub.userProperties || {}).length">
                <p class="props-title">{{ $tc('connections.userProperties') }}:</p>
                <p
                  v-for="(prop, propIndex) in userPropertiesList(sub.userProperties)"
                  :key="propIndex"
                  class="prop-row"
                >
                  {{ prop.key }}:
                  <span :class="{ 'empty-value': prop.value === '' }">{{
                    prop.value === '' ? '(empty)' : prop.value
                  }}</span>
                </p>
              </template>
            </div>
            <p v-if="copySuccess" class="copied">{{ $tc('connections.topicCopied') }}</p>
          </div>
          <a
            slot="reference"
            v-clipboard:copy="sub.topic"
            v-clipboard:success="onCopySuccess"
            href="javascript:;"
            class="topic"
            :aria-label="sub.alias || sub.topic"
            :style="{
              color: topicTextColor(sub.color, theme),
            }"
            @click.stop="stopClick"
          >
            <MiddleEllipsis :text="sub.alias || sub.topic" />
          </a>
        </el-popover>
        <span class="qos">QoS {{ sub.qos }}</span>
        <a href="javascript:;" class="close" @click.stop="removeSubscription(sub)">
          <i :class="unsubLoading ? 'el-icon-loading' : 'el-icon-close'"></i>
        </a>
      </div>
    </el-card>
    <contextmenu :visible.sync="showContextmenu" v-bind="contextmenuConfig">
      <a href="javascript:;" class="context-menu__item" @click="handleTopicEdit">
        <i class="iconfont icon-edit"></i><span class="label-gap">{{ $t('common.edit') }}</span>
      </a>
      <a
        v-if="!getTopicDisabled()"
        href="javascript:;"
        class="context-menu__item danger"
        @click="setTopicDisabled(true)"
      >
        <i class="el-icon-remove-outline"></i><span class="label-gap">{{ $t('common.disable') }}</span>
      </a>
      <a v-else href="javascript:;" class="context-menu__item" @click="setTopicDisabled(false)">
        <i class="el-icon-circle-check"></i><span class="label-gap">{{ $t('common.enable') }}</span>
      </a>
    </contextmenu>

    <!-- New subscription dialog -->
    <my-dialog
      :title="isEdit ? $t('connections.editSubscription') : $t('connections.newSubscription')"
      :visible.sync="showDialog"
      :confirmLoading="subLoading"
      :top="record.mqttVersion === '5.0' ? '32px' : '15vh'"
      width="530px"
      class="topic-dialog"
      @confirm="saveSubs"
      @close="resetSubs"
      @keyupEnter="saveSubs"
    >
      <el-popover
        popper-class="sub-info-popover"
        placement="top-start"
        :title="autoResub ? $t('connections.enabledAutoResub') : $t('connections.disabledAutoResub')"
        width="410"
        trigger="hover"
        :content="autoResub ? $t('connections.enabledAutoResubDesc') : $t('connections.disabledAutoResubDesc')"
      >
        <a slot="reference" href="javascript:;" class="sub-info-tooltip">
          <i class="el-icon-warning-outline"></i>
        </a>
      </el-popover>
      <el-row :gutter="20">
        <el-form ref="form" :model="subRecord" :rules="rules">
          <el-col :span="24">
            <el-form-item label="Topic" prop="topic">
              <el-tooltip
                v-if="!isEdit && multiTopics"
                class="topic-info-tooltip"
                placement="top-start"
                :effect="theme !== 'light' ? 'light' : 'dark'"
                :content="$t('connections.topicTips')"
              >
                <a href="javascript:;" class="icon-oper">
                  <i class="el-icon-warning-outline"></i>
                </a>
              </el-tooltip>
              <el-input
                v-model="topicInput"
                type="textarea"
                placeholder="testtopic/#"
                size="small"
                @keydown.enter.native.prevent
                @keyup.enter.native.prevent
              >
              </el-input>
              <div v-if="topicHasWhitespace" class="topic-whitespace-hint">
                <span class="topic-whitespace-label">{{ $t('connections.topicWhitespaceHint') }}</span>
                <span class="topic-whitespace-marker">
                  <span
                    v-for="(part, index) in topicWhitespaceParts"
                    :key="index"
                    :class="{ 'space-marker': part.isSpace }"
                    >{{ part.text }}</span
                  >
                </span>
              </div>
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="QoS" prop="qos">
              <span class="qos-tip">{{ $t(`connections.qos${subRecord.qos}`) }}</span>
              <el-select class="qos-select" v-model="subRecord.qos" size="small">
                <el-option v-for="qos in qosOption" :key="qos" :label="qos" :value="qos">
                  <span style="float: left">{{ qos }}</span>
                  <span style="float: right; color: #8492a6; font-size: 13px">{{ $t(`connections.qos${qos}`) }}</span>
                </el-option>
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item :label="$t('connections.color')">
              <el-color-picker v-model="topicColor" size="mini" color-format="hex" :predefine="predefineColors">
              </el-color-picker>
              <el-input v-model="topicColor" size="small" placeholder="#34c388">
                <i slot="suffix" :title="$t('common.refresh')" class="el-icon-refresh" @click="setColor"> </i>
              </el-input>
            </el-form-item>
          </el-col>
          <el-col :span="24">
            <el-form-item :label="$t('connections.alias')">
              <el-tooltip
                v-if="!isEdit && multiTopics"
                class="topic-info-tooltip"
                placement="top-start"
                :effect="theme !== 'light' ? 'light' : 'dark'"
                :content="$t('connections.aliasTip')"
              >
                <a href="javascript:;" class="icon-oper">
                  <i class="el-icon-warning-outline"></i>
                </a>
              </el-tooltip>
              <el-input
                v-model.trim="subRecord.alias"
                type="textarea"
                size="small"
                @keydown.enter.native.prevent
                @keyup.enter.native.prevent
              >
              </el-input>
            </el-form-item>
          </el-col>
          <!-- MQTT 5.0 -->
          <template v-if="record.mqttVersion === '5.0'">
            <div class="topic-mqtt5">
              <el-col :span="24">
                <el-form-item
                  label-width="180px"
                  :label="$t('connections.subscriptionIdentifier')"
                  prop="subscriptionIdentifier"
                >
                  <el-input size="small" type="number" v-model.number="subRecord.subscriptionIdentifier"> </el-input>
                </el-form-item>
              </el-col>
              <el-col :span="24">
                <el-form-item label-width="180px" :label="$t('connections.noLocal')" prop="nl">
                  <el-radio-group v-model="subRecord.nl">
                    <el-radio :label="true">true</el-radio>
                    <el-radio :label="false">false</el-radio>
                  </el-radio-group>
                </el-form-item>
              </el-col>
              <el-col :span="24">
                <el-form-item label-width="180px" :label="$t('connections.retainAsPublished')" prop="rap">
                  <el-radio-group v-model="subRecord.rap">
                    <el-radio :label="true">true</el-radio>
                    <el-radio :label="false">false</el-radio>
                  </el-radio-group>
                </el-form-item>
              </el-col>
              <el-col :span="24">
                <el-form-item label-width="180px" :label="$t('connections.retainHandling')" prop="rh">
                  <el-select v-model="subRecord.rh" size="small">
                    <el-option
                      v-for="retainOps in retainHandling"
                      :key="retainOps"
                      :label="retainOps"
                      :value="retainOps"
                    >
                    </el-option>
                  </el-select>
                </el-form-item>
              </el-col>
              <el-col :span="24">
                <KeyValueEditor :title="$t('connections.userProperties')" v-model="subRecord.userProperties" />
              </el-col>
            </div>
          </template>
        </el-form>
      </el-row>
    </my-dialog>
  </div>
</template>

<script lang="ts">
import { Component, Vue, Prop } from 'vue-property-decorator'
import { MqttClient } from 'mqtt'
import { Getter, Action } from 'vuex-class'
import VueI18n from 'vue-i18n'
import _ from 'lodash'
import { defineColors, getRandomColor, topicTextColor, TOPIC_TINT_ALPHA } from '@/utils/colors'
import LeftPanel from '@/components/LeftPanel.vue'
import MyDialog from '@/components/MyDialog.vue'
import Contextmenu from '@/components/Contextmenu.vue'
import KeyValueEditor from '@/components/KeyValueEditor.vue'
import MiddleEllipsis from '@/components/MiddleEllipsis.vue'
import useServices from '@/database/useServices'
import time from '@/utils/time'
import { getSubscriptionId } from '@/utils/idGenerator'
import getContextmenuPosition from '@/utils/getContextmenuPosition'
import { LeftValues } from '@/utils/styles'
import { hasPersistentSession, subscribeTopics, SubscribeResult } from '@/utils/subscriptionUtils'
import type { OpenedConnection } from '@/utils/ai/agent/connectionBridge'
import type { SubscriptionsChange } from '@/database/services/SubscriptionService'

@Component({
  components: {
    LeftPanel,
    MyDialog,
    Contextmenu,
    KeyValueEditor,
    MiddleEllipsis,
  },
})
export default class SubscriptionsList extends Vue {
  @Prop({ required: true }) public record!: ConnectionModel
  @Prop({ type: String, default: '' }) public activeTopic!: string
  @Prop({ type: String, default: '40px' }) public top!: string

  @Action('CHANGE_SUBSCRIPTIONS') private changeSubs!: (payload: Subscriptions) => void

  @Getter('currentTheme') private theme!: Theme
  @Getter('multiTopics') private multiTopics!: boolean
  @Getter('activeConnection') private activeConnection!: ActiveConnection
  @Getter('showConnectionList') private showConnectionList!: boolean
  @Getter('autoResub') private autoResub!: boolean
  @Getter('topicWhitespaceDetection') private topicWhitespaceDetection!: boolean

  private topicTextColor = topicTextColor
  private TOPIC_TINT_ALPHA = TOPIC_TINT_ALPHA
  private topicColor = ''
  get client(): Partial<MqttClient> {
    const { id } = this.record
    return (id && this.activeConnection[id]?.client) || { connected: false }
  }
  public showDialog = false
  private subRecord: SubscriptionModel = {
    id: getSubscriptionId(),
    topic: 'testtopic/#',
    qos: 0,
    disabled: false,
    createAt: time.getNowDate(),
    alias: '',
    nl: false,
    rap: false,
    rh: 0,
    subscriptionIdentifier: undefined,
    userProperties: undefined,
  }
  private retainHandling: RetainHandlingList = [0, 1, 2]
  private qosOption: QoSList = [0, 1, 2]
  private copySuccess = false
  private subLoading = false
  private unsubLoading = false
  private showContextmenu = false
  private contextmenuConfig: ContextmenuModel = {
    top: 0,
    left: 0,
  }
  private isEdit = false
  private selectedTopic: SubscriptionModel | null = null

  get rules() {
    return {
      topic: { required: true, message: this.$t('common.inputRequired') },
      qos: { required: true, message: this.$t('common.selectRequired') },
    }
  }

  get topicInput(): string {
    return this.subRecord.topic
  }

  set topicInput(value: string) {
    this.subRecord.topic = this.topicWhitespaceDetection ? value : value.trim()
  }

  get topicHasWhitespace(): boolean {
    return this.topicWhitespaceDetection && /\s/.test(this.subRecord.topic)
  }

  get topicWhitespaceParts(): Array<{ text: string; isSpace: boolean }> {
    return Array.from(this.subRecord.topic).map((char) => {
      const isSpace = /\s/.test(char)
      return {
        text: isSpace ? '␣' : char,
        isSpace,
      }
    })
  }

  get predefineColors(): string[] {
    return defineColors
  }

  get leftValue(): string {
    return this.showConnectionList ? LeftValues.Show : LeftValues.Hide
  }

  get subsList(): SubscriptionModel[] {
    return this.record.subscriptions
  }

  private setColor() {
    this.topicColor = getRandomColor()
  }

  private setNewSubscribeId() {
    this.subRecord.id = getSubscriptionId()
    this.subRecord.createAt = time.getNowDate()
  }

  private getSubForm() {
    return this.$refs.form as VueForm
  }

  private getBorderColor(): string {
    let $index: number = this.subsList.length
    const lastSubs: SubscriptionModel = this.subsList[$index - 1]

    if ($index === 0) {
      return this.predefineColors[0]
    }
    const subIndex = this.predefineColors.findIndex((color) => color === lastSubs.color)
    if (this.predefineColors[subIndex + 1]) {
      $index = subIndex + 1
    } else {
      $index = 0
    }
    return this.predefineColors[$index]
  }

  private openDialog() {
    if (!this.client || !this.client.connected) {
      this.$notify({
        title: this.$tc('connections.notConnect'),
        message: '',
        type: 'error',
        duration: 3000,
        offset: 30,
      })
      return false
    }
    this.resetSubs()
    this.setColor()
    this.setNewSubscribeId()
    this.isEdit = false
    this.showDialog = true
  }

  private saveSubs(): void | boolean {
    this.subRecord.topic = this.subRecord.topic.replace(/[\r\n]+/g, '')
    this.subRecord.alias = this.subRecord.alias?.replace(/[\r\n]+/g, '') || ''
    const form = this.getSubForm()
    form.validate(async (valid: boolean) => {
      if (!valid) {
        return false
      }
      this.subLoading = true
      this.subRecord.color = this.topicColor || this.getBorderColor()
      if (!this.isEdit) {
        await this.subscribeFromDialog(this.subRecord)
      } else {
        this.updateSub()
      }
    })
  }

  /** The topics to save once the broker has accepted them. The dialog can hold another one by then */
  private toSubscriptions({ topic, alias, id, color, ...options }: SubscriptionModel): SubscriptionModel[] {
    const topics = this.multiTopics ? [...new Set(topic.split(','))].filter(Boolean) : [topic]
    const aliases = this.multiTopics ? alias?.split(',') : [alias]
    return topics.map((topic, index) => ({
      ...options,
      topic,
      alias: aliases?.[index],
      id: (index === 0 && id) || getSubscriptionId(),
      color: (index === 0 && color) || getRandomColor(),
    }))
  }

  /** Add topics, or update the options of the ones that are in the list already */
  private addTopics(subscriptions: SubscriptionModel[], topics: SubscriptionModel[]): SubscriptionModel[] {
    const updated = subscriptions.map((sub) => {
      const again = topics.find(({ topic }) => topic === sub.topic)
      if (!again) return sub
      const { qos, nl, rap, rh, subscriptionIdentifier, userProperties } = again
      return { ...sub, qos, nl, rap, rh, subscriptionIdentifier, userProperties }
    })
    return [...updated, ...topics.filter(({ topic }) => !subscriptions.some((sub) => sub.topic === topic))]
  }

  public async subscribe(
    sub: SubscriptionModel,
    { client, record }: OpenedConnection = this,
    enable = false,
  ): Promise<SubscribeResult> {
    if (!client.subscribe) return { accepted: [], rejected: [] }

    const subscriptions = this.toSubscriptions(sub)
    const topics = subscriptions.map(({ topic }) => topic)
    const result = await subscribeTopics(client as MqttClient, topics, sub, record.mqttVersion)
    const { error, accepted, rejected } = result
    if (error) {
      this.$emit('onSubError', error.toString(), `Topics: ${JSON.stringify(topics)}`, record)
      this.$log.error(`Error subscribing to topic: ${error}`)
    }
    for (const { topic, code } of rejected) {
      setTimeout(() => this.$emit('onSubRejected', topic, code, record), 0)
    }
    if (accepted.length) {
      const added = subscriptions.filter(({ topic }) => accepted.includes(topic))
      await this.changeSubscriptions(record, (saved) =>
        enable ? this.setSubsDisable(saved, sub.topic, false) : this.addTopics(saved, added),
      )
      this.$log.info(`Successfully subscribed to topic: ${accepted}`)
    } else if (rejected.length) {
      // Rejected topics report their error on a timer; callers expect the error before subscribe() resolves
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    return result
  }

  /** Only its own request closes the dialog, not one that the Agent sends while the user types */
  private async subscribeFromDialog(sub: SubscriptionModel, connection?: OpenedConnection) {
    try {
      const { accepted } = await this.subscribe(sub, connection)
      if (accepted.length) this.showDialog = false
    } finally {
      this.subLoading = false
    }
  }

  /** Change the topics of a connection, in the list and in the database. Another one can be shown by now */
  private async changeSubscriptions({ id }: ConnectionModel, change: SubscriptionsChange) {
    let shown: ConnectionModel | undefined
    const changeShown = () => {
      if (this.record.id !== id || this.record === shown) return
      shown = this.record
      shown.subscriptions = change(shown.subscriptions)
    }
    changeShown()
    if (!id) return
    const { subscriptionService } = useServices()
    const subscriptions = await subscriptionService.changeSubscriptions(id, change)
    // It can be opened or loaded again in the meantime, with the topics from before the change
    changeShown()
    this.changeSubs({ id, subscriptions })
  }

  private async updateSub() {
    if (!this.selectedTopic) {
      this.subLoading = false
      return
    }
    const selectedTopic = this.selectedTopic
    const connection: OpenedConnection = { client: this.client, record: this.record }
    const edited = { ...this.subRecord }
    const { disabled } = edited
    const res = await this.unsubscribe({ ...selectedTopic, disabled }, disabled)
    if (!res) {
      this.subLoading = false
      return
    }
    if (!disabled) {
      await this.subscribeFromDialog(edited, connection)
      return
    }
    await this.changeSubscriptions(connection.record, (subscriptions) =>
      subscriptions.map((sub) => (sub.id === selectedTopic.id ? edited : sub)),
    )
    this.showDialog = false
    this.subLoading = false
  }

  private unsubscribe(row: SubscriptionModel, disable?: boolean): Promise<boolean> {
    return new Promise((resolve, reject) => {
      if (!this.client || !this.client.connected) {
        this.$notify({
          title: this.$tc('connections.notConnect'),
          message: '',
          type: 'error',
          duration: 3000,
          offset: 30,
        })
        resolve(false)
        return false
      }
      this.unsubLoading = true
      const { topic } = row
      const { client, record } = this
      if (client.unsubscribe) {
        client.unsubscribe(topic, async (error) => {
          this.unsubLoading = false
          if (error) {
            this.$emit('onSubError', error.toString(), `Topic: ${topic}`, record)
            resolve(false)
            return false
          }
          if (record.id) {
            await this.removeLocalSubscription(record, row, disable)
            this.$log.info(`Unsubscribe topic: ${topic}`)
            resolve(true)
            return true
          }
          resolve(false)
          return false
        })
      } else {
        resolve(false)
      }
    })
  }

  // Remove or disable a subscription, also while disconnected unless the broker keeps it in a persistent session
  public async removeSubscription(row: SubscriptionModel, disable?: boolean): Promise<boolean> {
    if (this.client?.connected) {
      return this.unsubscribe(row, disable)
    }
    if (hasPersistentSession(this.record)) {
      this.$notify({
        title: this.$tc('connections.persistentSessionUnsubscribe'),
        message: '',
        type: 'warning',
        duration: 3000,
        offset: 30,
      })
      return false
    }
    // A reconnecting client resubscribes its cached topics; this drops the topic and queues an UNSUBSCRIBE ahead of that
    if (this.client?.reconnecting && !this.client.disconnecting) {
      this.client.unsubscribe?.(row.topic)
    }
    await this.removeLocalSubscription(this.record, row, disable)
    return true
  }

  private async removeLocalSubscription(
    record: ConnectionModel,
    { topic, disabled }: SubscriptionModel,
    disable?: boolean,
  ) {
    await this.changeSubscriptions(record, (subscriptions) =>
      disable
        ? this.setSubsDisable(subscriptions, topic, disabled)
        : subscriptions.filter((sub) => sub.topic !== topic),
    )
    this.$log.info(`${disable ? 'Disabled' : 'Removed'} topic: ${topic}`)
  }

  private resetSubs() {
    const form = this.getSubForm()
    form?.clearValidate()
    form?.resetFields()
    this.subLoading = false
    this.subRecord.topic = 'testtopic/#'
    this.subRecord.qos = 0
    this.subRecord.alias = ''
    this.subRecord.nl = false
    this.subRecord.rap = false
    this.subRecord.rh = 0
    this.subRecord.subscriptionIdentifier = undefined
    this.subRecord.userProperties = undefined
    this.subRecord.disabled = false
    this.selectedTopic = null
  }

  private setSubsDisable(subscriptions: SubscriptionModel[], topic: string, disabled: boolean) {
    return subscriptions.map((sub) => (sub.topic === topic ? { ...sub, disabled } : sub))
  }

  private onCopySuccess() {
    this.copySuccess = true
    setTimeout(() => {
      this.copySuccess = false
    }, 1500)
  }

  private stopClick(): boolean {
    return true
  }

  private handleClickTopic(item: SubscriptionModel) {
    if (item.disabled) return
    this.$emit('onClickTopic', item)
  }

  private handleContextMenu(row: SubscriptionModel, event: MouseEvent) {
    if (!this.showContextmenu) {
      const { x, y } = getContextmenuPosition(event as MouseEvent, 110, 90)
      this.contextmenuConfig.left = x
      this.contextmenuConfig.top = y
      this.showContextmenu = true
      this.selectedTopic = row
    } else {
      this.showContextmenu = false
    }
  }

  private handleTopicEdit() {
    this.showContextmenu = false
    if (!this.client || !this.client.connected) {
      this.$notify({
        title: this.$tc('connections.notConnect'),
        message: '',
        type: 'error',
        duration: 3000,
        offset: 30,
      })
      return
    }
    this.isEdit = true
    this.showDialog = true
    this.setColor()
    this.setNewSubscribeId()
    if (this.selectedTopic) {
      this.subRecord = _.cloneDeep(this.selectedTopic)
      this.topicColor = this.selectedTopic.color || getRandomColor()
    }
  }

  private userPropertiesList(
    userProperties: NonNullable<SubscriptionModel['userProperties']>,
  ): { key: string; value: string }[] {
    return Object.entries(userProperties).flatMap(([key, value]) =>
      (Array.isArray(value) ? value : [value]).map((item) => ({ key, value: item })),
    )
  }

  private getTopicDisabled() {
    return this.selectedTopic?.disabled
  }

  private async setTopicDisabled(disable: boolean) {
    this.showContextmenu = false
    if (!this.selectedTopic) {
      return
    }
    if (disable) {
      await this.removeSubscription({ ...this.selectedTopic, disabled: true }, true)
      return
    }
    if (!this.client || !this.client.connected) {
      this.$notify({
        title: this.$tc('connections.notConnect'),
        message: '',
        type: 'error',
        duration: 3000,
        offset: 30,
      })
      return
    }
    await this.subscribe(this.selectedTopic, undefined, true)
  }
}
</script>

<style lang="scss">
@import '~@/assets/scss/variable.scss';
@import '~@/assets/scss/mixins.scss';

.subscriptions-list-view {
  position: fixed;
  z-index: 1;
  width: 230px;
  background: var(--color-bg-normal);
  border-radius: 0;
  top: 0;
  bottom: 0;
  padding-bottom: 42px;
  border-bottom: 0px;
  &.el-card {
    border-top: 0px;
    border-left: 0px;
  }
  .el-card__header {
    border-bottom: none;
    text-align: center;
    position: relative;
    padding: 12px 16px;
    .hide-btn {
      font-size: 20px;
      position: absolute;
      top: 15px;
      right: 0px;
    }
    .new-subs-btn {
      width: 100%;
      height: 36px;
      border-radius: 8px;
      border: 1px solid var(--color-main-green);
      color: var(--color-main-green);
      background: transparent;
      transition: all 0.25s cubic-bezier(0.4, 0, 0.2, 1);
      &:hover {
        background: var(--color-light-green);
      }
      &:active {
        transform: scale(0.98);
      }
    }
  }
  .el-card__body {
    padding: 6px 16px;
    height: 100%;
    overflow-x: hidden;
    overflow-y: hidden;
    &:hover {
      overflow-y: overlay;
    }
    .topics-item {
      cursor: pointer;
      color: var(--color-text-title);
      padding: 0px 8px;
      height: 46px;
      line-height: 46px;
      margin-bottom: 8px;
      position: relative;
      top: 0px;
      clear: both;
      border-radius: 8px;
      -moz-user-select: none;
      -khtml-user-select: none;
      user-select: none;
      transition: all 0.2s cubic-bezier(0.4, 0, 0.2, 1);
      animation: subItem 0.25s cubic-bezier(0.4, 0, 0.2, 1);
      box-shadow: 0 1px 3px rgba(0, 0, 0, 0.06), 0 1px 2px rgba(0, 0, 0, 0.04);
      &:hover {
        transform: translateX(2px);
        box-shadow: 0 2px 6px rgba(0, 0, 0, 0.08), 0 1px 3px rgba(0, 0, 0, 0.06);
      }
      &.active {
        background: var(--color-bg-dark) !important;
        box-shadow: none;
        .topic,
        .qos {
          color: var(--color-text-active) !important;
        }
        .topics-color-line {
          background: var(--color-text-active) !important;
        }
      }
      &.disabled {
        background: transparent !important;
        border: 1px solid var(--color-border-default);
        box-shadow: none;
        cursor: not-allowed;
        &:hover {
          transform: none;
          box-shadow: none;
        }
        .topic,
        .qos {
          color: var(--color-text-light) !important;
        }
        .topics-color-line {
          background: var(--color-border-default) !important;
        }
      }
      .topics-color-line {
        margin-right: 3px;
        display: inline-block;
        width: 4px;
        height: 24px;
        vertical-align: top;
        border-radius: 8px;
        position: relative;
        top: 50%;
        transform: translateY(-50%);
        transition: height 0.2s ease;
      }
      &:hover .topics-color-line {
        height: 32px;
      }
      &.active .topics-color-line,
      &.active:hover .topics-color-line {
        height: 24px;
      }
      .topic {
        max-width: calc(100% - 55px);
        margin-left: 5px;
        display: inline-block;
        overflow: hidden;
      }
      .qos {
        float: right;
        color: var(--color-text-light);
      }
      .close {
        display: none;
        border-radius: 50%;
        background: var(--color-minor-red);
        position: absolute;
        right: -5px;
        top: -5px;
        width: 18px;
        height: 18px;
        text-align: center;
        line-height: 18px;
        transition: transform 0.15s ease;
        &:hover {
          transform: scale(1.1);
        }
        .el-icon-close,
        .el-icon-loading {
          color: var(--color-text-active);
          font-size: 10px;
        }
      }
      &:hover {
        .close {
          display: inline;
        }
      }
    }
  }
  @keyframes subItem {
    from {
      opacity: 0;
      transform: translateY(8px);
    }
    to {
      opacity: 1;
      transform: translateY(0);
    }
  }
}
.topic-dialog {
  .el-dialog__header {
    padding-left: 44px;
  }
  .el-dialog__body {
    padding: 20px 20px 0 20px;
    .qos-tip {
      position: absolute;
      top: 40px;
      right: 36px;
    }
    .sub-info-tooltip {
      font-size: 14px;
      position: absolute;
      top: 17px;
      color: var(--color-text-default);
      &:hover {
        color: var(--color-main-green);
      }
    }
    .qos-select {
      .el-input .el-input__inner {
        background: transparent;
      }
    }
    .el-color-picker {
      position: absolute;
      right: 0;
      top: 6px;
    }
    .topic-mqtt5-title {
      margin: 0 0 10px 10px;
    }
    .topic-mqtt5 {
      .el-form-item {
        margin-bottom: 8px;
        .el-form-item__label {
          text-align: left;
        }
      }
    }
    @include collapse-btn-icon;
    @include collapse-btn-transform(0deg, 180deg);
    .icon-oper {
      color: var(--color-text-default);
      float: right;
      &:hover {
        color: var(--color-main-green);
      }
    }
    .topic-whitespace-hint {
      position: relative;
      margin-top: 16px;
      padding: 12px 10px 8px;
      border: 1px dashed var(--color-border-default);
      border-radius: 6px;
      background: var(--color-bg-normal);
      color: var(--color-text-light);
      font-size: 11px;
      line-height: 14px;
      white-space: pre-wrap;
      word-break: break-word;

      .topic-whitespace-label {
        position: absolute;
        top: 4px;
        right: 8px;
        padding: 0 4px;
        background: var(--color-bg-normal);
        font-size: 12px;
        color: var(--color-text-light);
        opacity: 0.75;
      }

      .topic-whitespace-marker {
        display: block;
        margin-top: 10px;
        color: var(--color-text-default);
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'Courier New', monospace;

        .space-marker {
          color: var(--color-main-yellow);
          background: rgba(250, 173, 20, 0.18);
          border-radius: 2px;
          padding: 0 1px;
          font-weight: 600;
        }
      }
    }
  }
}
.topic-tooltip {
  color: var(--color-bg-normal);
  padding: 8px;
  font-size: $font-size--tips;
  background: var(--color-bg-popover);
  text-align: center;
  min-width: 120px;
  border-radius: 8px;
  .topic-tooltip-content {
    position: relative;
    max-width: 320px;
    text-align: left;
    p {
      margin: 0;
      overflow-wrap: anywhere;
      &.props-title {
        margin-top: 6px;
        opacity: 0.75;
      }
      &.prop-row {
        padding-left: 8px;
      }
    }
    .copied {
      position: absolute;
      top: 50%;
      left: 0;
      right: 0;
      transform: translateY(-50%);
      text-align: center;
    }
    .invisible {
      visibility: hidden;
    }
    .empty-value {
      font-style: italic;
      opacity: 0.75;
    }
  }
  .popper__arrow::after {
    bottom: 0px !important;
    border-top-color: var(--color-bg-popover) !important;
  }
}
.sub-info-popover {
  .el-popover__title {
    font-size: 14px;
  }
}
</style>
