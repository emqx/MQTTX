/** A list that ends this close to its last line counts as being at the end */
const NEAR_END = 70
const FRAME_MS = 1000 / 60

/**
 * Keeps a chat list at its end while the content grows, modelled on `use-stick-to-bottom`, which the
 * shadcn/ui chat components use: the list moves in one continuous motion instead of restarting a smooth
 * scroll for every streamed piece, and only the user's own scrolling up stops it.
 */
export default class StickToBottom {
  private following = true
  private frame = 0
  /** The last position this class knows of; the user scrolled up when the list is above it */
  private lastTop = 0
  private lastHeight = 0
  private readonly observer?: ResizeObserver

  constructor(
    private readonly scroller: HTMLElement,
    content: HTMLElement,
    /** Told whether the user has left the end of the list */
    private readonly onAwayChange: (away: boolean) => void,
  ) {
    this.setFollowing(true)
    scroller.addEventListener('scroll', this.onScroll, { passive: true })
    scroller.addEventListener('wheel', this.onWheel, { passive: true })
    // jsdom has no ResizeObserver
    if (typeof ResizeObserver === 'undefined') return
    this.observer = new ResizeObserver(this.onResize)
    this.observer.observe(content)
    // The input below the list grows and shrinks, which changes the height of the list itself
    this.observer.observe(scroller)
  }

  /** Goes to the end and follows it again, also when the user had scrolled up */
  public toBottom(instant = false): void {
    this.setFollowing(true)
    if (instant) this.jump()
    else this.follow()
    this.report()
  }

  /** Call before content is added on top; the returned function puts the lines on screen back in place */
  public hold(): () => void {
    const fromEnd = this.scroller.scrollHeight - this.scroller.scrollTop
    return () => {
      this.scroller.scrollTop = this.scroller.scrollHeight - fromEnd
      // Not a move of the user, which near the end would follow it again
      this.lastTop = this.scroller.scrollTop
    }
  }

  public destroy(): void {
    this.stop()
    this.observer?.disconnect()
    this.scroller.removeEventListener('scroll', this.onScroll)
    this.scroller.removeEventListener('wheel', this.onWheel)
  }

  private get distance(): number {
    const { scrollHeight, clientHeight, scrollTop } = this.scroller
    return scrollHeight - clientHeight - scrollTop
  }

  private setFollowing(following: boolean): void {
    this.following = following
    // The browser must not hold its own position while the list follows the end
    this.scroller.style.overflowAnchor = following ? 'none' : ''
    if (!following) this.stop()
  }

  private report(): void {
    this.onAwayChange(!this.following && this.distance > NEAR_END)
  }

  private onScroll = (): void => {
    const { scrollTop, clientHeight } = this.scroller
    if (!clientHeight) return
    const moved = scrollTop - this.lastTop
    this.lastTop = scrollTop
    if (this.distance <= 1 || (moved > 0 && this.distance <= NEAR_END)) this.setFollowing(true)
    else if (moved < -1) this.setFollowing(false)
    this.report()
  }

  /** Stops at once, so a running motion never pulls against the user */
  private onWheel = ({ deltaY, target }: WheelEvent): void => {
    if (deltaY >= 0) return
    // A code block or a preview that still has room above scrolls instead of the list
    for (let el = target as HTMLElement | null; el; el = el.parentElement) {
      if (el.scrollTop <= 0) continue
      if (el === this.scroller) this.setFollowing(false)
      return
    }
  }

  private onResize = (): void => {
    const { clientHeight } = this.scroller
    const hidden = this.lastHeight - clientHeight
    const wasClosed = !this.lastHeight
    this.lastHeight = clientHeight
    if (!clientHeight) return
    // A panel that opens again starts at its end, wherever the user was before
    if (wasClosed) return this.toBottom(true)
    if (this.following) {
      // What the input would cover moves up together with it, without a delay
      if (hidden > 0) this.scroller.scrollTop += hidden
      this.follow()
    }
    this.lastTop = this.scroller.scrollTop
    this.report()
  }

  private jump(): void {
    this.stop()
    this.scroller.scrollTop = this.scroller.scrollHeight
    this.lastTop = this.scroller.scrollTop
  }

  private stop(): void {
    if (!this.frame) return
    cancelAnimationFrame(this.frame)
    this.frame = 0
  }

  /**
   * Moves to the end like a spring, with the two factors at critical damping: it arrives in about 0.4 s and
   * never overshoots. The end may keep moving away while it runs.
   */
  private follow(): void {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return this.jump()
    if (this.frame) return
    let velocity = 0
    let step = 0
    let last = performance.now()
    const move = (now: number): void => {
      const { distance } = this
      if (distance <= 1) return this.jump()
      velocity = 0.56 * velocity + 0.064 * distance
      step += velocity * Math.max(0, (now - last) / FRAME_MS)
      last = now
      const before = this.scroller.scrollTop
      this.scroller.scrollTop = before + step
      this.lastTop = this.scroller.scrollTop
      // Steps smaller than a pixel add up until they move the list
      if (this.lastTop !== before) step = 0
      this.frame = requestAnimationFrame(move)
    }
    this.frame = requestAnimationFrame(move)
  }
}
