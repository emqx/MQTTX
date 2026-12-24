import '../mocks/browserStorage'
import { expect } from 'chai'
import { createLocalVue, shallowMount } from '@vue/test-utils'
import { ipcRenderer } from 'electron'
import Vuex from 'vuex'
import MCPSettings from '@/components/agent/MCPSettings.vue'

describe('MCP server list', () => {
  const servers = {
    ready: { command: 'uvx', args: ['mcp-server-fetch'] },
    paused: { url: 'https://example.com/mcp' },
    broken: { command: 'npx', args: ['missing'] },
    untested: { command: 'npx', args: [] },
  }
  const results: Record<string, object> = {
    ready: { success: true, message: 'ok', tools: [{ name: 'fetch' }] },
    paused: { success: true, message: 'ok', tools: [] },
    broken: { success: false, message: 'spawn npx ENOENT' },
  }
  const original = ipcRenderer.invoke

  beforeEach(() => {
    ipcRenderer.invoke = async (channel: string, name?: string) =>
      ({
        'mcp:get-enabled': true,
        'mcp:get-config': { mcpServers: servers },
        'mcp:get-server-results': results[name as string],
        'mcp:get-server-enabled': name === 'ready',
      }[channel])
  })

  afterEach(() => {
    ipcRenderer.invoke = original
  })

  it('shows the state of each server and only offers what applies to it', async () => {
    const localVue = createLocalVue()
    localVue.use(Vuex)
    const wrapper = shallowMount(MCPSettings, {
      localVue,
      sync: false,
      store: new Vuex.Store({ getters: { currentTheme: () => 'light' } }),
      mocks: { $t: (key: string) => key, $log: { error: () => undefined } },
    })
    await new Promise((resolve) => setTimeout(resolve, 20))

    const items = wrapper.findAll('.server-item').wrappers.map((item) => ({
      name: item.find('.server-name').text(),
      status: item.find('.server-status').exists() ? item.find('.server-status').text() : '',
      address: item.find('.server-address span').text(),
      error: item.find('.server-error').exists() ? item.find('.server-error').text() : '',
      tools: item.findAll('.tool-tag').length,
      hasSwitch: item.find('el-switch').exists(),
    }))
    expect(items).to.deep.equal([
      {
        name: 'ready',
        status: 'connections.connected',
        address: 'uvx mcp-server-fetch',
        error: '',
        tools: 1,
        hasSwitch: true,
      },
      { name: 'paused', status: '', address: 'https://example.com/mcp', error: '', tools: 0, hasSwitch: true },
      {
        name: 'broken',
        status: 'connections.connectFailed',
        address: 'npx missing',
        error: 'spawn npx ENOENT',
        tools: 0,
        hasSwitch: false,
      },
      { name: 'untested', status: '', address: 'npx', error: '', tools: 0, hasSwitch: false },
    ])
    wrapper.destroy()
  })
})
