import { expect } from 'chai'
import StickToBottom from '@/utils/ai/agent/stickToBottom'

const globals = globalThis as unknown as Record<string, unknown>

describe('StickToBottom', () => {
  const original = {
    ResizeObserver: globals.ResizeObserver,
    requestAnimationFrame: globals.requestAnimationFrame,
    cancelAnimationFrame: globals.cancelAnimationFrame,
    performance: globals.performance,
    matchMedia: window.matchMedia,
  }
  /** A list of 1000 px in a view of 300 px, so its end is at 700 */
  const box = { top: 700, scrollHeight: 1000, clientHeight: 300 }
  let scroller: HTMLElement
  let resized: () => void
  let frame: ((now: number) => void) | null
  let clock: number
  let away: boolean
  let stick: StickToBottom

  const distance = () => box.scrollHeight - box.clientHeight - box.top
  /** Changes the size like a render does; the browser also moves a list that became too short */
  const resize = (size: Partial<typeof box>) => {
    Object.assign(box, size)
    box.top = Math.max(0, Math.min(box.top, box.scrollHeight - box.clientHeight))
    resized()
  }
  const run = (frames: number) => {
    for (let i = 0; i < frames && frame; i += 1) {
      const callback = frame
      frame = null
      callback((clock += 1000 / 60))
    }
  }
  const userScrollsTo = (top: number) => {
    box.top = top
    scroller.dispatchEvent(new Event('scroll'))
  }
  const wheel = (target: HTMLElement, deltaY: number) =>
    target.dispatchEvent(Object.assign(new Event('wheel', { bubbles: true }), { deltaY }))

  beforeEach(() => {
    Object.assign(box, { top: 700, scrollHeight: 1000, clientHeight: 300 })
    clock = 0
    frame = null
    away = false
    globals.ResizeObserver = class {
      constructor(callback: () => void) {
        resized = callback
      }
      observe() {}
      disconnect() {}
    }
    globals.requestAnimationFrame = (callback: (now: number) => void) => {
      frame = callback
      return 1
    }
    globals.cancelAnimationFrame = () => {
      frame = null
    }
    globals.performance = { now: () => clock }
    scroller = document.createElement('div')
    Object.defineProperties(scroller, {
      scrollHeight: { get: () => box.scrollHeight },
      clientHeight: { get: () => box.clientHeight },
      scrollTop: {
        get: () => box.top,
        set: (top: number) => {
          box.top = Math.max(0, Math.min(top, box.scrollHeight - box.clientHeight))
        },
      },
    })
    stick = new StickToBottom(scroller, document.createElement('div'), (value) => {
      away = value
    })
    resized()
  })

  afterEach(() => {
    stick.destroy()
    Object.assign(globals, original)
    window.matchMedia = original.matchMedia
  })

  it('moves to the end of a tall addition in one motion that never goes back', () => {
    resize({ scrollHeight: 1500 })
    const positions = [box.top]
    while (frame && positions.length < 100) {
      run(1)
      positions.push(box.top)
    }
    expect(distance()).to.equal(0)
    expect(positions.length).to.be.within(10, 40)
    positions.slice(1).forEach((top, i) => expect(top).to.be.at.least(positions[i]))
  })

  it('keeps following while the content grows faster than the list moves', () => {
    for (let i = 0; i < 60; i += 1) {
      resize({ scrollHeight: box.scrollHeight + 40 })
      scroller.dispatchEvent(new Event('scroll'))
      run(1)
    }
    run(60)
    expect(distance()).to.equal(0)
    expect(away).to.equal(false)
  })

  it('moves up at once by what a growing input would cover', () => {
    resize({ clientHeight: 200 })
    expect(distance()).to.equal(0)
  })

  it('is at the end at once when the closed panel opens again, also after scrolling up', () => {
    userScrollsTo(200)
    resize({ clientHeight: 0 })
    resize({ clientHeight: 300, scrollHeight: 4000 })
    expect(distance()).to.equal(0)
  })

  it('stays where the user scrolled up to, and says so', () => {
    userScrollsTo(500)
    expect(away).to.equal(true)
    resize({ scrollHeight: 1600 })
    run(60)
    expect(box.top).to.equal(500)
  })

  it('stops a running motion as soon as the wheel turns up', () => {
    resize({ scrollHeight: 1500 })
    run(3)
    const { top } = box
    wheel(scroller, -10)
    run(60)
    expect(box.top).to.equal(top)
  })

  it('leaves the wheel to an inner area that still has room above', () => {
    const code = document.createElement('pre')
    scroller.appendChild(code)
    code.scrollTop = 20
    wheel(code, -10)
    resize({ scrollHeight: 1200 })
    run(60)
    expect(distance()).to.equal(0)

    code.scrollTop = 0
    wheel(code, -10)
    resize({ scrollHeight: 1400 })
    run(60)
    expect(distance()).to.equal(200)
  })

  it('does not take content that got shorter for the user scrolling up', () => {
    resize({ scrollHeight: 700 })
    resize({ scrollHeight: 900 })
    scroller.dispatchEvent(new Event('scroll'))
    run(60)
    expect(distance()).to.equal(0)
  })

  it('keeps the lines on screen when content is added on top, and does not follow because of it', () => {
    resize({ scrollHeight: 360 })
    userScrollsTo(0)
    const putBack = stick.hold()
    resize({ scrollHeight: 2000 })
    putBack()
    scroller.dispatchEvent(new Event('scroll'))
    expect(distance()).to.equal(60)
    resize({ scrollHeight: 2100 })
    run(60)
    expect(distance()).to.equal(160)
  })

  it('follows again when the user comes back near the end or asks for it', () => {
    userScrollsTo(200)
    userScrollsTo(650)
    expect(away).to.equal(false)
    run(60)
    resize({ scrollHeight: 1200 })
    run(60)
    expect(distance()).to.equal(0)

    userScrollsTo(100)
    stick.toBottom()
    expect(away).to.equal(false)
    run(60)
    expect(distance()).to.equal(0)
  })

  it('skips the motion when the user prefers reduced motion', () => {
    window.matchMedia = (() => ({ matches: true })) as unknown as typeof window.matchMedia
    resize({ scrollHeight: 1500 })
    expect(distance()).to.equal(0)
    expect(frame).to.equal(null)
  })
})
