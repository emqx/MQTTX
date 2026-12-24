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
  const results: Record<string, unknown> = {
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

  const mountList = async () => {
    const wrapper = shallowMount(MCPSettings, {
      sync: false,
      mocks: {
        $t: (key: string) => key,
        $tc: (key: string, count: number) => `${count} ${key}`,
        $log: { error: () => undefined, info: () => undefined },
        $message: () => undefined,
        $store: { getters: { currentTheme: 'light' } },
      },
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    return wrapper
  }

  it('shows one row per server with its state and either the switch or Connect', async () => {
    const wrapper = await mountList()
    const rows = wrapper.findAll('.server-item').wrappers.map((item) => ({
      name: item.find('.server-name').text(),
      state: item.find('.server-state').text(),
      hasSwitch: item.find('el-switch').exists(),
      hasConnect: item.find('el-button').exists(),
    }))
    expect(rows).to.deep.equal([
      { name: 'ready', state: '1 agent.mcpToolCount', hasSwitch: true, hasConnect: false },
      { name: 'paused', state: 'connections.connected', hasSwitch: true, hasConnect: false },
      { name: 'broken', state: 'connections.connectFailed', hasSwitch: false, hasConnect: true },
      { name: 'untested', state: '', hasSwitch: false, hasConnect: true },
    ])
    expect(wrapper.find('.server-detail').exists()).to.equal(false)
    wrapper.destroy()
  })

  it('opens the details of one server at a time', async () => {
    const wrapper = await mountList()
    const toggle = async (index: number) => {
      wrapper.findAll('.server-toggle').at(index).trigger('click')
      await wrapper.vm.$nextTick()
      return wrapper.findAll('.server-detail').wrappers.map((detail) => ({
        address: detail.find('code').text(),
        tools: detail.findAll('.tool-tag').wrappers.map((tag) => tag.text()),
        error: detail.find('.server-error').exists() ? detail.find('.server-error').text() : '',
      }))
    }
    expect(await toggle(0)).to.deep.equal([
      {
        address: 'uvx mcp-server-fetch',
        tools: ['fetch'],
        error: '',
      },
    ])
    expect(await toggle(2)).to.deep.equal([
      {
        address: 'npx missing',
        tools: [],
        error: 'spawn npx ENOENT',
      },
    ])
    expect(await toggle(2)).to.deep.equal([])
    wrapper.destroy()
  })

  it('runs the action picked from the menu of a server', async () => {
    const wrapper: any = await mountList()
    const calls: unknown[] = []
    wrapper.vm.copyText = (text: string) => calls.push(['copy', text])
    wrapper.vm.testServerConnection = (name: string) => calls.push(['refresh', name])
    wrapper.vm.removeMCPServer = (name: string) => calls.push(['delete', name])
    const pick = async (server: number, item: number) => {
      wrapper.findAll('.row-action-trigger').at(server).trigger('click')
      await wrapper.vm.$nextTick()
      const items = wrapper.findAll('.context-menu__item')
      const labels = items.wrappers.map((entry: any) => entry.text())
      items.at(item).trigger('click')
      await wrapper.vm.$nextTick()
      expect(wrapper.vm.menuVisible).to.equal(false)
      return labels
    }
    expect(await pick(0, 0)).to.deep.equal(['common.copy', 'common.refresh', 'common.delete'])
    await pick(1, 1)
    // Connect in the row does the same as Refresh, so the menu leaves it out
    expect(await pick(2, 1)).to.deep.equal(['common.copy', 'common.delete'])
    expect(calls).to.deep.equal([
      ['copy', 'uvx mcp-server-fetch'],
      ['refresh', 'paused'],
      ['delete', 'broken'],
    ])
    expect(wrapper.find('.server-detail').exists()).to.equal(false)
    wrapper.destroy()
  })

  it('opens the details when a connection fails, so the reason is visible', async () => {
    const wrapper: any = await mountList()
    const invoke = ipcRenderer.invoke
    ipcRenderer.invoke = async (channel: string, ...args: any[]) =>
      channel === 'mcp:test-connection' ? { success: false, message: 'timeout' } : invoke(channel, ...args)
    await wrapper.vm.testServerConnection('untested', servers.untested)
    await wrapper.vm.$nextTick()
    expect(wrapper.findAll('.server-error').wrappers.map((error: any) => error.text())).to.deep.equal(['timeout'])
    wrapper.destroy()
  })
})
