<template>
  <div class="msg-publish message" v-click-outside="handleClickOutSide">
    <div class="publish-top">
      <transition name="el-zoom-in-bottom">
        <div v-if="showMetaCard">
          <el-card class="meta-card">
            <el-form ref="form" label-width="185px" label-position="left" :model="MQTT5PropsForm" :rules="rules">
              <el-row class="form-row" :gutter="20">
                <el-col :span="24">
                  <KeyValueEditor
                    :title="$t('connections.userProperties')"
                    v-model="MQTT5PropsForm.userProperties"
                    maxHeight="140px"
                  />
                </el-col>
                <el-col :span="24">
                  <el-form-item :label="$t('connections.contentType')" prop="contentType">
                    <el-input size="mini" v-model="MQTT5PropsForm.contentType"></el-input>
                  </el-form-item>
                </el-col>
                <el-col :span="24">
                  <el-form-item :label="$t('connections.payloadFormatIndicator')" prop="payloadFormatIndicator">
                    <el-switch
                      :value="Boolean(MQTT5PropsForm.payloadFormatIndicator)"
                      @change="$set(MQTT5PropsForm, 'payloadFormatIndicator', $event)"
                    ></el-switch>
                  </el-form-item>
                </el-col>
                <el-col :span="24">
                  <el-form-item
                    :label="`${$t('connections.messageExpiryInterval')}(${$t('common.unitS')})`"
                    prop="messageExpiryInterval"
                  >
                    <el-input
                      v-model.number="MQTT5PropsForm.messageExpiryInterval"
                      size="mini"
                      :min="0"
                      type="number"
                    />
                  </el-form-item>
                </el-col>
                <el-col :span="24">
                  <el-form-item :label="$t('connections.topicAlias')" prop="topicAlias">
                    <el-input v-model.number="MQTT5PropsForm.topicAlias" size="mini" :min="1" type="number" />
                  </el-form-item>
                </el-col>
                <el-col :span="24">
                  <el-form-item :label="$t('connections.responseTopic')" prop="responseTopic">
                    <el-input size="mini" v-model="MQTT5PropsForm.responseTopic" type="text" />
                  </el-form-item>
                </el-col>
                <el-col :span="24">
                  <el-form-item :label="$t('connections.correlationData')" prop="correlationData">
                    <el-input size="mini" v-model="MQTT5PropsForm.correlationData" type="text" />
                  </el-form-item>
                </el-col>
                <el-col :span="24">
                  <el-form-item :label="$t('connections.subscriptionIdentifier')" prop="subscriptionIdentifier">
                    <el-input size="mini" type="number" v-model.number="MQTT5PropsForm.subscriptionIdentifier">
                    </el-input>
                  </el-form-item>
                </el-col>
              </el-row>
            </el-form>
            <div class="meta-btn">
              <el-button size="mini" class="meta-btn-reset" type="text" @click="showMetaCard = false">{{
                $t('common.cancel')
              }}</el-button>
              <el-button size="mini" class="meta-btn-submit" type="text" :loading="saveMetaLoading" @click="saveMeta"
                ><span class="label-gap">{{ $t('common.save') }}</span></el-button
              >
            </div>
          </el-card>
        </div>
      </transition>
    </div>
    <div class="publish-header">
      <div class="publish-metadata">
        <el-select class="payload-select" size="mini" v-model="payloadType">
          <el-option-group :label="$t('connections.publishPayloadEncodedBy')">
            <el-option v-for="(type, index) in payloadOptions" :key="index" :label="type" :value="type"> </el-option>
          </el-option-group>
        </el-select>
        <el-select class="qos-select" size="mini" v-model="msgRecord.qos">
          <el-option v-for="qos in [0, 1, 2]" :key="qos" :label="`QoS ${qos}`" :value="qos">
            <span style="float: left">{{ qos }}</span>
            <span style="float: right; color: #8492a6; margin-left: 12px">{{ $t(`connections.qos${qos}`) }}</span>
          </el-option>
        </el-select>
        <el-checkbox class="retain-checkbox" v-model="msgRecord.retain" label="Retain" border size="mini">
          <el-tooltip
            placement="top"
            :open-delay="500"
            :tabindex="-1"
            :effect="currentTheme !== 'light' ? 'light' : 'dark'"
            content="Retain"
          >
            <i class="toolbar-icon el-icon-collection-tag" aria-hidden="true"></i>
          </el-tooltip>
          <span class="toolbar-label">Retain</span>
        </el-checkbox>
        <el-tooltip
          placement="top"
          :disabled="mqtt5PropsEnable"
          :open-delay="500"
          :effect="currentTheme !== 'light' ? 'light' : 'dark'"
          :content="$t('connections.metaTips')"
        >
          <el-badge :is-dot="hasMqtt5Prop && mqtt5PropsEnable" class="item">
            <el-button
              type="outline"
              plain
              :disabled="!mqtt5PropsEnable"
              :class="['meta-block', showMetaCard ? 'meta-block-active' : '']"
              @click="changeVisable"
              label="Meta"
              size="mini"
            >
              <el-tooltip
                placement="top"
                :open-delay="500"
                :tabindex="-1"
                :disabled="!mqtt5PropsEnable"
                :effect="currentTheme !== 'light' ? 'light' : 'dark'"
                content="Meta"
              >
                <i class="toolbar-icon el-icon-set-up" aria-hidden="true"></i>
              </el-tooltip>
              <span class="toolbar-label">Meta</span>
            </el-button>
          </el-badge>
        </el-tooltip>
        <div class="history-button-group">
          <el-button
            :disabled="historyIndex === 0 || historyIndex === -1"
            size="mini"
            icon="el-icon-arrow-left"
            class="history-btn history-btn-left"
            @click="decrease"
          ></el-button>
          <el-button size="mini" class="history-btn history-btn-center" @click="back">
            <span v-if="historyIndex === -1 || payloadsHistory.length === 0">0/0</span>
            <span v-else>{{ historyIndex + 1 }}/{{ payloadsHistory.length }}</span>
          </el-button>
          <el-button
            :disabled="historyIndex === payloadsHistory.length - 1 || historyIndex === -1"
            size="mini"
            icon="el-icon-arrow-right"
            class="history-btn history-btn-right"
            @click="increase"
          ></el-button>
        </div>
      </div>
      <div :class="['topic-input-container', { required: topicRequired, invalid: topicInvalid }]">
        <el-input
          class="publish-topic-input"
          placeholder="Topic"
          v-model="msgRecord.topic"
          @focus="handleInputFocus"
          @blur="handleInputBlur"
        >
        </el-input>
        <el-select
          class="header-select"
          popper-class="header-select--popper"
          v-model="headerValue"
          placeholder=""
          size="mini"
          @change="handleHeaderChange"
        >
          <el-option
            class="header-option"
            v-for="item in headersHistory"
            :key="item.id"
            :label="item.label"
            :value="item"
          >
            <div class="header-option-content">
              <span class="header-option-topic" :title="item.topic">{{ item.topic }}</span>
              <span class="header-option-meta">QoS:{{ item.qos }}</span>
              <span class="header-option-meta">retain:{{ item.retain ? '1' : '0' }}</span>
              <i
                class="el-icon-close header-option-delete"
                :title="$t('common.delete')"
                @click.stop.prevent="handleDeleteHistoryHeader(item)"
              ></i>
            </div>
          </el-option>
        </el-select>
      </div>
    </div>
    <div class="editor-container">
      <div
        class="publish-footer"
        :style="{
          height: `${editorHeight}px`,
        }"
      >
        <Editor
          ref="payloadEditor"
          id="payload"
          :lang="payloadLang"
          v-model="msgRecord.payload"
          :useShadows="true"
          @enter-event="send"
          @format="formatJsonValue"
        />
      </div>
      <a href="javascript:;" class="send-btn" @click="send">
        <i class="iconfont icon-send"></i>
      </a>
    </div>
  </div>
</template>

<script lang="ts">
import { Component, Vue, Prop, Watch } from 'vue-property-decorator'
import { Getter } from 'vuex-class'
import ClickOutside from 'vue-click-outside'
import Editor from '@/components/Editor.vue'
import KeyValueEditor from '@/components/KeyValueEditor.vue'
import convertPayload from '@/utils/convertPayload'
import { getMessageId } from '@/utils/idGenerator'
import _ from 'lodash'
import validFormatJson from '@/utils/validFormatJson'
import time from '@/utils/time'
import { emptyToNull } from '@/utils/handleString'
import { getConnectionPushProp, updateConnectionPushProp } from '@/utils/api/connection'
import historyMessageHeaderService from '@/utils/api/historyMessageHeaderService'
import historyMessagePayloadService from '@/utils/api/historyMessagePayloadService'

@Component({
  components: {
    Editor,
    KeyValueEditor,
  },
  directives: {
    ClickOutside,
  },
})
export default class MsgPublish extends Vue {
  @Prop({ required: true }) public editorHeight!: number
  @Prop({ required: true }) public subsVisible!: boolean
  @Prop({ default: false }) public mqtt5PropsEnable!: boolean

  @Getter('currentTheme') private currentTheme!: Theme

  private MQTT5PropsForm: PushPropertiesModel = {}

  private MQTT5PropsSend: PushPropertiesModel = {}

  private showMetaCard = false

  private saveMetaLoading = false

  private topicRequired = false
  private topicInvalid = false

  private getHasMqtt5PropState() {
    return (
      Object.entries(this.MQTT5PropsForm).filter(([_, v]) => v !== null && v !== undefined && v !== false).length > 0
    )
  }

  private async saveMeta() {
    this.hasMqtt5Prop = this.getHasMqtt5PropState()
    this.saveMetaLoading = true
    await this.updatePushProp()
    this.saveMetaLoading = false
    this.showMetaCard = false
  }

  private changeVisable() {
    this.showMetaCard = !this.showMetaCard
  }

  get rules() {
    return {}
  }

  private hasMqtt5Prop = false

  private headersHistory: HistoryMessageHeaderModel[] | [] = []
  private payloadsHistory: HistoryMessagePayloadModel[] | [] = []
  private historyIndex = -1
  private defaultMsgRecord: MessageModel = {
    createAt: time.getNowDate(),
    out: true,
    qos: 0,
    retain: false,
    topic: '',
    payload: JSON.stringify({ msg: 'hello' }, null, 2),
  }
  private msgRecord: MessageModel = _.cloneDeep(this.defaultMsgRecord)
  private headerValue: HistoryMessageHeaderModel = {
    qos: this.msgRecord.qos,
    retain: this.msgRecord.retain,
    topic: this.msgRecord.topic,
  }

  private payloadLang = 'json'
  private payloadType: PayloadType = 'JSON'
  private payloadOptions: PayloadType[] = ['Plaintext', 'Base64', 'JSON', 'Hex']

  @Watch('editorHeight')
  private handleHeightChanged() {
    this.handleLayout()
  }
  @Watch('subsVisible')
  private handleSubsChanged(val: boolean) {
    setTimeout(() => {
      this.handleLayout()
    }, 500)
  }
  @Watch('payloadType')
  private handleTypeChange(val: PayloadType, oldVal: PayloadType) {
    const { payload } = this.msgRecord
    if (val === 'JSON') {
      this.payloadLang = 'json'
    } else {
      this.payloadLang = 'plaintext'
    }
    if (payload === '') {
      return
    }
    convertPayload(payload, val, oldVal)
      .then((res) => {
        this.msgRecord.payload = res
      })
      .catch((error: Error) => {
        const errorMsg = error.toString()
        this.$message.error(errorMsg)
        this.payloadType = oldVal
      })
  }
  @Watch('historyIndex', { immediate: true, deep: true })
  private handleHistoryIndexChange(val: number, lastval: number) {
    if (lastval !== val && val >= 0 && val < this.payloadsHistory.length) {
      this.msgRecord = Object.assign(this.msgRecord, this.payloadsHistory[val])
      this.payloadType = this.payloadsHistory[val].payloadType
    }
  }
  /**
   * Notice:
   * when we jump order by`creation page` <-> `connection page`,
   * the monaco will not init or destroy, because we use the v-show to hidden Msgpublish componment.
   * So we need to operate editor creation and destroy manually by listening on route.
   * relative PR: https://github.com/emqx/MQTTX/pull/518 https://github.com/emqx/MQTTX/pull/446
   */
  @Watch('$route.params.id', { immediate: true, deep: true })
  private async handleIdChanged(to: string, from: string) {
    const editorRef = this.$refs.payloadEditor as Editor
    if (to && from === '0' && to !== '0') {
      // Init the editor when rout jump from creation page
      editorRef.initEditor()
    } else if (from && from !== '0' && to === '0') {
      // destroy the editor when rout jump to creation page
      editorRef.destroyEditor()
    }
    this.loadProperties()
  }

  @Watch('mqtt5PropsEnable')
  private async handleMqtt5Enable(val: boolean) {
    if (val) {
      this.loadProperties()
    }
  }

  private handleHeaderChange(val: HistoryMessageHeaderModel) {
    if (val) {
      const { retain, topic, qos } = val
      Object.assign(this.msgRecord, { retain, topic, qos })
    }
  }

  private async handleDeleteHistoryHeader(item: HistoryMessageHeaderModel) {
    if (!item.id) {
      return
    }
    historyMessageHeaderService.delete(item.id)
    if (this.headerValue && this.headerValue.id === item.id) {
      this.headerValue = {
        qos: this.msgRecord.qos,
        retain: this.msgRecord.retain,
        topic: this.msgRecord.topic,
      }
    }
    await this.loadHistoryData()
  }

  // Notice: add editor creation and destroy manually export for it's father componment.
  public editorDestory() {
    const editorRef = this.$refs.payloadEditor as Editor
    editorRef.destroyEditor()
  }

  public editorInit() {
    const editorRef = this.$refs.payloadEditor as Editor
    editorRef.initEditor()
  }

  private async updatePushProp() {
    this.MQTT5PropsForm = emptyToNull(this.MQTT5PropsForm)
    this.MQTT5PropsSend = _.cloneDeep(this.MQTT5PropsForm)
    const propRecords = Object.entries(this.MQTT5PropsForm).filter(([_, v]) => v !== null && v !== undefined && v !== 0)
    const props = Object.fromEntries(propRecords)
    return await updateConnectionPushProp(this.$route.params.id, props)
  }

  private send() {
    this.msgRecord.id = getMessageId()
    this.msgRecord.createAt = time.getNowDate()
    this.mqtt5PropsEnable && (this.msgRecord.properties = this.MQTT5PropsSend)
    this.$emit('handleSend', this.msgRecord, this.payloadType, this.loadHistoryData)
  }

  private async loadHistoryData(isNewPayload?: boolean, isLoadData?: boolean) {
    const payloadsHistory = await historyMessagePayloadService.getAll()
    const headersHistory = await historyMessageHeaderService.getAll()
    const historyMsg = payloadsHistory[payloadsHistory.length - 1]
    if (historyMsg && isLoadData) {
      this.payloadType = historyMsg.payloadType
    }
    this.headersHistory = headersHistory
    this.payloadsHistory = payloadsHistory
    if (isNewPayload) {
      this.historyIndex = this.payloadsHistory.length - 1
    }
  }

  private async loadData() {
    await this.loadHistoryData(false, true)
    this.historyIndex = this.payloadsHistory.length - 1
    Object.assign(
      this.msgRecord,
      this.defaultMsgRecord,
      this.headersHistory[this.headersHistory.length - 1],
      this.payloadsHistory[this.payloadsHistory.length - 1],
    )
    const headersHistoryIndex = this.payloadsHistory[this.historyIndex]
    if (headersHistoryIndex) {
      this.payloadType = headersHistoryIndex.payloadType
    }
    this.loadProperties()
  }

  private async loadProperties() {
    this.MQTT5PropsForm = {}
    if (this.mqtt5PropsEnable) {
      const pushProps = await getConnectionPushProp(this.$route.params.id)
      if (pushProps) {
        this.MQTT5PropsForm = pushProps
        this.MQTT5PropsSend = _.cloneDeep(this.MQTT5PropsForm)
        this.hasMqtt5Prop = this.getHasMqtt5PropState()
      }
    }
  }

  public setTopicRequired(isRequired = true) {
    this.topicRequired = isRequired
  }

  public setTopicInvalid(isInvalid = true) {
    this.topicInvalid = isInvalid
  }

  private clearTopicValidationErrors() {
    if (this.topicRequired) {
      this.topicRequired = false
    }
    if (this.topicInvalid) {
      this.topicInvalid = false
    }
  }

  private handleInputFocus() {
    this.clearTopicValidationErrors()
    this.$emit('focus')
  }

  private handleInputBlur() {
    this.clearTopicValidationErrors()
  }

  private handleLayout() {
    const editorRef: EditorRef = this.$refs.payloadEditor as EditorRef
    editorRef.editorLayout()
  }

  private formatJsonValue() {
    const jsonValue = validFormatJson(this.msgRecord.payload)
    if (jsonValue) {
      this.msgRecord.payload = jsonValue
    }
  }

  private created() {
    this.loadData()
  }

  private decrease() {
    this.historyIndex = this.historyIndex - 1 >= 0 ? this.historyIndex - 1 : 0
  }

  private back() {
    this.historyIndex = this.payloadsHistory.length - 1
  }

  private increase() {
    this.historyIndex =
      this.historyIndex + 1 <= this.payloadsHistory.length - 1 ? this.historyIndex + 1 : this.payloadsHistory.length - 1
  }

  private handleClickOutSide() {
    this.showMetaCard = false
  }
}
</script>

<style lang="scss">
@import '~@/assets/scss/variable.scss';
@import '~@/assets/scss/mixins.scss';

.msg-publish {
  position: relative;
  background: var(--color-bg-normal);
  transition: 0.3s height;
  border-top: 1px solid var(--color-border-default);
  z-index: 10;
  .publish-top {
    position: absolute;
    transform: translate(0, -100%);
    width: 100%;
    z-index: 11;
    .el-card.meta-card {
      padding: 10px;
      padding-bottom: 0px;
      margin: 4px;
      user-select: none;
      .meta-btn {
        margin-top: 10px;
        text-align: right;
        .meta-btn-reset {
          color: var(--color-text-default);
          &:hover {
            color: var(--color-main-green);
          }
        }
        .meta-btn-submit {
          margin-right: 8px;
        }
      }
      .el-card__body {
        padding: 4px 4px 6px 4px;
        .form-row {
          display: flex;
          flex-wrap: wrap;
          position: relative;
          .el-form-item {
            margin-bottom: 0;
            .el-form-item__label {
              padding-bottom: 0;
            }
          }
        }
      }
    }
  }
  .topic-input-container {
    position: relative;
    display: flex;
    flex-wrap: nowrap;
    align-items: center;
    &.required,
    &.invalid {
      .el-input.publish-topic-input {
        .el-input__inner {
          border-right: none !important;
        }
      }
      .el-select {
        .el-input__inner {
          border-left: none !important;
        }
      }
      .el-input__inner {
        border: 1px solid var(--color-minor-red) !important;
      }
    }
  }
  .publish-topic-input.el-input {
    flex: 1 1 0;
    min-width: 0;
    width: auto;
    display: block;
    @include topic-input__inner;
    .el-input__inner {
      padding: 0px 16px;
    }
  }
  .header-select.el-select {
    flex: 0 0 20px;
    width: 20px;
    display: block;
    .el-input {
      @include topic-input__inner;
      &.is-focus {
        @include topic-input__inner;
      }
    }
  }
  .editor-container {
    padding: 0 6px;
    display: flex;
    justify-content: space-around;
    .publish-footer {
      width: 100%;
      flex: 1 1 auto;
    }
    .send-btn {
      position: fixed;
      right: 16px;
      bottom: 10px;
      background: var(--color-bg-btn-gradient);
      border-radius: 50%;
      text-align: center;
      box-shadow: #00000011 0px 1px 3px, #0000002e 0px 1px 2px;
      width: 28px;
      height: 28px;
      line-height: 29px;
      .icon-send {
        font-size: 16px;
        color: var(--color-action-foreground);
      }
      &:active {
        box-shadow: none;
      }
    }
  }
  .publish-metadata {
    container-type: inline-size;
    container-name: publish-toolbar;
    background: var(--color-bg-normal);
    padding: 0 13px;
    margin-top: 6px;
    margin-bottom: 2px;
    display: flex;
    align-items: center;
    .el-input__inner {
      padding: 4px 10px;
    }
    .publish-label {
      color: var(--color-text-default);
      margin-right: 0px;
    }
    .payload-select {
      width: 88px;
      flex-shrink: 0;
      margin-right: 4px;
    }
    .qos-select {
      width: 76px;
      flex-shrink: 0;
      margin-right: 4px;
    }
    .retain-checkbox {
      margin-right: 4px;
      .el-checkbox__input {
        line-height: 1px;
      }
      .el-checkbox__label {
        padding-left: 8px;
      }
    }
    .meta-block {
      margin-right: 4px;
      border-radius: 4px;
      &.el-button.is-disabled {
        background-color: transparent;
        border: 1px solid var(--color-border-default);
        color: var(--color-text-historybtn_disabled);
      }
      &:not(.is-disabled) {
        border-color: var(--color-border-default);
        color: var(--color-text-default);
      }
      &.meta-block-active {
        color: var(--color-main-green);
        border-color: var(--color-main-green);
      }
    }
    .history-button-group {
      margin-left: auto;
      display: flex;
      gap: 3px;

      .history-btn {
        height: 28px;
        padding: 0;
        border: none;
        border-radius: 8px;
        margin: 0;
        background-color: transparent;
        min-width: unset;

        &.history-btn-left {
          width: 18px;
          font-size: 13px;
        }

        &.history-btn-center {
          min-width: 24px;
          font-size: 13px;
          color: var(--color-text-default);

          &:hover {
            background-color: var(--color-bg-hover);
          }
        }

        &.history-btn-right {
          width: 18px;
          font-size: 13px;
        }

        &:hover:not(.is-disabled) {
          background-color: var(--color-bg-hover);
        }

        &.is-disabled {
          background-color: transparent;
          color: var(--color-text-historybtn_disabled);
        }
      }
    }
    .el-badge.item {
      .el-badge__content.is-dot {
        top: -1px;
        right: 2px;
        transform: none;
      }
    }
    .el-checkbox__inner {
      border-radius: 100%;
    }
    .toolbar-icon {
      display: none;
    }
    @container publish-toolbar (max-width: 527px) {
      .el-badge.item {
        display: inline-flex;
        align-items: center;
        flex-shrink: 0;
        height: 28px;
        line-height: 1;
      }
      .el-checkbox.retain-checkbox,
      .el-badge.item .meta-block {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
        box-sizing: border-box;
        width: 28px;
        height: 28px;
        border-width: 1px;
        padding: 0;
        line-height: 1;
      }
      .el-checkbox.retain-checkbox:has(:focus-visible) {
        border-color: var(--color-main-green);
      }
      .el-checkbox .el-checkbox__label,
      .meta-block > span,
      .toolbar-icon {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 14px;
        height: 14px;
        padding: 0;
        margin: 0;
        line-height: 1;
      }
      .el-checkbox.is-checked .toolbar-icon {
        color: var(--color-main-green);
      }
      .toolbar-icon {
        font-size: 14px;
      }
      .el-checkbox .el-checkbox__input,
      .toolbar-label {
        // Keep the control and its accessible name while only its icon is visible.
        position: absolute;
        width: 1px;
        height: 1px;
        padding: 0;
        margin: 0;
        overflow: hidden;
        clip-path: inset(50%);
      }
    }
  }
  .disabled-mask {
    position: absolute;
    width: 100%;
    height: 100%;
    background-color: var(--color-bg-primary);
    opacity: 0.5;
    cursor: not-allowed;
    z-index: 9;
    top: 0;
  }
}
.el-select-dropdown.el-popper.header-select--popper {
  max-width: 360px;
  .el-select-dropdown__empty {
    width: 80px;
  }
  .header-option-content {
    display: flex;
    align-items: center;
  }
  .header-option-topic {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    direction: rtl;
    unicode-bidi: plaintext;
    text-align: left;
  }
  .header-option-meta {
    flex-shrink: 0;
    margin-left: 8px;
    color: #8492a6;
    font-size: 12px;
  }
  .header-option-delete {
    flex-shrink: 0;
    margin-left: 8px;
    margin-right: -10px;
    color: #8492a6;
    font-size: 14px;
    cursor: pointer;
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.15s ease;
    &:hover {
      color: var(--color-minor-red);
    }
  }
  .el-select-dropdown__item:hover .header-option-delete {
    opacity: 1;
    pointer-events: auto;
  }
}
</style>
