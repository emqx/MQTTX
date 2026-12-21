import { expect } from 'chai'
import Vue from 'vue'
import VueI18n from 'vue-i18n'
import messages from '@/lang'
import { createLocalVue } from '@vue/test-utils'

const localVue = createLocalVue()
localVue.use(VueI18n)

describe('static locale messages', () => {
  it('keeps all dictionaries outside Vue observation and switches languages live', async () => {
    const i18n = new VueI18n({ locale: 'en', messages })
    const vm = new localVue({ i18n, render: (h) => h('span', String(i18n.t('common.cancel'))) }).$mount()
    try {
      expect(Object.isFrozen(messages)).to.equal(true)
      for (const locale of ['en', 'zh', 'ja', 'tr', 'hu', 'ko']) {
        expect(Object.isFrozen(messages[locale])).to.equal(true)
        expect(messages[locale]).not.to.have.property('__ob__')
        expect(messages[locale].common).not.to.have.property('__ob__')
        const dictionary = messages[locale] as { common: { cancel: string }; el: { messagebox: { cancel: string } } }
        i18n.locale = locale
        await Vue.nextTick()
        expect(vm.$el.textContent).to.equal(dictionary.common.cancel)
        expect(i18n.t('el.messagebox.cancel')).to.equal(dictionary.el.messagebox.cancel)
      }
    } finally {
      vm.$destroy()
    }
  })
})
