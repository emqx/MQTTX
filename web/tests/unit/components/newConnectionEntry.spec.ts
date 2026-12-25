import '../mocks/browserStorage'
import { expect } from 'chai'
import { shallowMount, createLocalVue } from '@vue/test-utils'
import Vuex from 'vuex'
import Leftbar from '@/components/Leftbar.vue'
import Connections from '@/views/connections/index.vue'

const localVue = createLocalVue()
localVue.use(Vuex)

const mount = (component: any, $route: object) => {
  const pushed: string[] = []
  const toggled: boolean[] = []
  const wrapper = shallowMount(component, {
    localVue,
    store: new Vuex.Store({
      getters: { currentLang: () => 'en', currentTheme: () => 'light', showConnectionList: () => true },
      actions: {
        CHANGE_ALL_CONNECTIONS: () => {},
        TOGGLE_SHOW_CONNECTION_LIST: (_, payload) => toggled.push(payload.showConnectionList),
      },
    }),
    mocks: {
      $t: (key: string) => key,
      $route,
      $router: { push: async ({ path }: { path: string }) => pushed.push(path) },
    },
    stubs: { 'el-tooltip': { template: '<div><slot/></div>' } },
  })
  return { wrapper, pushed, toggled }
}

describe('Web new connection entry', () => {
  it('opens the form from the top of the connection list', () => {
    const { wrapper, pushed } = mount(Connections, { name: 'Connections', params: {}, query: {} })
    wrapper.find('.left-list-topbar .new-connection-button').trigger('click')
    expect(pushed).to.deep.equal(['/recent_connections/0?oper=create'])
    wrapper.destroy()
  })

  it('keeps Connections active while creating, and a click on it leaves the form', () => {
    const { wrapper, pushed, toggled } = mount(Leftbar, {
      name: 'ConnectionDetails',
      path: '/recent_connections/0',
      query: { oper: 'create' },
    })
    const active = wrapper.findAll('.leftbar-item.active')
    expect(active.length).to.equal(1)
    expect(active.at(0).find('.icon-connections').exists()).to.be.true
    active.at(0).find('a').trigger('click')
    expect(pushed).to.deep.equal(['/recent_connections'])
    expect(toggled).to.deep.equal([])
    wrapper.destroy()
  })

  it('toggles the connection list when a connection is open', () => {
    const { wrapper, pushed, toggled } = mount(Leftbar, {
      name: 'ConnectionDetails',
      path: '/recent_connections/a',
      query: {},
    })
    wrapper.find('.leftbar-item.active a').trigger('click')
    expect(toggled).to.deep.equal([false])
    expect(pushed).to.deep.equal([])
    wrapper.destroy()
  })
})
