<template>
  <div
    class="connection-form right-content card-form"
    :style="{
      marginLeft: leftValue,
    }"
  >
    <div
      class="right-topbar topbar"
      :style="{
        left: leftValue,
      }"
    >
      <div class="header">
        <a href="javascript:;" @click="handleBack($route.params.id)">
          <i class="el-icon-arrow-left"></i>{{ $t('common.back') }}
        </a>
      </div>
      <div class="body">
        <h2>
          <span class="label-gap">{{ oper === 'create' ? $t('common.new') : $t('common.edit') }}</span>
        </h2>
      </div>
      <div class="tail">
        <el-button size="small" @click="showDiagnostics = true">{{ $t('connections.diagnose') }}</el-button>
        <div class="connect-btn-group">
          <a href="javascript:;" @click="handleSave('connect')" class="connect-btn">
            <span class="label-gap">{{ $t('connections.connectBtn') }}</span>
          </a>
          <el-dropdown trigger="click" @command="handleSave('save')">
            <a href="javascript:;" class="dropdown-btn">
              <i class="el-icon-arrow-down"></i>
            </a>
            <el-dropdown-menu class="connection-oper-item" slot="dropdown">
              <el-dropdown-item command="save">
                <i class="iconfont icon-save"></i>{{ $t('common.saveOnly') }}
              </el-dropdown-item>
            </el-dropdown-menu>
          </el-dropdown>
        </div>
      </div>
    </div>

    <el-form ref="form" label-position="right" label-width="160px" :model="record" :rules="rules">
      <div class="client-create__body">
        <div class="info-header">
          <h3>{{ $t('settings.general') }}</h3>
        </div>
        <el-card shadow="never" class="info-body item-card">
          <el-row :gutter="10">
            <el-col :span="15">
              <el-form-item label-width="93px" :label="$t('connections.name')" prop="name">
                <el-autocomplete
                  v-if="oper === 'create'"
                  size="mini"
                  v-model.trim="record.name"
                  value-key="name"
                  :fetch-suggestions="querySearchName"
                  @select="handleSelectName"
                >
                </el-autocomplete>
                <el-input v-else size="mini" v-model.trim="record.name"></el-input>
              </el-form-item>
            </el-col>
            <el-col :span="7">
              <el-form-item label-width="0" prop="parentId">
                <el-select
                  size="mini"
                  filterable
                  clearable
                  v-model="record.parentId"
                  :placeholder="$t('connections.collection')"
                  :aria-label="$t('connections.collection')"
                  @visible-change="$event && loadCollectionOptions()"
                >
                  <el-option
                    v-for="collection in collectionOptions"
                    :key="collection.id"
                    :label="collection.label"
                    :value="collection.id"
                  ></el-option>
                </el-select>
              </el-form-item>
            </el-col>
            <el-col :span="2">
              <el-tooltip
                v-if="oper === 'create'"
                placement="top"
                :effect="theme !== 'light' ? 'light' : 'dark'"
                :open-delay="500"
                :offset="80"
                :content="$t('connections.nameTip')"
              >
                <a href="javascript:;" class="icon-oper">
                  <i class="el-icon-warning-outline"></i>
                </a>
              </el-tooltip>
            </el-col>
            <el-col :span="22">
              <el-form-item class="host-item" label-width="93px" :label="$t('connections.brokerIP')" prop="host">
                <el-col :span="6">
                  <el-select size="mini" v-model="record.protocol" @change="handleProtocol">
                    <el-option label="mqtt://" value="mqtt"></el-option>
                    <el-option label="mqtts://" value="mqtts"></el-option>
                    <el-option label="ws://" value="ws"></el-option>
                    <el-option label="wss://" value="wss"></el-option>
                  </el-select>
                </el-col>
                <el-col :span="18">
                  <el-input size="mini" v-model.trim="record.host"> </el-input>
                </el-col>
              </el-form-item>
            </el-col>
            <el-col :span="2"></el-col>
            <el-col :span="22">
              <el-form-item label-width="93px" :label="$t('connections.brokerPort')" prop="port">
                <el-input-number
                  size="mini"
                  type="number"
                  :min="0"
                  :max="65535"
                  v-model="record.port"
                  controls-position="right"
                >
                </el-input-number>
              </el-form-item>
            </el-col>
            <el-col :span="22">
              <el-form-item label-width="93px" label="Client ID" prop="clientId">
                <el-input size="mini" v-model="record.clientId" clearable></el-input>
              </el-form-item>
            </el-col>
            <el-col :span="1">
              <a href="javascript:;" class="icon-oper" @click="setClientID">
                <i class="el-icon-refresh-right"></i>
              </a>
            </el-col>
            <!-- add clientID timestamp check icon -->
            <el-col :span="1">
              <el-tooltip
                placement="top"
                :effect="theme !== 'light' ? 'light' : 'dark'"
                :open-delay="500"
                :offset="80"
                :content="$t('connections.clientIdWithTimeTip')"
              >
                <a
                  href="javascript:;"
                  class="icon-oper-pure"
                  @click="reverseClientIDWithTime"
                  :class="{ 'icon-oper-active': clientIdWithTime }"
                >
                  <i class="el-icon-time"></i>
                </a>
              </el-tooltip>
            </el-col>
            <template v-if="record.protocol === 'ws' || record.protocol === 'wss'">
              <el-col :span="22">
                <el-form-item label-width="93px" label="Path" prop="path">
                  <el-input size="mini" v-model="record.path"></el-input>
                </el-form-item>
              </el-col>
              <el-col :span="2"></el-col>
            </template>

            <el-col :span="2"></el-col>
            <el-col :span="22">
              <el-form-item label-width="93px" :label="$t('connections.username')" prop="username">
                <el-input size="mini" clearable v-model.trim="record.username"></el-input>
              </el-form-item>
            </el-col>
            <el-col :span="2"></el-col>
            <el-col :span="22">
              <el-form-item label-width="93px" :label="$t('connections.password')" prop="password">
                <el-input type="password" clearable size="mini" v-model.trim="record.password"></el-input>
              </el-form-item>
            </el-col>
            <el-col :span="2"></el-col>
            <el-col :span="22">
              <el-form-item label-width="93px" label="SSL/TLS" prop="ssl">
                <el-switch
                  v-model="record.ssl"
                  active-color="var(--color-action-green)"
                  inactive-color="#A2A9B0"
                  @change="handleSSL"
                >
                </el-switch>
              </el-form-item>
            </el-col>
            <el-col :span="2"></el-col>
            <template v-if="record.ssl">
              <el-col :span="22">
                <el-form-item
                  class="item-secure"
                  :label="$t('connections.strictValidateCertificate')"
                  label-width="93px"
                  prop="rejectUnauthorized"
                >
                  <el-switch
                    v-model="record.rejectUnauthorized"
                    active-color="var(--color-action-green)"
                    inactive-color="#A2A9B0"
                  >
                  </el-switch>
                  <el-tooltip
                    class="tooltip-secure"
                    placement="top"
                    :effect="theme !== 'light' ? 'light' : 'dark'"
                    :open-delay="500"
                    :offset="80"
                    :content="$t('connections.secureTip')"
                  >
                    <a href="javascript:;" class="icon-oper">
                      <i class="el-icon-warning-outline"></i>
                    </a>
                  </el-tooltip>
                </el-form-item>
              </el-col>
              <el-col :span="2"></el-col>
              <el-col :span="22">
                <el-form-item label-width="93px" label="ALPN" prop="ALPNProtocols">
                  <el-input size="mini" clearable v-model.trim="record.ALPNProtocols"></el-input>
                </el-form-item>
              </el-col>
              <el-col :span="2"></el-col>
              <el-col :span="22">
                <el-form-item label-width="93px" :label="$t('connections.certType')" prop="certType">
                  <el-radio-group v-model="record.certType">
                    <el-radio label="server">{{ $t('connections.certServerSigned') }}</el-radio>
                    <el-radio label="self">{{ $t('connections.certSelfSigned') }}</el-radio>
                  </el-radio-group>
                </el-form-item>
              </el-col>
              <el-col :span="2"></el-col>
            </template>
          </el-row>
        </el-card>

        <!-- SSL -->
        <transition-group name="el-zoom-in-top">
          <template v-if="record.certType === 'self'">
            <div key="title" class="info-header">
              <h3>{{ $t('connections.certificates') }}</h3>
            </div>
            <el-card key="content" shadow="never" class="info-body item-card">
              <el-row :gutter="10">
                <el-col :span="22">
                  <el-form-item :label="$t('connections.ca')" prop="ca">
                    <el-input size="mini" v-model="record.ca" clearable></el-input>
                  </el-form-item>
                </el-col>
                <el-col :span="2">
                  <a href="javascript:;" class="icon-oper" @click="getFileContent('ca')">
                    <i class="el-icon-folder-opened"></i>
                  </a>
                </el-col>
                <el-col :span="22">
                  <el-form-item :label="$t('connections.cert')" prop="cert">
                    <el-input size="mini" v-model="record.cert" clearable></el-input>
                  </el-form-item>
                </el-col>
                <el-col :span="2">
                  <a href="javascript:;" class="icon-oper" @click="getFileContent('cert')">
                    <i class="el-icon-folder-opened"></i>
                  </a>
                </el-col>
                <el-col :span="22">
                  <el-form-item :label="$t('connections.key')" prop="key">
                    <el-input size="mini" v-model="record.key" clearable></el-input>
                  </el-form-item>
                </el-col>
                <el-col :span="2">
                  <a href="javascript:;" class="icon-oper" @click="getFileContent('key')">
                    <i class="el-icon-folder-opened"></i>
                  </a>
                </el-col>
              </el-row>
            </el-card>
          </template>
        </transition-group>

        <div class="info-header">
          <h3>
            {{ $t('settings.advanced') }}
            <a
              :class="['collapse-btn', advancedVisible ? 'top' : 'bottom']"
              href="javascript:;"
              @click="handleCollapse('advanced')"
            >
              <i class="el-icon-caret-top"></i>
            </a>
          </h3>
        </div>
        <el-collapse-transition>
          <el-card v-show="advancedVisible" shadow="never" class="info-body item-card">
            <el-row :gutter="10">
              <el-col :span="22">
                <el-form-item :label="$t('connections.mqttVersion')" prop="mqttVersion">
                  <el-select size="mini" v-model="record.mqttVersion">
                    <el-option value="3.1" label="3.1"></el-option>
                    <el-option value="3.1.1" label="3.1.1"></el-option>
                    <el-option value="5.0" label="5.0"></el-option>
                  </el-select>
                </el-form-item>
              </el-col>
              <el-col :span="2"></el-col>
              <el-col :span="22">
                <el-form-item :label="$t('connections.connectionTimeout')" prop="connectTimeout">
                  <el-input-number
                    size="mini"
                    type="number"
                    :min="0"
                    v-model="record.connectTimeout"
                    controls-position="right"
                  >
                  </el-input-number>
                </el-form-item>
              </el-col>
              <el-col :span="2"
                ><div class="unit">({{ $t('common.unitS') }})</div></el-col
              >
              <el-col :span="22">
                <el-form-item label="Keep Alive" prop="keepalive">
                  <el-input-number
                    size="mini"
                    type="number"
                    :min="0"
                    v-model="record.keepalive"
                    controls-position="right"
                  >
                  </el-input-number>
                </el-form-item>
              </el-col>
              <el-col :span="2"
                ><div class="unit">({{ $t('common.unitS') }})</div></el-col
              >
              <el-col :span="22">
                <el-form-item :label="$t('connections.autoReconnect')" prop="reconnect">
                  <el-switch
                    v-model="record.reconnect"
                    active-color="var(--color-action-green)"
                    inactive-color="#A2A9B0"
                  >
                  </el-switch>
                </el-form-item>
              </el-col>
              <el-col :span="2"></el-col>
              <template v-if="record.reconnect">
                <el-col :span="22">
                  <el-form-item :label="$t('connections.reconnectPeriod')" prop="reconnectPeriod">
                    <el-input-number
                      size="mini"
                      type="number"
                      :min="1"
                      v-model="record.reconnectPeriod"
                      controls-position="right"
                    >
                    </el-input-number>
                  </el-form-item>
                </el-col>
                <el-col :span="2">
                  <div class="unit">({{ $t('common.unitMS') }})</div>
                </el-col>
              </template>
              <el-col :span="22">
                <el-form-item :label="record.mqttVersion === '5.0' ? 'Clean Start' : 'Clean Session'" prop="clean">
                  <el-switch
                    v-model="record.clean"
                    active-color="var(--color-action-green)"
                    inactive-color="#A2A9B0"
                    @change="handleClean"
                  >
                  </el-switch>
                </el-form-item>
              </el-col>
              <el-col :span="2"></el-col>
              <template v-if="record.mqttVersion === '5.0'">
                <el-col :span="22">
                  <el-form-item :label="$t('connections.sessionExpiryInterval')" prop="sessionExpiryInterval">
                    <el-input
                      size="mini"
                      type="number"
                      :min="0"
                      :placeholder="$t('common.neverExpire')"
                      clearable
                      v-model.number="record.properties.sessionExpiryInterval"
                    >
                    </el-input>
                  </el-form-item>
                </el-col>
                <el-col :span="2">
                  <div class="unit">({{ $t('common.unitS') }})</div>
                </el-col>
              </template>

              <!-- MQTT v5.0 -->
              <template v-if="record.mqttVersion === '5.0'">
                <el-col :span="22">
                  <el-form-item :label="$t('connections.receiveMaximum')" prop="receiveMaximum">
                    <el-input
                      size="mini"
                      type="number"
                      :min="1"
                      clearable
                      v-model.number="record.properties.receiveMaximum"
                    >
                    </el-input>
                  </el-form-item>
                </el-col>
                <el-col :span="2"></el-col>
                <el-col :span="22">
                  <el-form-item :label="$t('connections.maximumPacketSize')" prop="maximumPacketSize">
                    <el-input
                      size="mini"
                      type="number"
                      :min="100"
                      clearable
                      v-model.number="record.properties.maximumPacketSize"
                    >
                    </el-input>
                  </el-form-item>
                </el-col>
                <el-col :span="2"></el-col>
                <el-col :span="22">
                  <el-form-item :label="$t('connections.topicAliasMaximum')" prop="topicAliasMaximum">
                    <el-input
                      size="mini"
                      type="number"
                      :min="1"
                      clearable
                      v-model.number="record.properties.topicAliasMaximum"
                    >
                    </el-input>
                  </el-form-item>
                </el-col>
                <el-col :span="2"></el-col>
                <el-col :span="22">
                  <el-form-item :label="$t('connections.requestResponseInformation')" prop="requestResponseInformation">
                    <el-switch
                      :value="Boolean(record.properties.requestResponseInformation)"
                      active-color="var(--color-action-green)"
                      inactive-color="#A2A9B0"
                      @change="$set(record.properties, 'requestResponseInformation', $event)"
                    >
                    </el-switch>
                  </el-form-item>
                </el-col>
                <el-col :span="2"></el-col>
                <el-col :span="22">
                  <el-form-item :label="$t('connections.requestProblemInformation')" prop="requestProblemInformation">
                    <el-switch
                      :value="record.properties.requestProblemInformation !== false"
                      active-color="var(--color-action-green)"
                      inactive-color="#A2A9B0"
                      @change="$set(record.properties, 'requestProblemInformation', $event)"
                    >
                    </el-switch>
                  </el-form-item>
                </el-col>
                <el-col :span="2"></el-col>
              </template>
            </el-row>
          </el-card>
        </el-collapse-transition>

        <el-card v-if="advancedVisible" shadow="never" class="info-body item-card">
          <el-row :gutter="10">
            <el-col :span="22">
              <el-form-item :label="$t('connections.proxy')">
                <el-switch v-model="proxyEnabled" active-color="var(--color-action-green)" inactive-color="#A2A9B0" />
              </el-form-item>
            </el-col>
            <template v-if="record.socksProxy">
              <el-col :span="22">
                <el-form-item :label="$t('connections.proxyType')">
                  <el-select size="mini" :value="record.socksProxy.type || 'socks5'" @change="changeProxyType">
                    <el-option label="SOCKS5" value="socks5" />
                    <el-option label="HTTP" value="http" />
                    <el-option label="HTTPS" value="https" />
                  </el-select>
                </el-form-item>
              </el-col>
              <el-col :span="22">
                <el-form-item :label="$t('connections.brokerIP')">
                  <el-input
                    size="mini"
                    v-model.trim="record.socksProxy.host"
                    placeholder="127.0.0.1"
                    @input="clearProxyPassword"
                  />
                </el-form-item>
              </el-col>
              <el-col :span="22">
                <el-form-item :label="$t('connections.brokerPort')">
                  <el-input-number
                    size="mini"
                    v-model="record.socksProxy.port"
                    :min="1"
                    :max="65535"
                    :precision="0"
                    controls-position="right"
                    @change="clearProxyPassword"
                  />
                </el-form-item>
              </el-col>
              <el-col :span="22">
                <el-form-item :label="$t('connections.username')">
                  <el-input size="mini" clearable v-model="record.socksProxy.username" autocomplete="off" />
                </el-form-item>
              </el-col>
              <el-col :span="22">
                <el-form-item :label="$t('connections.password')">
                  <el-input
                    size="mini"
                    clearable
                    type="password"
                    v-model="proxyPassword"
                    autocomplete="new-password"
                    :placeholder="record.socksProxy.encryptedPassword ? '••••••••' : ''"
                    @clear="clearProxyPassword"
                  >
                    <button
                      v-if="record.socksProxy.encryptedPassword && !proxyPassword"
                      slot="suffix"
                      type="button"
                      class="clear-proxy-password el-input__icon el-icon-circle-close el-input__clear"
                      :title="$t('connections.clearProxyPassword')"
                      :aria-label="$t('connections.clearProxyPassword')"
                      @click="clearProxyPassword"
                    ></button>
                  </el-input>
                </el-form-item>
              </el-col>
              <template v-if="record.socksProxy.type === 'https'">
                <el-col :span="22">
                  <el-form-item :label="$t('connections.certType')">
                    <el-radio-group v-model="proxyCertType" class="proxy-cert-type">
                      <el-radio label="server">{{ $t('connections.certServerSigned') }}</el-radio>
                      <el-radio label="self">{{ $t('connections.certSelfSigned') }}</el-radio>
                    </el-radio-group>
                  </el-form-item>
                </el-col>
                <template v-if="proxyCertType === 'self'">
                  <el-col :span="22">
                    <el-form-item :label="$t('connections.ca')">
                      <el-input size="mini" v-model.trim="record.socksProxy.ca" clearable />
                    </el-form-item>
                  </el-col>
                  <el-col :span="2">
                    <a href="javascript:;" class="icon-oper" @click="getFileContent('proxyCa')">
                      <i class="el-icon-folder-opened"></i>
                    </a>
                  </el-col>
                </template>
              </template>
            </template>
          </el-row>
        </el-card>

        <!-- Enhanced Authentication for MQTT 5.0 -->
        <el-card v-if="record.mqttVersion === '5.0' && advancedVisible" shadow="never" class="info-body item-card">
          <el-row :gutter="10">
            <el-col :span="22">
              <el-form-item :label="$t('connections.authenticationMethod')" prop="authenticationMethod">
                <el-select size="mini" v-model="record.properties.authenticationMethod" clearable>
                  <el-option label="SCRAM-SHA-1" value="SCRAM-SHA-1"></el-option>
                  <el-option label="SCRAM-SHA-256" value="SCRAM-SHA-256"></el-option>
                  <el-option label="SCRAM-SHA-512" value="SCRAM-SHA-512"></el-option>
                </el-select>
              </el-form-item>
            </el-col>
            <el-col :span="2"></el-col>
          </el-row>
        </el-card>

        <el-card v-if="record.mqttVersion === '5.0' && advancedVisible" shadow="never" class="info-body item-card">
          <el-row :gutter="20">
            <el-col :span="22">
              <KeyValueEditor
                class="user-properties-editor"
                :title="$t('connections.userProperties')"
                v-model="record.properties.userProperties"
              />
            </el-col>
          </el-row>
        </el-card>

        <!-- Last-Will Message -->
        <div class="info-header">
          <h3>
            {{ $t('connections.willMessage') }}
            <a
              :class="['collapse-btn', willMessageVisible ? 'top' : 'bottom']"
              href="javascript:;"
              @click="handleCollapse('willMessage')"
            >
              <i class="el-icon-caret-top"></i>
            </a>
          </h3>
        </div>
        <el-collapse-transition>
          <el-card v-show="willMessageVisible" shadow="never" class="info-body item-card">
            <el-row :gutter="10">
              <el-col :span="22">
                <el-form-item label-width="160px" :label="$t('connections.willTopic')" prop="will.lastWillTopic">
                  <el-input size="mini" v-model="record.will.lastWillTopic"></el-input>
                </el-form-item>
              </el-col>
              <el-col :span="2"></el-col>
              <el-col :span="22">
                <el-form-item label-width="160px" :label="$t('connections.willQos')" prop="will.lastWillQos">
                  <el-radio-group v-model="record.will.lastWillQos">
                    <el-radio :label="0"></el-radio>
                    <el-radio :label="1"></el-radio>
                    <el-radio :label="2"></el-radio>
                  </el-radio-group>
                </el-form-item>
              </el-col>
              <el-col :span="2"></el-col>
              <el-col :span="22">
                <el-form-item label-width="160px" :label="$t('connections.willRetain')" prop="will.lastWillRetain">
                  <el-switch
                    v-model="record.will.lastWillRetain"
                    active-color="var(--color-action-green)"
                    inactive-color="#A2A9B0"
                  >
                  </el-switch>
                </el-form-item>
              </el-col>
              <el-col :span="2"></el-col>
              <el-col :span="22">
                <el-form-item
                  class="will-payload-box"
                  label-width="160px"
                  :label="$t('connections.willPayload')"
                  prop="will.lastWillPayload"
                >
                  <div class="last-will-payload">
                    <Editor
                      ref="lastWillPayload"
                      id="lastWillPayload"
                      :lang="willPayloadLang"
                      :fontSize="12"
                      v-model="record.will.lastWillPayload"
                      scrollbar-status="auto"
                    />
                  </div>
                  <div class="lang-type will-payload-type">
                    <el-select
                      size="mini"
                      v-model="record.will.lastWillPayloadType"
                      class="will-payload-type-select"
                      @change="handleWillPayloadTypeChange"
                    >
                      <el-option-group :label="$t('connections.willPayloadType')">
                        <el-option v-for="type in payloadTypeOptions" :key="type" :value="type"> </el-option>
                      </el-option-group>
                    </el-select>
                  </div>
                </el-form-item>
              </el-col>
              <el-col :span="2"></el-col>

              <!-- MQTT v5.0 -->
              <template v-if="record.mqttVersion === '5.0'">
                <el-col :span="22">
                  <el-form-item
                    label-width="175px"
                    :label="$t('connections.payloadFormatIndicator')"
                    prop="payloadFormatIndicator"
                  >
                    <el-switch
                      :value="Boolean(record.will.properties.payloadFormatIndicator)"
                      active-color="var(--color-action-green)"
                      inactive-color="#A2A9B0"
                      @change="$set(record.will.properties, 'payloadFormatIndicator', $event)"
                    >
                    </el-switch>
                  </el-form-item>
                </el-col>
                <el-col :span="2"></el-col>
                <el-col :span="22">
                  <el-form-item
                    label-width="175px"
                    :label="$t('connections.willDelayInterval')"
                    prop="willDelayInterval"
                  >
                    <el-input
                      size="mini"
                      type="number"
                      :min="0"
                      clearable
                      v-model.number="record.will.properties.willDelayInterval"
                    >
                    </el-input>
                  </el-form-item>
                </el-col>
                <el-col :span="2"
                  ><div class="unit">({{ $t('common.unitS') }})</div></el-col
                >
                <el-col :span="22">
                  <el-form-item
                    label-width="175px"
                    :label="$t('connections.messageExpiryInterval')"
                    props="messageExpiryInterval"
                  >
                    <el-input
                      size="mini"
                      type="number"
                      :min="0"
                      clearable
                      v-model.number="record.will.properties.messageExpiryInterval"
                    >
                    </el-input>
                  </el-form-item>
                </el-col>
                <el-col :span="2">
                  <div class="unit">({{ $t('common.unitS') }})</div>
                </el-col>
                <el-col :span="22">
                  <el-form-item
                    class="content-type-item"
                    label-width="175px"
                    :label="$t('connections.contentType')"
                    prop="contentType"
                  >
                    <el-input size="mini" clearable v-model="record.will.properties.contentType"> </el-input>
                  </el-form-item>
                </el-col>
                <el-col :span="2"></el-col>
                <el-col :span="22">
                  <el-form-item
                    class="content-type-item"
                    label-width="175px"
                    :label="$t('connections.responseTopic')"
                    prop="responseTopic"
                  >
                    <el-input size="mini" clearable v-model="record.will.properties.responseTopic"> </el-input>
                  </el-form-item>
                </el-col>
                <el-col :span="2"></el-col>
                <el-col :span="22">
                  <el-form-item
                    class="content-type-item"
                    label-width="175px"
                    :label="$t('connections.correlationData')"
                    prop="correlationData"
                  >
                    <el-input size="mini" clearable v-model="record.will.properties.correlationData"> </el-input>
                  </el-form-item>
                </el-col>
                <el-col :span="2"></el-col>
              </template>
            </el-row>
          </el-card>
        </el-collapse-transition>
      </div>
    </el-form>
    <ConnectionDiagnostics v-if="showDiagnostics" :record="record" :unsaved="true" @close="showDiagnostics = false" />
  </div>
</template>

<script lang="ts">
import { Component, Vue, Prop, Watch } from 'vue-property-decorator'
import { Getter, Action } from 'vuex-class'
import ConnectionDiagnostics from '@/components/ConnectionDiagnostics.vue'
import { dialog } from '@electron/remote'
import { ipcRenderer } from 'electron'
import { validateProxy } from '../../../cli/src/shared/proxyConfig'
import _ from 'lodash'
import time from '@/utils/time'
import useServices from '@/database/useServices'
import { emptyToNull } from '@/utils/handleString'
import { getClientId } from '@/utils/idGenerator'
import { getMQTTProtocol, getDefaultRecord } from '@/utils/mqttUtils'
import { payloadTypeOptions, payloadTypeToEditorLang, validatePayloadByType } from '@/utils/payloadEncoder'
import KeyValueEditor from '@/components/KeyValueEditor.vue'
import { LeftValues } from '@/utils/styles'
import { parseCloudConnection } from '@/utils/cloudConnection'
import { sortConnectionTree } from '@/utils/connections'

@Component({
  components: {
    ConnectionDiagnostics,
    Editor: () => import(/* webpackChunkName: "editor" */ '@/components/Editor.vue'),
    KeyValueEditor,
  },
})
export default class ConnectionForm extends Vue {
  private showDiagnostics = false
  @Prop({ required: true }) public oper!: 'edit' | 'create' | undefined

  @Getter('advancedVisible') private getterAdvancedVisible!: boolean
  @Getter('willMessageVisible') private getterWillMessageVisible!: boolean
  @Getter('currentTheme') private theme!: Theme
  @Getter('showConnectionList') private showConnectionList!: boolean

  @Action('CHANGE_ACTIVE_CONNECTION') private changeActiveConnection!: (payload: Client) => void
  @Action('TOGGLE_ADVANCED_VISIBLE') private toggleAdvancedVisible!: (payload: { advancedVisible: boolean }) => void
  @Action('TOGGLE_WILL_MESSAGE_VISIBLE') private toggleWillMessageVisible!: (payload: {
    willMessageVisible: boolean
  }) => void

  private willMessageVisible = true
  private advancedVisible = true
  private payloadTypeOptions: PayloadType[] = payloadTypeOptions
  private suggestConnections: ConnectionSuggestion[] = []
  private collectionOptions: { id: string; label: string }[] = []
  private oldName = ''
  private proxyPassword = ''

  get proxyEnabled(): boolean {
    return !!this.record.socksProxy
  }

  set proxyEnabled(enabled: boolean) {
    this.proxyPassword = ''
    this.$set(this.record, 'socksProxy', enabled ? { host: '', port: 1080, username: '' } : null)
  }

  get proxyCertType(): CertType {
    return this.record.socksProxy?.ca === undefined ? 'server' : 'self'
  }

  set proxyCertType(type: CertType) {
    const proxy = this.record.socksProxy
    if (!proxy) return
    if (type === 'self') this.$set(proxy, 'ca', '')
    else this.$delete(proxy, 'ca')
  }

  private changeProxyType(type: MqttProxyType) {
    const proxy = this.record.socksProxy
    if (!proxy) return
    this.clearProxyPassword()
    this.$delete(proxy, 'ca')
    this.$set(proxy, 'type', type)
  }

  private clearProxyPassword() {
    this.proxyPassword = ''
    if (this.record.socksProxy) this.$delete(this.record.socksProxy, 'encryptedPassword')
  }

  private defaultRecord: ConnectionModel = getDefaultRecord()

  private record: ConnectionModel = _.cloneDeep(this.defaultRecord)

  @Watch('oper')
  private handleCreateNewConnection(val: string) {
    if (val === 'create') {
      // reinit the form when page jump to creation page
      this.initRecord()
    }
  }

  @Watch('$route.query.parentId')
  private handleDefaultCollectionChange() {
    if (this.oper !== 'create') return
    const { parentId } = this.$route.query
    this.record.parentId = typeof parentId === 'string' ? parentId : null
  }

  get clientIdWithTime() {
    return this.record.clientIdWithTime
  }

  get willPayloadLang(): string {
    return payloadTypeToEditorLang(this.record.will?.lastWillPayloadType ?? 'Plaintext')
  }

  get rules() {
    return {
      name: [
        { required: true, message: this.$t('common.inputRequired') },
        { validator: this.validateName, trigger: 'blur' },
      ],
      path: [{ required: true, message: this.$t('common.inputRequired') }],
      host: [{ required: true, message: this.$t('common.inputRequired') }],
      port: [{ required: true, message: this.$t('common.inputRequired') }],
      // No trigger: Monaco does not fire blur/change events.
      // Runs on save and when the payload format changes.
      'will.lastWillPayload': [{ validator: this.validateWillPayload }],
    }
  }

  private validateWillPayload(rule: FormRule, value: string, callback: (error?: Error) => void) {
    const reason = validatePayloadByType(value, this.record.will?.lastWillPayloadType ?? 'Plaintext')
    if (reason) {
      callback(new Error(`${this.$t('connections.willPayloadTypeError')} ${reason}`))
      return
    }
    callback()
  }

  private handleWillPayloadTypeChange() {
    this.vueForm.validateField?.('will.lastWillPayload')
  }

  get vueForm(): VueForm {
    return this.$refs.form as VueForm
  }

  get leftValue(): string {
    return this.showConnectionList ? LeftValues.Show : LeftValues.Hide
  }

  private async loadDetail(id: string) {
    const { connectionService } = useServices()
    const res: ConnectionModel | undefined = await connectionService.get(id)
    if (res) {
      this.record = res
      this.oldName = res.name
      this.record.protocol = getMQTTProtocol(res)
    }
  }

  private validateForm(): Promise<boolean> {
    return new Promise((resolve, reject) => {
      this.vueForm.validate((valid: boolean) => {
        if (!valid) {
          resolve(false)
          return
        }

        const { ssl, certType, cert, key, ca } = this.record
        const proxy = this.record.socksProxy
        const proxyError = proxy && validateProxy(proxy, this.proxyPassword)
        if (proxyError) {
          this.advancedVisible = true
          this.$message.warning(this.$tc(`connections.${proxyError}`))
          resolve(false)
          return
        }
        if (proxy?.type === 'https' && proxy.ca === '') {
          this.advancedVisible = true
          this.$message.warning(this.$tc('connections.sslFileRequired'))
          resolve(false)
          return
        }
        // SSL File validation
        if (ssl && certType === 'self') {
          if (!cert && !key && !ca) {
            this.$message.warning(this.$tc('connections.sslFileRequired'))
            resolve(false)
            return
          }
        }
        resolve(true)
      })
    })
  }

  private async saveData() {
    const { connectionService } = useServices()
    const data = { ...this.record, parentId: this.record.parentId || null }
    let res: ConnectionModel | undefined = undefined
    if (data.socksProxy && this.proxyPassword) {
      data.socksProxy = { ...data.socksProxy }
      const encryptedPassword = await ipcRenderer.invoke('proxy:encrypt', this.proxyPassword)
      if (!encryptedPassword) {
        this.$message.error(this.$tc('cloud.errors.STORAGE_UNAVAILABLE'))
        return null
      }
      data.socksProxy.encryptedPassword = encryptedPassword
    }
    data.properties = emptyToNull(data.properties)

    if (this.oper === 'create') {
      // create a new connection
      res = await connectionService.create({
        ...data,
        createAt: time.getNowDate(),
        updateAt: time.getNowDate(),
      })
      this.$log.info(`Created for the first time: ${res?.name}, ID: ${res?.id}`)
    } else {
      // update a exisit connection
      if (data.id) {
        res = await connectionService.update(data.id, {
          ...data,
          updateAt: time.getNowDate(),
        })
        this.$log.info(`Connection ${res?.name} was edited, ID: ${res?.id}`)
      }
    }
    return res
  }

  private async handleSave(type: 'connect' | 'save') {
    const valid = await this.validateForm()
    if (!valid) {
      return
    }

    const res = await this.saveData()
    if (res === null) return
    // Save failed
    if (!(res && res.id)) {
      const msgError = this.oper === 'create' ? this.$tc('common.createfailed') : this.$tc('common.editfailed')
      this.$message.error(msgError)
      this.$log.error(msgError)
      return
    }

    if (type === 'save') {
      const { id } = this.$route.params
      this.$emit('refresh')
      this.handleBack(id)
      this.$message.success(this.$tc('common.saveSuccess'))
    } else {
      // update ActiveConnection & connect
      this.changeActiveConnection({
        id: res.id,
        client: {
          connected: false,
        },
      })
      this.$emit('connect')
      this.$router.push(`/recent_connections/${res.id}`)
    }
  }

  private setClientID() {
    this.record.clientId = getClientId()
  }

  // Reverse the status of clientIdWithTime.
  private reverseClientIDWithTime() {
    this.record.clientIdWithTime = !this.record.clientIdWithTime
  }

  private getFileContent(key: 'ca' | 'cert' | 'key' | 'proxyCa') {
    dialog
      .showOpenDialog({
        properties: ['openFile'],
        filters: [
          {
            name: 'CA',
            extensions: key === 'proxyCa' ? ['crt', 'pem', 'cer'] : ['crt', 'key', 'pem', 'jks', 'der', 'cer', 'pfx'],
          },
        ],
      })
      .then((res) => {
        const { filePaths } = res
        if (!filePaths.length) return
        if (key === 'proxyCa') {
          if (this.record.socksProxy) this.record.socksProxy.ca = filePaths[0]
        } else {
          this.record[key] = filePaths[0]
        }
      })
  }

  private handleProtocol(val: Protocol) {
    if (['mqtts', 'wss'].includes(val)) {
      this.record.ssl = true
      this.handleSSL(true)
    } else {
      this.record.ssl = false
      this.handleSSL(false)
    }
  }

  private handleSSL(val: boolean) {
    const { protocol } = this.record
    if (protocol) {
      this.changeProtocol(protocol, val)
      if (!val) {
        this.record.certType = ''
      } else {
        this.record.certType = 'server'
      }
    }
  }

  private handleClean(val: boolean) {
    if (this.record.mqttVersion !== '5.0') {
      return
    }
    if (val && this.record.properties) {
      this.$set(this.record.properties, 'sessionExpiryInterval', 0)
    } else if (!val && this.record.properties) {
      this.$set(this.record.properties, 'sessionExpiryInterval', 7200)
    }
  }

  private changeProtocol(protocol: Protocol | undefined, isSSL: boolean): void | boolean {
    if (!protocol) {
      return false
    }
    if (/ws/gi.test(protocol)) {
      this.record.protocol = isSSL ? 'wss' : 'ws'
    } else if (/mqtt/gi.test(protocol)) {
      this.record.protocol = isSSL ? 'mqtts' : 'mqtt'
    }
  }

  private handleBack(id: string) {
    if (this.oper === 'create' && id === '0') {
      this.$router.push('/recent_connections')
    } else {
      this.$router.push(`/recent_connections/${id}`)
    }
  }

  private handleCollapse(part: 'advanced' | 'willMessage') {
    if (part === 'advanced') {
      this.advancedVisible = !this.advancedVisible
      this.toggleAdvancedVisible({
        advancedVisible: this.advancedVisible,
      })
    } else if (part === 'willMessage') {
      this.willMessageVisible = !this.willMessageVisible
      this.toggleWillMessageVisible({
        willMessageVisible: this.willMessageVisible,
      })
    }
  }

  private async validateName(rule: FormRule, name: string, callBack: NameCallBack) {
    const { connectionService } = useServices()
    const connections = (await connectionService.getAll()) ?? []
    for (const connection of connections) {
      if (this.oper === 'create' && connection.name === name) {
        callBack(this.$tc('connections.duplicateName'))
      } else if (this.oper === 'edit' && name !== this.oldName && connection.name === name) {
        callBack(this.$tc('connections.duplicateName'))
      }
    }
  }

  private async loadSuggestConnections(): Promise<void> {
    const { connectionService } = useServices()
    this.suggestConnections = await connectionService.getLeatests()
  }

  private async loadCollectionOptions() {
    const { collectionService } = useServices()
    const tree = (await collectionService.getAll()) ?? []
    const options: { id: string; label: string }[] = []
    const visit = (nodes: ConnectionModelTree[], path: string[]) => {
      sortConnectionTree(nodes)
      for (const node of nodes) {
        if (!node.isCollection) continue
        const labels = [...path, node.name]
        options.push({ id: node.id, label: labels.join(' / ') })
        visit(node.children, labels)
      }
    }
    visit(tree, [])
    this.collectionOptions = options
    if (this.record.parentId && !options.some(({ id }) => id === this.record.parentId)) {
      this.record.parentId = null
    }
  }

  private createFilter(queryName: string) {
    return (connectionItem: ConnectionSuggestion) => {
      return connectionItem.name.toLowerCase().indexOf(queryName.toLowerCase()) === 0
    }
  }

  private querySearchName(queryName: string, cb: (items: ConnectionSuggestion[]) => void) {
    const connections = [...this.suggestConnections]
    const results = queryName ? connections.filter(this.createFilter(queryName)) : connections
    cb(results.reverse())
  }

  private async handleSelectName(item: ConnectionSuggestion) {
    const { clientId } = item
    const { connectionService } = useServices()
    if (clientId) {
      const query: Partial<ConnectionModel> | undefined = await connectionService.getHistoryByClientID(clientId)
      if (query) {
        this.proxyPassword = ''
        query.clientId = getClientId()
        this.record = { ...this.record, ...query }
      }
    }
  }

  private async initRecord() {
    this.proxyPassword = ''
    const { id } = this.$route.params
    if (this.oper === 'create') {
      this.record = _.cloneDeep(this.defaultRecord)
      this.handleDefaultCollectionChange()
      const { cloudConnection } = this.$route.query
      if (typeof cloudConnection === 'string') {
        try {
          const connection = parseCloudConnection(JSON.parse(cloudConnection))
          Object.assign(this.record, connection)
          this.handleProtocol(connection.protocol)
        } catch {
          this.$message.error(String(this.$t('cloud.errors.OPERATION_DENIED')))
        }
      }
    } else if (this.oper === 'edit' && id !== '0') {
      await this.loadDetail(id)
    }
  }

  private async created() {
    await this.initRecord()
    await this.loadCollectionOptions()
    await this.loadSuggestConnections()
    this.advancedVisible = this.getterAdvancedVisible
    this.willMessageVisible = this.getterWillMessageVisible
  }
}
</script>

<style lang="scss">
@import '~@/assets/scss/mixins.scss';

.connection-form {
  padding: 0 16px;
  .topbar {
    @include flex-space-between;
    min-height: 60px;
    padding: 0 16px;
    -webkit-app-region: drag;
    a,
    button {
      -webkit-app-region: no-drag;
    }
    .tail {
      display: flex;
      align-items: center;
      gap: 8px;

      .connect-btn-group {
        display: flex;
        align-items: center;
        background: var(--color-action-green);
        border-radius: 8px;
        overflow: hidden;

        .connect-btn {
          padding: 0 16px;
          height: 32px;
          line-height: 32px;
          color: var(--color-action-foreground);
          font-size: 13px;
          font-weight: 500;
          transition: background 0.2s ease;

          &:hover {
            background: rgba(255, 255, 255, 0.1);
          }
        }

        .dropdown-btn {
          display: flex;
          align-items: center;
          justify-content: center;
          padding: 0 10px;
          height: 32px;
          border-left: 1px solid rgba(255, 255, 255, 0.2);
          color: var(--color-action-foreground);
          transition: background 0.2s ease;

          &:hover {
            background: rgba(255, 255, 255, 0.1);
          }

          i {
            font-size: 12px;
          }
        }
      }
    }
  }
  .el-form {
    padding-top: 80px;
    padding-bottom: 40px;
    // normal icon operation style
    .icon-oper {
      color: var(--color-text-default);
      line-height: 43px;
      transition: 0.2s color ease;
      &:hover {
        color: var(--color-main-green);
      }
    }
    .unit {
      color: var(--color-text-default);
      line-height: 43px;
      font-size: 12px;
    }
    // icon style without fake class such as `:hover` style
    .icon-oper-pure {
      color: var(--color-text-default);
      line-height: 43px;
      transition: 0.2s color ease;
    }
    // icon active
    .icon-oper-active {
      color: var(--color-main-green);
    }
    .el-form-item__error {
      top: 80%;
    }
    .host-item {
      .el-col-6 {
        padding-left: 0px !important;
      }
      .el-col-18 {
        padding-right: 0px !important;
      }
    }
    .clear-proxy-password {
      background: transparent;
      border: 0;
      padding: 0;
    }
    .proxy-cert-type {
      display: flex;
      flex-wrap: wrap;
      gap: 10px 24px;
      padding: 11px 0;
      .el-radio {
        display: flex;
        align-items: center;
        margin-right: 0;
        line-height: 21px;
        white-space: normal;
      }
    }
    .last-will-payload {
      height: 235px;
      border: 1px solid var(--color-border-default);
      padding: 10px 1px 1px 1px;
      border-top-left-radius: 4px;
      border-top-right-radius: 4px;
    }
    .will-payload-box .el-form-item__error {
      // Flow below the format bar instead of overlapping the editor
      position: static;
      padding-top: 4px;
    }
    .lang-type.will-payload-type {
      display: flex;
      align-items: center;
      justify-content: flex-end;
      padding: 0px 6px 0px 12px;
      .will-payload-type-select {
        width: 118px;
        .el-input__inner {
          height: 26px;
          line-height: 26px;
          border: none;
          background: transparent;
          text-align: right;
          padding-right: 26px;
        }
        .el-input__icon {
          line-height: 26px;
        }
      }
    }
    .content-type-item {
      margin-top: 8px;
    }
    .user-properties-editor {
      padding-left: 12px;
    }
    @include editor-lang-type;
  }
  .info-header {
    @include collapse-btn-icon;
    @include collapse-btn-transform(0deg, 180deg);
  }
  .item-secure {
    .el-form-item__content {
      display: flex;
      align-items: center;
      .tooltip-secure {
        margin-left: 10px;
      }
    }
  }
}
</style>
