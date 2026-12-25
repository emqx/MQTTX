import '../mocks/browserStorage'
import { expect } from 'chai'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import { runInNewContext } from 'vm'
import Vue from 'vue'
import * as data from '@/utils/data'
import * as reasoning from '@/utils/ai/reasoning'
import * as instructions from '@/utils/ai/agent/instructions'
import * as settings from '@/utils/settings'

const ts = __non_webpack_require__(resolve('node_modules/typescript'))
const compile = (text: string) =>
  ts.transpileModule(text, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019, esModuleInterop: true },
  }).outputText
const storeSource = compile(readFileSync(resolve('src/store/modules/app.ts'), 'utf8'))
const mainSource = ts.createSourceFile(
  'background.ts',
  readFileSync(resolve('src/background.ts'), 'utf8'),
  ts.ScriptTarget.Latest,
  true,
)

function mainStatement(predicate: (node: any) => boolean): string {
  let found: any
  const visit = (node: any) => {
    if (ts.isExpressionStatement(node) && predicate(node.expression)) found = node
    ts.forEachChild(node, visit)
  }
  visit(mainSource)
  expect(found, 'main IPC registration').not.to.equal(undefined)
  return compile(found.getText(mainSource))
}

describe('shared settings across renderer lifetimes', () => {
  it('reads one value snapshot, writes to main, and initializes later readers with current settings', async () => {
    const sharedData = { currentTheme: 'light', currentLang: 'en', syncOsTheme: false, autoResub: false }
    const handlers = new Map<string, (event: any) => void>()
    runInNewContext(
      mainStatement(
        (node) =>
          ts.isCallExpression(node) &&
          node.expression.getText(mainSource) === 'ipcMain.on' &&
          node.arguments[0]?.text === 'get-shared-data',
      ),
      {
        ipcMain: { on: (channel: string, handler: (event: any) => void) => handlers.set(channel, handler) },
        global: { sharedData },
      },
    )
    let reads = 0
    let remoteReads = 0
    let writes = 0
    const remote = new Proxy(sharedData, {
      get(target, key) {
        remoteReads++
        return Reflect.get(target, key)
      },
      set(target, key, value) {
        writes++
        return Reflect.set(target, key, value)
      },
    })
    const persisted: unknown[] = []
    const modules: Record<string, unknown> = {
      vue: Vue,
      log4js: { getLogger: () => ({ level: 'info' }) },
      '@/utils/data': data,
      '@/utils/ai/reasoning': reasoning,
      '@/utils/ai/agent/instructions': instructions,
      '@/utils/settings': settings,
      '@/database/useServices': () => ({
        settingService: { update: async (payload: unknown) => persisted.push(payload) },
      }),
      '@electron/remote': { getGlobal: () => remote },
      electron: {
        ipcRenderer: {
          sendSync(channel: string) {
            expect(channel).to.equal('get-shared-data')
            reads++
            const event = { returnValue: undefined as unknown }
            handlers.get(channel)!(event)
            return event.returnValue
          },
        },
      },
      'electron-store': class {
        get(_key: string, fallback: unknown) {
          return fallback
        }
      },
    }
    const loadStore = () => {
      const exports: any = {}
      runInNewContext(storeSource, {
        exports,
        localStorage,
        require: (id: string) => {
          if (!(id in modules)) throw new Error(`Unexpected import ${id}`)
          return modules[id]
        },
      })
      return exports.default
    }
    const first = loadStore()
    expect(reads).to.equal(1)
    expect(remoteReads).to.equal(0)
    expect(first.state.currentTheme).to.equal('light')
    const commit = (name: string, value: unknown) => first.mutations[name](first.state, value)
    await first.actions.TOGGLE_THEME({ commit }, { currentTheme: 'dark' })
    await first.actions.TOGGLE_LANG({ commit }, { currentLang: 'zh' })
    await first.actions.TOGGLE_SYNC_OS_THEME({ commit }, { syncOsTheme: true })
    await first.actions.TOGGLE_AUTO_RESUB({ commit }, { autoResub: true })
    expect(sharedData).to.deep.equal({ currentTheme: 'dark', currentLang: 'zh', syncOsTheme: true, autoResub: true })
    expect(writes).to.equal(4)
    expect(persisted).to.have.length(4)
    const later = loadStore()
    expect(reads).to.equal(2)
    expect(remoteReads).to.equal(0)
    expect(later.state).to.include(sharedData)

    // A missing host used to mean OpenAI for an existing key.
    Object.assign(sharedData, { openAIAPIHost: '', openAIAPIKey: 'stored-key' })
    expect(loadStore().state.openAIAPIHost).to.equal('https://api.openai.com/v1')

    // A new key must stay on the same host in the next renderer and after restart.
    Object.assign(sharedData, { openAIAPIKey: '' })
    const fresh = loadStore()
    expect(fresh.state.openAIAPIHost).to.equal(data.DEFAULT_AI_API_HOST)
    await fresh.actions.SET_OPEN_AI_API_KEY(
      { state: fresh.state, commit: (name: string, value: unknown) => fresh.mutations[name](fresh.state, value) },
      { openAIAPIKey: 'new-key' },
    )
    expect(persisted[persisted.length - 1]).to.deep.equal({
      openAIAPIHost: data.DEFAULT_AI_API_HOST,
      openAIAPIKey: 'new-key',
    })
    expect(loadStore().state.openAIAPIHost).to.equal(data.DEFAULT_AI_API_HOST)
  })
})
