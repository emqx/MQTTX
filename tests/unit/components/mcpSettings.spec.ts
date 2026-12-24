import '../mocks/browserStorage'
import { expect } from 'chai'
import { shallowMount } from '@vue/test-utils'
import { ipcRenderer } from 'electron'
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
    const wrapper = shallowMount(MCPSettings, {
      sync: false,
      mocks: {
        $t: (key: string) => key,
        $tc: (key: string, count: number) => `${count} ${key}`,
        $log: { error: () => undefined },
        $store: { getters: { currentTheme: 'light' } },
      },
    })
    await new Promise((resolve) => setTimeout(resolve, 0))

    const items = wrapper.findAll('.server-item').wrappers.map((item) => ({
      name: item.find('.server-name').text(),
      state: item.find('.server-dot').attributes('aria-label'),
      address: item.find('.server-address').text(),
      error: item.find('.server-error').exists() ? item.find('.server-error').text() : '',
      tools: item.find('.server-tools-toggle').exists() ? item.find('.server-tools-toggle').text() : '',
      hasSwitch: item.find('el-switch').exists(),
    }))
    expect(items).to.deep.equal([
      {
        name: 'ready',
        state: 'connections.connected',
        address: 'uvx mcp-server-fetch',
        error: '',
        tools: '1 agent.mcpToolCount',
        hasSwitch: true,
      },
      {
        name: 'paused',
        state: 'connections.noConnection',
        address: 'https://example.com/mcp',
        error: '',
        tools: '',
        hasSwitch: true,
      },
      {
        name: 'broken',
        state: 'connections.connectFailed',
        address: 'npx missing',
        error: 'spawn npx ENOENT',
        tools: '',
        hasSwitch: false,
      },
      {
        name: 'untested',
        state: 'connections.noConnection',
        address: 'npx',
        error: '',
        tools: '',
        hasSwitch: false,
      },
    ])

    const toolNames = () => wrapper.findAll('.tool-tag').wrappers.map((tag) => tag.text())
    expect(toolNames()).to.deep.equal([])
    wrapper.find('.server-tools-toggle').trigger('click')
    await wrapper.vm.$nextTick()
    expect(toolNames()).to.deep.equal(['fetch'])
    wrapper.find('.server-tools-toggle').trigger('click')
    await wrapper.vm.$nextTick()
    expect(toolNames()).to.deep.equal([])
    wrapper.destroy()
  })
})
