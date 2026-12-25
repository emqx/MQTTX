<template>
  <div class="settings-view rightbar">
    <h1 class="titlebar">{{ $t('settings.settings') }}</h1>
    <div class="settings-general">
      <div class="settings-title">{{ $t('settings.general') }}</div>

      <el-divider></el-divider>

      <el-row class="settings-item" type="flex" justify="space-between" align="middle">
        <el-col :span="20">
          <label>{{ $t('settings.language') }}</label>
        </el-col>
        <el-col :span="4">
          <el-select
            class="settings-options"
            :value="currentLang"
            size="mini"
            @change="handleSelectChange('lang', $event)"
          >
            <el-option v-for="(lang, index) in langOptions" :key="index" :label="lang.label" :value="lang.value">
            </el-option>
          </el-select>
        </el-col>
      </el-row>

      <el-divider></el-divider>

      <el-row class="settings-item" type="flex" justify="space-between">
        <el-col :span="20">
          <label>{{ $t('settings.automatically') }}</label>
        </el-col>
        <el-col :span="4">
          <el-switch
            :value="autoCheck"
            active-color="var(--color-action-green)"
            inactive-color="#A2A9B0"
            @change="handleAutoCheckSwitchChange"
          >
          </el-switch>
        </el-col>
      </el-row>

      <el-divider></el-divider>

      <el-row class="settings-item" type="flex" justify="space-between">
        <el-col :span="20">
          <label>{{ $t('settings.autoResub') }}</label>
          <el-tooltip
            placement="top"
            :effect="currentTheme !== 'light' ? 'light' : 'dark'"
            :open-delay="500"
            :content="$t('settings.autoResubDesc')"
          >
            <a href="javascript:;" class="icon-oper">
              <i class="el-icon-warning-outline"></i>
            </a>
          </el-tooltip>
        </el-col>
        <el-col :span="4">
          <el-switch
            :value="autoResub"
            active-color="var(--color-action-green)"
            inactive-color="#A2A9B0"
            @change="handleAutoResubSwitchChange"
          >
          </el-switch>
        </el-col>
      </el-row>

      <el-divider></el-divider>

      <el-row class="settings-item" type="flex" justify="space-between">
        <el-col :span="20">
          <label>{{ $t('settings.multiTopics') }}</label>
          <el-tooltip
            placement="top"
            :effect="currentTheme !== 'light' ? 'light' : 'dark'"
            :open-delay="500"
            :content="$t('settings.multiTopicsDesc')"
          >
            <a href="javascript:;" class="icon-oper">
              <i class="el-icon-warning-outline"></i>
            </a>
          </el-tooltip>
        </el-col>
        <el-col :span="4">
          <el-switch
            :value="multiTopics"
            active-color="var(--color-action-green)"
            inactive-color="#A2A9B0"
            @change="handleMultiTopicsSwitchChange"
          >
          </el-switch>
        </el-col>
      </el-row>

      <el-divider></el-divider>

      <el-row class="settings-item" type="flex" justify="space-between" align="middle">
        <el-col :span="20">
          <label>{{ $t('settings.maxReconnectTimes') }}</label>
        </el-col>
        <el-col :span="4">
          <el-input-number size="mini" :value="maxReconnectTimes" :min="1" @change="handleInputChanged">
          </el-input-number>
        </el-col>
      </el-row>

      <el-divider></el-divider>

      <el-row class="settings-item" type="flex" justify="space-between" align="middle">
        <el-col :span="14">
          <label>{{ $t('settings.maxPayloadDisplaySize') }}</label>
          <el-tooltip placement="top" :effect="currentTheme !== 'light' ? 'light' : 'dark'" :open-delay="500">
            <div slot="content" v-html="$t('settings.maxPayloadDisplaySizeDesc')"></div>
            <a href="javascript:;" class="icon-oper">
              <i class="el-icon-warning-outline"></i>
            </a>
          </el-tooltip>
        </el-col>
        <el-col :span="10" class="settings-slider-col">
          <PayloadSizeControl
            :value="payloadDisplaySizeValue"
            :min="minPayloadDisplaySize"
            :max="maxPayloadDisplaySizeLimit"
            :step="payloadDisplaySizeStep"
            :presets="payloadDisplaySizePresets"
            @change="handleMaxPayloadDisplaySizeChange"
          />
        </el-col>
      </el-row>

      <el-divider></el-divider>
    </div>

    <div class="settings-appearance">
      <div class="settings-title">{{ $t('settings.appearance') }}</div>

      <el-divider></el-divider>

      <el-row class="settings-item" type="flex" justify="space-between">
        <el-col :span="20">
          <label>{{ $t('settings.syncOsTheme') }}</label>
          <el-tooltip
            placement="top"
            :effect="currentTheme !== 'light' ? 'light' : 'dark'"
            :open-delay="500"
            :content="$t('settings.syncOsThemeDesc')"
          >
            <a href="javascript:;" class="icon-oper">
              <i class="el-icon-warning-outline"></i>
            </a>
          </el-tooltip>
        </el-col>
        <el-col :span="4">
          <el-switch
            :value="syncOsTheme"
            active-color="var(--color-action-green)"
            inactive-color="#A2A9B0"
            @change="handleSyncOsThemeSwitchChange"
          >
          </el-switch>
        </el-col>
      </el-row>

      <el-divider></el-divider>

      <el-row class="settings-item" type="flex" justify="space-between" align="middle">
        <el-col :span="20">
          <label>{{ $t('settings.theme') }}</label>
        </el-col>
        <el-col :span="4">
          <el-select
            class="settings-options"
            :value="currentTheme"
            size="mini"
            :disabled="syncOsTheme"
            @change="handleSelectChange('theme', $event)"
          >
            <el-option
              v-for="(theme, index) in themeOptions"
              :key="index"
              :label="$t(`settings.${theme.value}`)"
              :value="theme.value"
            >
            </el-option>
          </el-select>
        </el-col>
      </el-row>

      <el-divider></el-divider>

      <el-row class="settings-item" type="flex" justify="space-between">
        <el-col :span="20">
          <label>{{ $t('settings.jsonHighlight') }}</label>
          <el-tooltip placement="top" :effect="currentTheme !== 'light' ? 'light' : 'dark'" :open-delay="500">
            <div slot="content" v-html="$t('settings.jsonHighlightDesc')"></div>
            <a href="javascript:;" class="icon-oper">
              <i class="el-icon-warning-outline"></i>
            </a>
          </el-tooltip>
        </el-col>
        <el-col :span="4">
          <el-switch
            :value="jsonHighlight"
            active-color="var(--color-action-green)"
            inactive-color="#A2A9B0"
            @change="handleJsonHighlightSwitchChange"
          >
          </el-switch>
        </el-col>
      </el-row>

      <el-divider></el-divider>
    </div>

    <div class="settings-advanced">
      <div class="settings-title">{{ $t('settings.extends') }}</div>
      <el-divider></el-divider>
      <el-row class="settings-item" type="flex" justify="space-between" align="middle">
        <el-col :span="20">
          <label>MQTTX CLI</label>
          <el-tooltip placement="top" :effect="currentTheme !== 'light' ? 'light' : 'dark'" :open-delay="500">
            <div slot="content" v-html="$t('settings.installCLITips')"></div>
            <a href="javascript:;" class="icon-oper">
              <i class="el-icon-warning-outline"></i>
            </a>
          </el-tooltip>
        </el-col>
        <el-col :span="4">
          <el-button
            class="settings-btn"
            type="primary"
            size="mini"
            icon="el-icon-download"
            :loading="installing"
            @click="handleInstallCLI"
          >
          </el-button>
        </el-col>
      </el-row>
      <el-divider></el-divider>
      <el-dialog
        width="50%"
        :title="$t('settings.downloadingCLI')"
        :close-on-click-modal="false"
        :visible.sync="progressVisible"
        :show-close="false"
        append-to-body
      >
        <el-progress :percentage="progressValue" color="var(--color-main-green)"></el-progress>
      </el-dialog>
    </div>

    <div class="settings-advanced">
      <div class="settings-title">{{ $t('settings.advanced') }}</div>
      <el-divider></el-divider>

      <el-row class="settings-item" type="flex" justify="space-between">
        <el-col :span="20">
          <label>{{ $t('log.logLevel') }}</label>
          <el-tooltip placement="top" :effect="currentTheme !== 'light' ? 'light' : 'dark'" :open-delay="500">
            <div slot="content" v-html="$t('log.logLevelDesc')"></div>
            <a href="javascript:;" class="icon-oper">
              <i class="el-icon-warning-outline"></i>
            </a>
          </el-tooltip>
        </el-col>
        <el-col :span="4">
          <el-select class="settings-options" :value="logLevel" size="mini" @change="handleLevelChange">
            <el-option label="DEBUG" value="debug"></el-option>
            <el-option label="INFO" value="info"></el-option>
            <el-option label="WARN" value="warn"></el-option>
            <el-option label="ERROR" value="error"></el-option>
          </el-select>
        </el-col>
      </el-row>

      <el-divider></el-divider>

      <el-row class="settings-item" type="flex" justify="space-between" align="middle">
        <el-col :span="20">
          <label>{{ $t('settings.dataRecovery') }}</label>
        </el-col>
        <el-col :span="4">
          <el-button class="settings-btn" type="primary" size="mini" icon="el-icon-upload2" @click="handleImportData">
          </el-button>
        </el-col>
      </el-row>
      <el-divider></el-divider>

      <el-row class="settings-item" type="flex" justify="space-between" align="middle">
        <el-col :span="20">
          <label>{{ $t('settings.dataBackup') }}</label>
        </el-col>

        <el-col :span="4">
          <el-button class="settings-btn" type="primary" size="mini" icon="el-icon-printer" @click="handleExportData">
          </el-button>
        </el-col>
      </el-row>
      <el-divider></el-divider>

      <el-row class="settings-item" type="flex" justify="space-between" align="middle">
        <el-col :span="20">
          <label>{{ $t('settings.historyCleanup') }}</label>
        </el-col>
        <el-col :span="4">
          <el-button
            class="settings-btn"
            type="danger"
            size="mini"
            icon="el-icon-delete"
            @click="handleCleanupHistoryData"
          >
          </el-button>
        </el-col>
      </el-row>
      <el-divider></el-divider>

      <el-row class="settings-item" type="flex" justify="space-between" align="middle">
        <el-col :span="20">
          <label>{{ $t('settings.ignoreQoS0Message') }}</label>
          <el-tooltip
            placement="top"
            :effect="currentTheme !== 'light' ? 'light' : 'dark'"
            :open-delay="500"
            :content="$t('settings.ignoreQoS0MessageDesc')"
          >
            <a href="javascript:;" class="icon-oper">
              <i class="el-icon-warning-outline"></i>
            </a>
          </el-tooltip>
        </el-col>
        <el-col :span="4">
          <el-switch
            :value="ignoreQoS0Message"
            active-color="var(--color-action-green)"
            inactive-color="#A2A9B0"
            @change="handleIgnoreQoS0MessageSwitchChange"
          >
          </el-switch>
        </el-col>
      </el-row>
      <el-divider></el-divider>

      <el-row class="settings-item" type="flex" justify="space-between" align="middle">
        <el-col :span="20">
          <label>{{ $t('settings.batchPublishEnabled') }}</label>
          <el-tooltip
            placement="top"
            :effect="currentTheme !== 'light' ? 'light' : 'dark'"
            :open-delay="500"
            :content="$t('settings.batchPublishEnabledDesc')"
          >
            <a href="javascript:;" class="icon-oper"><i class="el-icon-warning-outline"></i></a>
          </el-tooltip>
        </el-col>
        <el-col :span="4">
          <el-switch
            :value="batchPublishEnabled"
            active-color="var(--color-action-green)"
            inactive-color="#A2A9B0"
            @change="handleBatchPublishEnabledChange"
          />
        </el-col>
      </el-row>
      <el-divider></el-divider>

      <el-row class="settings-item" type="flex" justify="space-between" align="middle">
        <el-col :span="20">
          <label>{{ $t('settings.batchStorageMode') }}</label>
          <el-tooltip
            placement="top"
            :effect="currentTheme !== 'light' ? 'light' : 'dark'"
            :open-delay="500"
            :content="$t('settings.batchStorageModeDesc', { items: batchSummaryItems, bytes: batchSummaryBytes })"
          >
            <a href="javascript:;" class="icon-oper"><i class="el-icon-warning-outline"></i></a>
          </el-tooltip>
        </el-col>
        <el-col :span="4"
          ><el-select
            class="settings-options"
            size="mini"
            :value="batchStorageMode"
            @change="handleBatchStorageModeChange"
            ><el-option value="full" :label="$t('settings.batchFull')" /><el-option
              value="summary"
              :label="$t('settings.batchSummaryOnly')" /></el-select
        ></el-col>
      </el-row>
      <el-divider></el-divider>
      <el-row class="settings-item" type="flex" justify="space-between" align="middle">
        <el-col :span="20">
          <label>{{ $t('settings.batchMaxItems') }}</label>
          <el-tooltip
            placement="top"
            :effect="currentTheme !== 'light' ? 'light' : 'dark'"
            :open-delay="500"
            :content="$t('settings.batchMaxItemsDesc', { min: minBatchMaxItems, max: maxBatchMaxItems })"
          >
            <a href="javascript:;" class="icon-oper"><i class="el-icon-warning-outline"></i></a>
          </el-tooltip>
        </el-col>
        <el-col :span="4"
          ><el-input-number
            size="mini"
            :value="batchMaxItems"
            :min="minBatchMaxItems"
            :max="maxBatchMaxItems"
            @change="handleBatchLimitChange($event, 'items')"
            @change.native.capture="handleBatchLimitInput($event, 'items')"
        /></el-col>
      </el-row>
      <el-divider></el-divider>
      <el-row class="settings-item" type="flex" justify="space-between" align="middle">
        <el-col :span="20">
          <label>{{ $t('settings.batchMaxBytes') }}</label>
          <el-tooltip
            placement="top"
            :effect="currentTheme !== 'light' ? 'light' : 'dark'"
            :open-delay="500"
            :content="
              $t('settings.batchMaxBytesDesc', {
                min: minBatchMaxBytes,
                max: maxBatchMaxBytes,
                default: defaultBatchMaxBytes,
              })
            "
          >
            <a href="javascript:;" class="icon-oper"><i class="el-icon-warning-outline"></i></a>
          </el-tooltip>
        </el-col>
        <el-col :span="4"
          ><el-input-number
            size="mini"
            :value="batchMaxBytes"
            :min="minBatchMaxBytes"
            :max="maxBatchMaxBytes"
            @change="handleBatchLimitChange($event, 'bytes')"
            @change.native.capture="handleBatchLimitInput($event, 'bytes')"
        /></el-col>
      </el-row>
      <el-divider></el-divider>

      <el-row class="settings-item" type="flex" justify="space-between">
        <el-col :span="20">
          <label>{{ $t('settings.topicWhitespaceDetection') }}</label>
          <el-tooltip
            placement="top"
            :effect="currentTheme !== 'light' ? 'light' : 'dark'"
            :open-delay="500"
            :content="$t('settings.topicWhitespaceDetectionDesc')"
          >
            <a href="javascript:;" class="icon-oper">
              <i class="el-icon-warning-outline"></i>
            </a>
          </el-tooltip>
        </el-col>
        <el-col :span="4">
          <el-switch
            :value="topicWhitespaceDetection"
            active-color="var(--color-action-green)"
            inactive-color="#A2A9B0"
            @change="handleTopicWhitespaceDetectionChange"
          >
          </el-switch>
        </el-col>
      </el-row>
      <el-divider></el-divider>

      <el-row class="settings-item" type="flex" justify="space-between">
        <el-col :span="20">
          <label>{{ $t('settings.decompressGzip') }}</label>
          <el-tooltip
            placement="top"
            :effect="currentTheme !== 'light' ? 'light' : 'dark'"
            :open-delay="500"
            :content="$t('settings.decompressGzipDesc')"
          >
            <a href="javascript:;" class="icon-oper">
              <i class="el-icon-warning-outline"></i>
            </a>
          </el-tooltip>
        </el-col>
        <el-col :span="4">
          <el-switch
            :value="decompressGzip"
            active-color="var(--color-action-green)"
            inactive-color="#A2A9B0"
            @change="handleDecompressGzipChange"
          >
          </el-switch>
        </el-col>
      </el-row>
      <el-divider></el-divider>

      <el-row class="settings-item" type="flex" justify="space-between">
        <el-col :span="20">
          <label>{{ $t('settings.enableHardwareAcceleration') }}</label>
          <el-tooltip
            placement="top"
            :effect="currentTheme !== 'light' ? 'light' : 'dark'"
            :open-delay="500"
            :content="$t('settings.enableHardwareAccelerationDesc')"
          >
            <span class="icon-oper" role="button" tabindex="0">
              <i class="el-icon-warning-outline"></i>
            </span>
          </el-tooltip>
        </el-col>
        <el-col :span="4">
          <el-switch
            :value="enableHardwareAcceleration"
            active-color="var(--color-action-green)"
            inactive-color="#A2A9B0"
            @change="handleEnableHardwareAccelerationChange"
          >
          </el-switch>
        </el-col>
      </el-row>
      <el-divider></el-divider>

      <ImportData :visible.sync="showImportData" />
      <ExportData :visible.sync="showExportData" />
      <ClearUpHistoryData :visible.sync="showHistoryData" />
    </div>

    <div class="settings-agent">
      <div class="settings-title">MQTTX Agent</div>
      <el-divider></el-divider>

      <el-row class="settings-item" type="flex" justify="space-between" align="middle">
        <el-col :span="20">
          <label>{{ $t('settings.enableAgent') }}</label>
        </el-col>
        <el-col :span="4">
          <el-switch
            :value="enableAgent"
            active-color="var(--color-action-green)"
            inactive-color="#A2A9B0"
            @change="handleEnableAgentSwitchChange"
          >
          </el-switch>
        </el-col>
      </el-row>
      <el-divider></el-divider>

      <el-row class="settings-item" type="flex" justify="space-between" align="middle">
        <el-col :span="18">
          <label>{{ $t('settings.agentApiHost') }}</label>
        </el-col>
        <el-col :span="6">
          <el-autocomplete
            size="mini"
            type="text"
            clearable
            v-model.trim="aiConfig.openAIAPIHost"
            :fetch-suggestions="queryAIAPIHost"
            :disabled="!enableAgent"
            :placeholder="defaultAIAPIHost"
            @select="handleAIConfigHostSelected"
            @change="handleAIConfigChanged('host')"
          ></el-autocomplete>
        </el-col>
      </el-row>
      <el-divider></el-divider>

      <el-row class="settings-item" type="flex" justify="space-between" align="middle">
        <el-col :span="18">
          <label>{{ $t('settings.agentApiKey') }}</label>
        </el-col>
        <el-col :span="6">
          <el-input
            size="mini"
            v-model.trim="aiConfig.openAIAPIKey"
            placeholder="sk-*******"
            type="password"
            clearable
            :disabled="!enableAgent"
            @clear="handleAIConfigChanged('apiKey')"
            @blur="handleAIConfigChanged('apiKey')"
          ></el-input>
        </el-col>
      </el-row>
      <el-divider></el-divider>

      <el-row class="settings-item" type="flex" justify="space-between" align="middle">
        <el-col :span="18">
          <label>{{ $t('settings.model') }}</label>
        </el-col>
        <el-col :span="6" v-click-outside="handleClickPresetOutside">
          <transition name="el-zoom-in-bottom">
            <el-cascader-panel
              v-if="showAIModelsSelect"
              class="ai-models-select"
              :options="AImodelsOptions"
              :props="{ emitPath: false }"
              :value="aiConfig.model"
              @change="handleAIConfigModelSelected"
            >
              <template slot-scope="{ node }">
                <ai-provider-icon :provider="node.path[0]" :model="node.path[1]" />
                <span>{{ node.label }}</span>
              </template>
            </el-cascader-panel>
          </transition>
          <el-input
            size="mini"
            :value="modelInputFocused ? aiConfig.model : modelLabel"
            :placeholder="defaultAIModel"
            type="text"
            clearable
            spellcheck="false"
            :disabled="!enableAgent"
            @clear="handleAIConfigChanged('model')"
            @blur="handleModelBlur"
            @focus="handleModelFocus"
            @input="handleModelInput"
          ></el-input>
        </el-col>
      </el-row>
      <el-divider></el-divider>

      <template v-if="showReasoning">
        <el-row class="settings-item" type="flex" justify="space-between" align="middle">
          <label for="agent-reasoning">{{ $t('settings.agentReasoning') }}</label>
          <AgentReasoningOptions
            id="agent-reasoning"
            :model="aiConfig.model"
            :value="agentReasoning"
            :disabled="!enableAgent"
            @change="actionSetAgentReasoning({ agentReasoning: $event })"
          />
        </el-row>
        <el-divider></el-divider>
      </template>

      <el-row class="settings-item" type="flex" justify="space-between" align="middle">
        <el-col :span="18">
          <label>{{ $t('settings.agentPermissionMode') }}</label>
        </el-col>
        <el-col :span="6">
          <el-select
            size="mini"
            :value="agentPermissionMode"
            :disabled="!enableAgent"
            @change="handlePermissionModeChange"
          >
            <el-option :value="'ask'" :label="$t('settings.agentPermissionModeAsk')"></el-option>
            <el-option :value="'auto'" :label="$t('settings.agentPermissionModeAuto')"></el-option>
          </el-select>
        </el-col>
      </el-row>
      <el-divider></el-divider>

      <el-row class="settings-item" type="flex" justify="space-between" align="middle">
        <el-col :span="20">
          <label>{{ $t('settings.agentMaxSteps') }}</label>
        </el-col>
        <el-col :span="4">
          <el-input-number
            size="mini"
            :value="agentMaxSteps"
            :min="minAgentMaxSteps"
            :max="maxAgentMaxSteps"
            :disabled="!enableAgent"
            @change="handleMaxStepsChange"
          ></el-input-number>
        </el-col>
      </el-row>
      <el-divider></el-divider>

      <el-row class="settings-item" type="flex" justify="space-between" align="middle">
        <el-col :span="18">
          <label>{{ $t('settings.agentInstructions') }}</label>
          <el-tooltip
            placement="top"
            :effect="currentTheme !== 'light' ? 'light' : 'dark'"
            :open-delay="500"
            :content="$t('settings.agentInstructionsDesc')"
          >
            <a href="javascript:;" class="icon-oper"><i class="el-icon-warning-outline"></i></a>
          </el-tooltip>
        </el-col>
        <el-col :span="6">
          <el-button
            class="instructions-btn"
            size="mini"
            :disabled="!enableAgent"
            @click="showAgentInstructions = true"
          >
            {{ $t(`settings.agentInstructionsPresets.${agentInstructions.preset}`) }}
            <i class="el-icon-edit"></i>
          </el-button>
        </el-col>
      </el-row>
      <el-divider></el-divider>

      <el-row class="settings-item" type="flex" justify="space-between" align="middle">
        <el-col :span="20">
          <label>{{ $t('settings.agentSuggestion') }}</label>
          <el-tooltip
            placement="top"
            :effect="currentTheme !== 'light' ? 'light' : 'dark'"
            :open-delay="500"
            :content="$t('settings.agentSuggestionDesc')"
          >
            <a href="javascript:;" class="icon-oper"><i class="el-icon-warning-outline"></i></a>
          </el-tooltip>
        </el-col>
        <el-col :span="4">
          <el-switch
            :value="agentSuggestion"
            :disabled="!enableAgent"
            active-color="var(--color-action-green)"
            inactive-color="#A2A9B0"
            @change="actionSetAgentSuggestion({ agentSuggestion: $event })"
          />
        </el-col>
      </el-row>
      <el-divider></el-divider>

      <AgentInstructionsDialog :visible.sync="showAgentInstructions" />
    </div>

    <MCP-settings v-if="enableAgent" />
  </div>
</template>

<script lang="ts">
import { Component, Vue } from 'vue-property-decorator'
import { Getter, Action } from 'vuex-class'
import { ipcRenderer } from 'electron'
import { app as remoteApp } from '@electron/remote'
import ImportData from '@/components/ImportData.vue'
import ExportData from '@/components/ExportData.vue'
import ClearUpHistoryData from '@/components/ClearUpHistoryData.vue'
import ClickOutside from 'vue-click-outside'
import _ from 'lodash'
import { AImodelsOptions, AIAPIHostOptions, getModelLabel, supportsReasoning } from '@/utils/ai/models'
import type { AgentReasoning } from '@/utils/ai/reasoning'
import type { AgentInstructions } from '@/utils/ai/agent/instructions'
import type { PermissionMode } from '@/utils/ai/agent/approval'
import { isAutoConfirmedInSession, rememberAutoConfirmed } from '@/utils/ai/agent/permissionMode'
import {
  DEFAULT_AI_API_HOST,
  DEFAULT_AI_MODEL,
  MAX_AGENT_MAX_STEPS,
  MIN_BATCH_MAX_ITEMS,
  MAX_BATCH_MAX_ITEMS,
  MIN_BATCH_MAX_BYTES,
  MAX_BATCH_MAX_BYTES,
  DEFAULT_BATCH_MAX_BYTES,
  normalizeBatchMaxItems,
  normalizeBatchMaxBytes,
  MAX_MAX_PAYLOAD_DISPLAY_SIZE,
  MIN_AGENT_MAX_STEPS,
  MIN_MAX_PAYLOAD_DISPLAY_SIZE,
  normalizeMaxPayloadDisplaySize,
} from '@/utils/data'
import { BATCH_SUMMARY_ITEMS, BATCH_SUMMARY_BYTES } from '@/utils/batchPayload'
import { formatBytes } from '@/utils/formatter'

import { applyLangChange, applyThemeChange, themeFromOs } from '@/utils/settingsEffects'
import AgentInstructionsDialog from '@/components/agent/AgentInstructionsDialog.vue'
import AgentReasoningOptions from '@/components/agent/AgentReasoningOptions.vue'
import MCPSettings from '@/components/agent/MCPSettings.vue'
import PayloadSizeControl from '@/components/PayloadSizeControl.vue'
import AiProviderIcon from '@/components/AiProviderIcon.vue'

@Component({
  components: {
    ImportData,
    ExportData,
    ClearUpHistoryData,
    MCPSettings,
    PayloadSizeControl,
    AiProviderIcon,
    AgentInstructionsDialog,
    AgentReasoningOptions,
  },
  directives: {
    ClickOutside,
  },
})
export default class Settings extends Vue {
  @Action('TOGGLE_THEME') private actionTheme!: (payload: { currentTheme: string }) => void
  @Action('TOGGLE_LANG') private actionLang!: (payload: { currentLang: string }) => void
  @Action('TOGGLE_AUTO_CHECK') private actionAutoCheck!: (payload: { autoCheck: boolean }) => void
  @Action('TOGGLE_AUTO_RESUB') private actionAutoResub!: (payload: { autoResub: boolean }) => void
  @Action('TOGGLE_SYNC_OS_THEME') private actionSyncOsTheme!: (payload: { syncOsTheme: boolean }) => void
  @Action('SET_MAX_RECONNECT_TIMES') private actionMaxReconnectTimes!: (payload: { maxReconnectTimes: number }) => void
  @Action('TOGGLE_MULTI_TOPICS') private actionToggleMultiTopics!: (payload: { multiTopics: boolean }) => void
  @Action('TOGGLE_JSON_HIGHLIGHT') private actionToggleJsonHighlight!: (payload: { jsonHighlight: boolean }) => void
  @Action('TOGGLE_ENABLE_AGENT') private actionToggleEnableAgent!: (payload: { enableAgent: boolean }) => void
  @Action('SET_OPEN_AI_HOST') private actionSetOpenAIAPIHost!: (payload: { openAIAPIHost: string }) => void
  @Action('SET_OPEN_AI_API_KEY') private actionSetOpenAIAPIKey!: (payload: { openAIAPIKey: string }) => void
  @Action('SET_MODEL') private actionSetModel!: (payload: { model: App['model'] }) => void
  @Action('SET_LOG_LEVEL') private actionSetLogLevel!: (payload: { logLevel: LogLevel }) => void
  @Action('TOGGLE_IGNORE_QOS0_MESSAGE') private actionToggleIgnoreQoS0Message!: (payload: {
    ignoreQoS0Message: boolean
  }) => void
  @Action('TOGGLE_TOPIC_WHITESPACE_DETECTION') private actionToggleTopicWhitespaceDetection!: (payload: {
    topicWhitespaceDetection: boolean
  }) => void
  @Action('TOGGLE_DECOMPRESS_GZIP') private actionToggleDecompressGzip!: (payload: { decompressGzip: boolean }) => void
  @Action('SET_MAX_PAYLOAD_DISPLAY_SIZE') private actionSetMaxPayloadDisplaySize!: (payload: {
    maxPayloadDisplaySize: number
  }) => void
  @Action('TOGGLE_ENABLE_HARDWARE_ACCELERATION') private actionToggleEnableHardwareAcceleration!: (payload: {
    enableHardwareAcceleration: boolean
  }) => void

  @Action('SET_AGENT_PERMISSION_MODE') private actionSetAgentPermissionMode!: (payload: {
    agentPermissionMode: PermissionMode
  }) => void
  @Action('SET_AGENT_MAX_STEPS') private actionSetAgentMaxSteps!: (payload: { agentMaxSteps: number }) => void
  @Action('SET_AGENT_REASONING') private actionSetAgentReasoning!: (payload: { agentReasoning: AgentReasoning }) => void
  @Action('SET_AGENT_SUGGESTION') private actionSetAgentSuggestion!: (payload: { agentSuggestion: boolean }) => void

  @Action('SET_BATCH_PUBLISH_ENABLED') private actionBatchPublishEnabled!: (payload: {
    batchPublishEnabled: boolean
  }) => void
  @Action('SET_BATCH_STORAGE_MODE') private actionBatchStorageMode!: (payload: {
    batchStorageMode: App['batchStorageMode']
  }) => void
  @Action('SET_BATCH_MAX_ITEMS') private actionBatchMaxItems!: (payload: { batchMaxItems: number }) => void
  @Action('SET_BATCH_MAX_BYTES') private actionBatchMaxBytes!: (payload: { batchMaxBytes: number }) => void

  @Getter('currentTheme') private currentTheme!: Theme
  @Getter('currentLang') private currentLang!: Language
  @Getter('autoCheck') private autoCheck!: boolean
  @Getter('autoResub') private autoResub!: boolean
  @Getter('syncOsTheme') private syncOsTheme!: boolean
  @Getter('maxReconnectTimes') private maxReconnectTimes!: number
  @Getter('multiTopics') private multiTopics!: boolean
  @Getter('jsonHighlight') private jsonHighlight!: boolean
  @Getter('enableAgent') private enableAgent!: boolean
  @Getter('agentPermissionMode') private agentPermissionMode!: PermissionMode
  @Getter('agentMaxSteps') private agentMaxSteps!: number
  @Getter('agentSuggestion') private agentSuggestion!: boolean
  @Getter('agentInstructions') private agentInstructions!: AgentInstructions
  @Getter('agentReasoning') private agentReasoning!: AgentReasoning
  @Getter('openAIAPIHost') private openAIAPIHost!: string
  @Getter('openAIAPIKey') private openAIAPIKey!: string
  @Getter('model') private model!: App['model']
  @Getter('logLevel') private logLevel!: LogLevel
  @Getter('ignoreQoS0Message') private ignoreQoS0Message!: boolean
  @Getter('topicWhitespaceDetection') private topicWhitespaceDetection!: boolean
  @Getter('decompressGzip') private decompressGzip!: boolean
  @Getter('maxPayloadDisplaySize') private maxPayloadDisplaySize!: number
  @Getter('enableHardwareAcceleration') private enableHardwareAcceleration!: boolean
  @Getter('batchPublishEnabled') private batchPublishEnabled!: boolean
  @Getter('batchStorageMode') private batchStorageMode!: App['batchStorageMode']
  @Getter('batchMaxItems') private batchMaxItems!: number
  @Getter('batchMaxBytes') private batchMaxBytes!: number

  private showAIModelsSelect = false
  private modelInputFocused = false

  get modelLabel(): string {
    return getModelLabel(this.aiConfig.model)
  }

  get showReasoning(): boolean {
    return supportsReasoning(this.aiConfig.model)
  }

  private langOptions: Options[] = [
    { label: '简体中文', value: 'zh' },
    { label: 'English', value: 'en' },
    { label: '日本語', value: 'ja' },
    { label: 'Türkçe', value: 'tr' },
    { label: 'Magyar', value: 'hu' },
    { label: '한국어', value: 'ko' },
  ]
  private themeOptions: Options[] = [
    { label: 'Light', value: 'light' },
    { label: 'Dark', value: 'dark' },
    { label: 'Night', value: 'night' },
  ]
  private AImodelsOptions = AImodelsOptions.map(({ value, children }) => ({ value, label: value, children }))
  private defaultAIAPIHost = DEFAULT_AI_API_HOST
  private defaultAIModel = DEFAULT_AI_MODEL
  private showImportData = false
  private showExportData = false
  private showHistoryData = false
  private showAgentInstructions = false
  private minBatchMaxItems = MIN_BATCH_MAX_ITEMS
  private maxBatchMaxItems = MAX_BATCH_MAX_ITEMS
  private minBatchMaxBytes = MIN_BATCH_MAX_BYTES
  private maxBatchMaxBytes = MAX_BATCH_MAX_BYTES
  private defaultBatchMaxBytes = DEFAULT_BATCH_MAX_BYTES
  private batchSummaryItems = BATCH_SUMMARY_ITEMS
  private batchSummaryBytes = BATCH_SUMMARY_BYTES
  private minAgentMaxSteps = MIN_AGENT_MAX_STEPS
  private maxAgentMaxSteps = MAX_AGENT_MAX_STEPS
  private minPayloadDisplaySize = MIN_MAX_PAYLOAD_DISPLAY_SIZE
  private maxPayloadDisplaySizeLimit = MAX_MAX_PAYLOAD_DISPLAY_SIZE
  private payloadDisplaySizeStep = MIN_MAX_PAYLOAD_DISPLAY_SIZE
  private payloadDisplaySizeValue = MIN_MAX_PAYLOAD_DISPLAY_SIZE
  private payloadDisplaySizePresets = [
    MIN_MAX_PAYLOAD_DISPLAY_SIZE,
    24 * 1024,
    32 * 1024,
    64 * 1024,
    128 * 1024,
    256 * 1024,
    512 * 1024,
    1024 * 1024,
    MAX_MAX_PAYLOAD_DISPLAY_SIZE,
  ]

  private aiConfig: {
    model: App['model']
    openAIAPIKey: string
    openAIAPIHost: string
  } = {
    model: DEFAULT_AI_MODEL,
    openAIAPIKey: '',
    openAIAPIHost: DEFAULT_AI_API_HOST,
  }

  // The plaintext key last loaded or saved, so an unchanged blur of the key input saves nothing
  private decryptedAPIKey = ''

  private handleMaxPayloadDisplaySizeChange(value: number) {
    const normalizedValue = normalizeMaxPayloadDisplaySize(value)
    if (normalizedValue !== value) {
      const message = this.$t('settings.maxPayloadDisplaySizeRange', {
        min: formatBytes(MIN_MAX_PAYLOAD_DISPLAY_SIZE),
        max: formatBytes(MAX_MAX_PAYLOAD_DISPLAY_SIZE),
      }) as string
      this.$message.warning(message)
    }
    this.payloadDisplaySizeValue = normalizedValue
    this.actionSetMaxPayloadDisplaySize({ maxPayloadDisplaySize: normalizedValue })
  }

  private handleSelectChange(type: 'lang' | 'theme', value: string | number | boolean): void {
    if (type === 'theme') {
      this.actionTheme({ currentTheme: value as string })
      applyThemeChange(value as string)
    } else if (type === 'lang') {
      this.actionLang({ currentLang: value as string })
      applyLangChange(value as string)
    }
  }

  private handleAutoCheckSwitchChange(value: boolean) {
    this.actionAutoCheck({ autoCheck: value })
  }

  private handleAutoResubSwitchChange(value: boolean) {
    this.actionAutoResub({ autoResub: value })
  }

  private handleSyncOsThemeSwitchChange(value: boolean) {
    if (value) {
      this.handleSelectChange('theme', themeFromOs())
    }
    this.actionSyncOsTheme({ syncOsTheme: value })
  }

  private handleMultiTopicsSwitchChange(value: boolean) {
    this.actionToggleMultiTopics({ multiTopics: value })
  }

  private handleTopicWhitespaceDetectionChange(value: boolean) {
    this.actionToggleTopicWhitespaceDetection({ topicWhitespaceDetection: value })
  }

  private handleDecompressGzipChange(value: boolean) {
    this.actionToggleDecompressGzip({ decompressGzip: value })
  }

  private handleEnableHardwareAccelerationChange(value: boolean) {
    this.actionToggleEnableHardwareAcceleration({ enableHardwareAcceleration: value })
    this.promptAppRestart()
  }

  private handleInputChanged(value: number) {
    this.actionMaxReconnectTimes({ maxReconnectTimes: value })
  }

  private handleJsonHighlightSwitchChange(value: boolean) {
    this.actionToggleJsonHighlight({ jsonHighlight: value })
  }

  private handleImportData() {
    this.showImportData = true
  }

  private handleExportData() {
    this.showExportData = true
  }

  private handleCleanupHistoryData() {
    this.showHistoryData = true
  }

  private handleEnableAgentSwitchChange(value: boolean) {
    this.actionToggleEnableAgent({ enableAgent: value })
  }

  private async handlePermissionModeChange(value: PermissionMode) {
    // Choosing Auto is a risk the user must accept once per session, the same as in the Agent panel
    if (value === 'auto' && !isAutoConfirmedInSession()) {
      try {
        await this.$confirm(this.$t('agent.autoConfirm') as string, this.$t('common.warning') as string, {
          type: 'warning',
        })
      } catch {
        // Cancelling keeps the stored mode
        return
      }
      rememberAutoConfirmed()
    }
    this.actionSetAgentPermissionMode({ agentPermissionMode: value })
  }

  private handleMaxStepsChange(value: number) {
    this.actionSetAgentMaxSteps({ agentMaxSteps: value })
  }

  private handleBatchPublishEnabledChange(value: boolean) {
    this.actionBatchPublishEnabled({ batchPublishEnabled: value })
  }

  private async handleBatchStorageModeChange(value: App['batchStorageMode']) {
    if (value === 'summary' && this.batchStorageMode !== 'summary') {
      try {
        await this.$confirm(
          this.$t('settings.batchSummaryConfirm', { items: BATCH_SUMMARY_ITEMS, bytes: BATCH_SUMMARY_BYTES }) as string,
          this.$tc('common.warning'),
          { type: 'warning' },
        )
      } catch {
        return
      }
    }
    this.actionBatchStorageMode({ batchStorageMode: value })
  }

  private handleBatchLimitInput(event: Event, kind: 'items' | 'bytes') {
    const input = event.target as HTMLInputElement
    if (!input.value.trim()) return
    const value = Number(input.value)
    const min = kind === 'items' ? MIN_BATCH_MAX_ITEMS : MIN_BATCH_MAX_BYTES
    const max = kind === 'items' ? MAX_BATCH_MAX_ITEMS : MAX_BATCH_MAX_BYTES
    if (Number.isNaN(value)) {
      this.$message.warning(this.$t('settings.batchSettingInvalid') as string)
    } else if (value < min || value > max) {
      this.$message.warning(
        this.$t('settings.batchLimitAdjusted', { value: Math.min(max, Math.max(min, value)) }) as string,
      )
    }
  }

  private handleBatchLimitChange(value: number, kind: 'items' | 'bytes') {
    const normalize = kind === 'items' ? normalizeBatchMaxItems : normalizeBatchMaxBytes
    if (normalize(value) !== value) {
      this.$message.warning(this.$t('settings.batchSettingInvalid') as string)
      return
    }
    if (kind === 'items') {
      this.actionBatchMaxItems({ batchMaxItems: value })
    } else {
      this.actionBatchMaxBytes({ batchMaxBytes: value })
    }
  }

  private async handleAIConfigChanged(action: 'apiKey' | 'model' | 'host') {
    const hasKey = !!(this.openAIAPIKey || this.aiConfig.openAIAPIKey)
    switch (action) {
      case 'apiKey': {
        const plainKey = this.aiConfig.openAIAPIKey.trim()
        if (plainKey !== this.decryptedAPIKey) {
          this.actionSetOpenAIAPIKey({ openAIAPIKey: await ipcRenderer.invoke('apiKey:encrypt', plainKey) })
          this.decryptedAPIKey = plainKey
        }
        break
      }
      case 'model':
        if (!this.aiConfig.model && hasKey) {
          this.aiConfig.model = this.model
          break
        }
        this.actionSetModel({ model: this.aiConfig.model || DEFAULT_AI_MODEL })
        break
      case 'host':
        // Clearing the field must not send an existing key to a different provider.
        if (!this.aiConfig.openAIAPIHost && hasKey) {
          this.aiConfig.openAIAPIHost = this.openAIAPIHost
          break
        }
        this.actionSetOpenAIAPIHost({ openAIAPIHost: this.aiConfig.openAIAPIHost || DEFAULT_AI_API_HOST })
        break
    }
  }

  private handleAIConfigModelSelected(value: App['model']) {
    this.aiConfig.model = value
    this.actionSetModel({ model: value })
    this.showAIModelsSelect = false
  }

  private handleModelFocus() {
    this.modelInputFocused = true
    this.showAIModelsSelect = true
  }

  private handleModelBlur() {
    this.modelInputFocused = false
    this.handleAIConfigChanged('model')
  }

  private handleModelInput(value: string) {
    this.aiConfig.model = value.trim()
    this.showAIModelsSelect = false
  }

  private handleAIConfigHostSelected({ value }: { value: string }) {
    this.aiConfig.openAIAPIHost = value
    this.actionSetOpenAIAPIHost({ openAIAPIHost: value })
  }

  private async getAIConfigs() {
    this.aiConfig.model = this.model
    this.aiConfig.openAIAPIHost = this.openAIAPIHost
    this.decryptedAPIKey = await ipcRenderer.invoke('apiKey:decrypt', this.openAIAPIKey)
    this.aiConfig.openAIAPIKey = this.decryptedAPIKey
  }

  private handleLevelChange(val: LogLevel) {
    this.actionSetLogLevel({
      logLevel: val,
    })
  }

  private handleClickPresetOutside() {
    this.showAIModelsSelect = false
  }

  private queryAIAPIHost(queryString: string, cb: (r: any[]) => void) {
    cb(queryString ? AIAPIHostOptions.filter((item) => item.value.includes(queryString)) : AIAPIHostOptions)
  }

  private handleIgnoreQoS0MessageSwitchChange(value: boolean) {
    this.actionToggleIgnoreQoS0Message({ ignoreQoS0Message: value })
  }

  private promptAppRestart() {
    this.$confirm(this.$t('settings.restartRequiredDesc') as string, {
      title: this.$t('settings.restartRequired') as string,
      showClose: false,
      closeOnClickModal: false,
      confirmButtonText: this.$t('settings.restartNow') as string,
      cancelButtonText: this.$t('settings.restartLater') as string,
      type: 'warning',
    })
      .then(() => {
        remoteApp.relaunch()
        remoteApp.exit()
      })
      .catch(() => undefined)
  }

  private created() {
    this.getAIConfigs()
    this.payloadDisplaySizeValue = this.maxPayloadDisplaySize
  }

  private progressVisible = false
  private installing = false
  private progressValue = 0

  private handleInstallCLI() {
    const throttledUpdate = _.throttle((progress, showProgress) => {
      this.progressValue = parseFloat((progress * 100).toFixed(2))
      this.progressVisible = showProgress
    }, 200)
    this.installing = true
    ipcRenderer.send('installCLI')
    ipcRenderer.on('downloadCLI', (event, ...args) => {
      const progress = args[0]
      const showProgress = args[1]
      throttledUpdate(progress, showProgress)
    })
    ipcRenderer.on('installedCLI', () => {
      this.installing = false
    })
  }

  private unbindIpcEvents(): void {
    ipcRenderer.removeAllListeners('downloadCLI')
    ipcRenderer.removeAllListeners('installedCLI')
  }

  private destroyed(): void {
    this.unbindIpcEvents()
  }
}
</script>

<style lang="scss" scoped>
@import '@/assets/scss/variable.scss';

.settings-view {
  position: relative;
  padding: 0 16px;
  -moz-user-select: none;
  -khtml-user-select: none;
  user-select: none;

  .settings-general {
    margin-top: 30px;
  }

  [class$='general'],
  [class$='appearance'],
  [class$='advanced'],
  [class$='agent'] {
    margin-bottom: 56px;
  }

  // The MCP section renders its own rows inside this view, so they need ::v-deep.
  ::v-deep .el-divider--horizontal {
    margin: 15px 0;
  }

  .settings-title {
    color: var(--color-text-light);
    margin-bottom: -5px;
  }

  .settings-item {
    label {
      color: var(--color-text-title);
    }
  }

  ::v-deep .el-col-4,
  ::v-deep .el-col-6 {
    text-align: right;
  }

  .settings-slider-col {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 8px;
  }

  .settings-options {
    ::v-deep .el-input__inner {
      border: none;
      background: transparent;
      font-size: $font-size--body;
      color: var(--color-text-default);
    }

    &.el-select {
      width: 108px;
    }

    &.el-select ::v-deep .el-input .el-select__caret {
      color: var(--color-text-default);
    }
  }

  ::v-deep .el-input-number__increase,
  ::v-deep .el-input-number__decrease {
    background: transparent;
  }
  ::v-deep .el-input-number__decrease {
    border-right: 1px solid var(--color-border-default);
  }
  ::v-deep .el-input-number__increase {
    border-left: 1px solid var(--color-border-default);
  }
  .el-input-number--mini ::v-deep .el-input__inner {
    text-align: center;
  }

  // Element's control icons are <i> too.
  ::v-deep i {
    font-size: 16px;
  }
  .settings-btn {
    width: 90px;
  }
  // Opens a dialog, and looks like the fields of the rows around it
  .instructions-btn {
    height: 28px;
    padding: 0 10px 0 15px;
    font-weight: normal;
    color: var(--color-text-default);
    background: var(--color-bg-normal);
    border-color: var(--color-border-default);
    border-radius: 4px;
    ::v-deep > span {
      display: flex;
      align-items: center;
    }
    i {
      margin-left: 8px;
      color: var(--color-text-light);
    }
    &.is-disabled {
      opacity: 0.5;
    }
    &:not(.is-disabled):hover,
    &:focus-visible {
      border-color: var(--color-main-green);
    }
  }
  ::v-deep .icon-oper {
    position: relative;
    top: 1px;
    left: 5px;
    color: var(--color-text-default);
    cursor: help;
  }
  .ai-models-select {
    position: absolute;
    bottom: 36px;
    right: 0px;
    box-shadow: #00000014 0px 4px 12px;
    background: var(--color-bg-normal);
    border: 1px solid var(--color-border-default);
    // The settings column is right aligned; the icon rows read better from the left
    text-align: left;
    .ai-provider-icon {
      margin-right: 6px;
    }
    // Providers never show the check mark, so their rows skip the space reserved for it
    ::v-deep .el-cascader-menu:first-child .el-cascader-node {
      padding-left: 6px;
    }
    ::v-deep .el-cascader-menu:last-child {
      width: 100%;
    }
    ::v-deep .el-cascader-menu,
    ::v-deep i {
      color: var(--color-text-default);
    }
    ::v-deep .el-cascader-menu {
      border-right: 1px solid var(--color-border-default);
      &:last-child {
        border-right: none;
      }
    }
    ::v-deep .el-cascader-node.is-active {
      .el-icon-check.el-cascader-node__prefix {
        color: var(--color-main-green);
      }
    }
    ::v-deep .el-cascader-node:not(.is-disabled):hover,
    ::v-deep .el-cascader-node:not(.is-disabled):focus {
      background-color: transparent;
      color: var(--color-main-green);
    }
  }
}
</style>
