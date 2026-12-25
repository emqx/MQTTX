import { expect } from 'chai'
import { mount } from '@vue/test-utils'
import MiddleEllipsis from '@/components/MiddleEllipsis.vue'

const originalResizeObserver = window.ResizeObserver
const originalGetContext = HTMLCanvasElement.prototype.getContext

// Every character is 1px wide, so the width is the number of characters that fit.
function render(text: string, width: number) {
  window.ResizeObserver = class implements ResizeObserver {
    constructor(private callback: ResizeObserverCallback) {}

    observe(target: Element): void {
      Object.defineProperties(target, {
        clientWidth: { value: width },
        scrollWidth: { get: () => Array.from(target.textContent!).length },
      })
      this.callback([], this)
    }

    unobserve(): void {}

    disconnect(): void {}
  }
  return mount(MiddleEllipsis, { sync: false, propsData: { text } })
}

describe('Middle ellipsis', () => {
  before(() => {
    HTMLCanvasElement.prototype.getContext = (() => ({
      measureText: (text: string) => ({ width: Array.from(text).length }),
    })) as any
  })

  after(() => {
    HTMLCanvasElement.prototype.getContext = originalGetContext
    window.ResizeObserver = originalResizeObserver
  })

  const cases: [string, number, string | undefined][] = [
    ['testtopic/#', 11, undefined],
    ['$sys/test/a/device-01/status', 17, '$sys/…e-01/status'],
    ['🏠🏠🏠🏠🏠🏠🏠🏠', 7, '🏠🏠…🏠🏠🏠🏠'],
    ['a//b/', 1, '…'],
  ]

  cases.forEach(([text, width, shortened]) => {
    it(`shows ${text} in ${width}px as ${shortened || 'the full text'}`, async () => {
      const wrapper = render(text, width)
      await wrapper.vm.$nextTick()
      expect(wrapper.text()).to.equal(text)
      expect(wrapper.attributes('data-shortened')).to.equal(shortened)
      wrapper.destroy()
    })
  })

  it('follows a changed text', async () => {
    const wrapper = render('a/very/long/topic', 9)
    wrapper.setProps({ text: 'short' })
    await wrapper.vm.$nextTick()
    await wrapper.vm.$nextTick()
    expect(wrapper.attributes('data-shortened')).to.be.undefined
    wrapper.destroy()
  })
})
