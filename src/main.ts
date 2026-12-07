import 'reflect-metadata' // Required by TypoORM.
import Vue from 'vue'
import VueI18n from 'vue-i18n'
import VueClipboard from 'vue-clipboard2'
import path from 'path'
import log4js from 'log4js'
import VueRx from 'vue-rx'

import 'element-ui/lib/theme-chalk/index.css'
import ElementLocale from 'element-ui/lib/locale'

import { ipcRenderer } from 'electron'
import Lang from './lang'
import element from './utils/element'
import { getOrCreateLogDir } from './utils/logger'
import logConfig from './plugins/logPlugin/logConfig.json'
import useConnection, { initOptionModel } from './database/useConnection'
import VueMarkdown from 'vue-markdown'

const { ConnectionInit } = useConnection()
// Init typeORM connection before Vue APP start, after this DI services are available.
ipcRenderer.invoke('db-ready').then(async () => {
  await ConnectionInit({ doMigrations: false, undoMigrations: false } as initOptionModel)
  // Store and route imports read settings, so load them only after main is ready.
  const store = require('./store').default
  const router = require('./router').default
  const App = require('./App.vue').default
  const VueLog4js = require('./plugins/logPlugin').default
  // One-off: model ids that used the retired `-thinking` suffix become a reasoning level, and both
  // values are written back before the UI reads them (see src/utils/ai/reasoning.ts)
  try {
    await store.dispatch('MIGRATE_LEGACY_AGENT_REASONING')
  } catch (error) {
    console.warn('[Agent] Legacy reasoning migration failed:', error)
  }

  const LOG_DIR = getOrCreateLogDir()
  const LOG_PATH = path.join(LOG_DIR, 'log')
  logConfig.appenders.fileOutput.filename = LOG_PATH
  const config: log4js.Configuration = logConfig

  // Clipboard
  VueClipboard.config.appendToBody = false
  VueClipboard.config.autoSetContainer = true

  Vue.use(element)
  Vue.use(VueI18n)
  Vue.use(VueClipboard)
  Vue.use(VueLog4js, config)
  Vue.use(VueRx)
  Vue.use(VueMarkdown, { prism: require('prismjs/components/prism-core') })

  const locale: Language = store.state.app.currentLang
  const vueI18n: VueI18n = new VueI18n({
    locale,
    messages: Lang,
  })
  const { i18n }: any = ElementLocale
  i18n((key: any, value: any) => vueI18n.t(key, value))

  Vue.config.productionTip = false

  new Vue({
    router,
    store,
    i18n: vueI18n,
    render: (h) => h(App),
  }).$mount('#app')
})
