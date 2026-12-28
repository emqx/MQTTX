import '../mocks/browserStorage'
import { expect } from 'chai'
import Vue from 'vue'
import VueRouter from 'vue-router'
import Vuex from 'vuex'
import ElementUI from 'element-ui'
import { createLocalVue, mount } from '@vue/test-utils'
import { Container } from 'typedi'
import ConnectionForm from '@/views/connections/ConnectionForm.vue'
import { getDefaultRecord } from '@/utils/mqttUtils'

const localVue = createLocalVue()
localVue.use(VueRouter)
localVue.use(Vuex)
localVue.use(ElementUI)

describe('Optional MQTT 5.0 switches in the Desktop connection form', () => {
  const originalGet = Container.get

  afterEach(() => {
    Container.get = originalGet
  })

  it('stores a value only after a click when a saved MQTT 3.1.1 connection changes to 5.0', async () => {
    const defaults = getDefaultRecord()
    // The database returns null for every option that was never set.
    const saved = {
      ...defaults,
      id: 'saved',
      mqttVersion: '3.1.1',
      properties: { ...defaults.properties, requestResponseInformation: null, requestProblemInformation: null },
      will: { ...defaults.will, properties: { ...defaults.will!.properties, payloadFormatIndicator: null } },
    }
    ;(Container as any).get = () => ({ get: async () => saved, getAll: async () => [], getLeatests: async () => [] })
    const router = new VueRouter({ routes: [{ path: '/recent_connections/:id' }] })
    await router.push('/recent_connections/saved')
    const wrapper = mount<Vue>(ConnectionForm, {
      localVue,
      router,
      sync: false,
      propsData: { oper: 'edit' },
      store: new Vuex.Store({
        getters: {
          currentTheme: () => 'light',
          showConnectionList: () => true,
          advancedVisible: () => true,
          willMessageVisible: () => true,
        },
      }),
      mocks: {
        $t: (key: string) => key,
        $tc: (key: string) => key,
        $log: { info: () => {} },
      },
      // Legacy test-utils supports false stubs, but its typings omit that value.
      stubs: { transition: false, 'transition-group': false, Editor: true, KeyValueEditor: true } as any,
    })
    try {
      const form = wrapper.vm as any
      await new Promise((resolve) => setTimeout(resolve))
      expect(form.record.mqttVersion).to.equal('3.1.1')
      form.record.mqttVersion = '5.0'
      await localVue.nextTick()

      const toggle = (prop: string) =>
        wrapper
          .findAll({ name: 'ElFormItem' })
          .wrappers.find((item) => item.props('prop') === prop)!
          .find({ name: 'ElSwitch' })
      const { properties, will } = form.record
      expect(properties.requestResponseInformation).to.equal(null)
      expect(properties.requestProblemInformation).to.equal(null)
      expect(will.properties.payloadFormatIndicator).to.equal(null)
      // The broker sends problem information unless the client turns it off.
      expect(toggle('requestResponseInformation').props('value')).to.equal(false)
      expect(toggle('requestProblemInformation').props('value')).to.equal(true)
      expect(toggle('payloadFormatIndicator').props('value')).to.equal(false)

      for (const prop of ['requestResponseInformation', 'requestProblemInformation', 'payloadFormatIndicator']) {
        toggle(prop).trigger('click')
      }
      await localVue.nextTick()
      expect(properties.requestResponseInformation).to.equal(true)
      expect(properties.requestProblemInformation).to.equal(false)
      expect(will.properties.payloadFormatIndicator).to.equal(true)
    } finally {
      wrapper.destroy()
    }
  })
})
