import { expect } from 'chai'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import { runInNewContext } from 'vm'

const ts = __non_webpack_require__(resolve('node_modules/typescript'))
const source = ts.transpileModule(readFileSync(resolve('src/main.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019, esModuleInterop: true },
}).outputText

describe('renderer database readiness', () => {
  it('waits for main before opening SQLite or importing settings consumers', async () => {
    let releaseMain!: () => void
    let releaseRenderer!: () => void
    const mainReady = new Promise<void>((resolve) => (releaseMain = resolve))
    const rendererReady = new Promise<void>((resolve) => (releaseRenderer = resolve))
    const events: string[] = []
    let mounted!: () => void
    const mounting = new Promise<void>((resolve) => (mounted = resolve))
    class Vue {
      static config = {}
      static use() {}
      $mount() {
        events.push('mount')
        mounted()
      }
    }
    const modules: Record<string, unknown> = {
      vue: Vue,
      path: __non_webpack_require__('path'),
      electron: {
        ipcRenderer: {
          invoke(channel: string) {
            expect(channel).to.equal('db-ready')
            return mainReady
          },
        },
      },
      './database/useConnection': () => ({
        ConnectionInit() {
          events.push('renderer-db')
          return rendererReady
        },
      }),
      './store': { default: { state: { app: { currentLang: 'en' } }, dispatch: async () => {} } },
      './utils/logger': { getOrCreateLogDir: () => '/logs' },
      './plugins/logPlugin/logConfig.json': { appenders: { fileOutput: {} } },
      'vue-clipboard2': { config: {} },
      'vue-i18n': class {},
      'element-ui/lib/locale': { i18n() {} },
    }
    runInNewContext(source, {
      exports: {},
      console,
      require(id: string) {
        if (['./store', './router', './App.vue', './plugins/logPlugin'].includes(id)) events.push(id)
        return modules[id] || {}
      },
    })
    expect(events).to.deep.equal([])
    releaseMain()
    await Promise.resolve()
    expect(events).to.deep.equal(['renderer-db'])
    releaseRenderer()
    await mounting
    expect(events).to.include.members(['./store', './router', './App.vue', './plugins/logPlugin', 'mount'])
  })
})
