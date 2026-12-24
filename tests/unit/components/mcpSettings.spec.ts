import '../mocks/browserStorage'
import { expect } from 'chai'
import { shallowMount } from '@vue/test-utils'
import { ipcRenderer } from 'electron'
import MCPSettings from '@/components/agent/MCPSettings.vue'
import commonTexts from '@/lang/common'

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
    const actions = wrapper
      .findAll('.server-item')
      .wrappers.map((item: any) =>
        item.findAll('el-dropdown-item').wrappers.map((entry: any) => entry.attributes('command')),
      )
    // Connect in the row does the same as Refresh, so the menu leaves it out
    expect(actions).to.deep.equal([
      ['copy', 'refresh', 'delete'],
      ['copy', 'refresh', 'delete'],
      ['copy', 'delete'],
      ['copy', 'delete'],
    ])
    const calls: unknown[] = []
    wrapper.vm.copyText = (text: string) => calls.push(['copy', text])
    wrapper.vm.testServerConnection = (name: string) => calls.push(['refresh', name])
    wrapper.vm.removeMCPServer = (name: string) => calls.push(['delete', name])
    for (const action of ['copy', 'refresh', 'delete']) wrapper.vm.runServerAction(action, 'ready', servers.ready)
    expect(calls).to.deep.equal([
      ['copy', 'uvx mcp-server-fetch'],
      ['refresh', 'ready'],
      ['delete', 'ready'],
    ])
    wrapper.destroy()
  })

  it('enables a server on Connect but keeps the switch as it was on Refresh', async () => {
    const wrapper: any = await mountList()
    const invoke = ipcRenderer.invoke
    const enabled: Record<string, boolean> = {}
    ipcRenderer.invoke = async (channel: string, ...args: any[]) => {
      if (channel === 'mcp:set-server-enabled') enabled[args[0]] = args[1]
      return channel === 'mcp:test-connection' ? { success: true, message: 'ok', tools: [] } : invoke(channel, ...args)
    }
    for (const name of ['ready', 'paused'] as const) wrapper.vm.runServerAction('refresh', name, servers[name])
    wrapper.findAll('.server-item').at(3).find('el-button').trigger('click')
    await new Promise((resolve) => setTimeout(resolve, 0))
    const expected = { ready: true, paused: false, untested: true }
    expect(wrapper.vm.serverEnabledStatus).to.include(expected)
    expect(enabled).to.deep.equal(expected)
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

  it('has a text in every language for a change that fails', async () => {
    const wrapper: any = await mountList()
    const shown: string[] = []
    wrapper.vm.$message = ({ message }: { message: string }) => shown.push(message)
    wrapper.vm.$confirm = async () => undefined
    ipcRenderer.invoke = async () => {
      throw new Error('disk full')
    }
    await wrapper.vm.handleMCPEnabledChange(false)
    await wrapper.vm.handleServerEnabledChange('ready', false)
    await wrapper.vm.removeMCPServer('ready')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(shown).to.deep.equal(['common.failed', 'common.failed', 'common.deletefailed'])
    for (const key of ['failed', 'deletefailed'] as const) {
      expect(commonTexts[key]).to.have.all.keys('zh', 'en', 'tr', 'ja', 'hu', 'ko')
    }
    wrapper.destroy()
  })
})
