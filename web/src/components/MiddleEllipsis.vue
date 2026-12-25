<template>
  <span class="middle-ellipsis" :data-shortened="shortened">{{ text }}</span>
</template>

<script lang="ts">
import { Component, Vue, Prop, Watch } from 'vue-property-decorator'

/** Shows one line of text and leaves out its middle when it does not fit. */
@Component
export default class MiddleEllipsis extends Vue {
  @Prop({ required: true }) public text!: string

  private shortened: string | null = null
  private observer?: ResizeObserver

  mounted(): void {
    this.observer = new window.ResizeObserver(this.update)
    this.observer.observe(this.$el)
  }

  beforeDestroy(): void {
    this.observer?.disconnect()
  }

  @Watch('text')
  private handleTextChange(): void {
    this.$nextTick(this.update)
  }

  private update(): void {
    const { scrollWidth, clientWidth } = this.$el
    this.shortened = scrollWidth > clientWidth ? this.shorten(clientWidth) : null
  }

  private shorten(width: number): string {
    const context = document.createElement('canvas').getContext('2d')!
    context.font = getComputedStyle(this.$el).font
    const chars = Array.from(this.text)
    // The end gets two thirds of the characters, because similar topics usually differ there.
    const keep = (count: number) => {
      const start = Math.floor(count / 3)
      return `${chars.slice(0, start).join('')}…${chars.slice(chars.length - count + start).join('')}`
    }
    let fits = 0
    let tooMany = chars.length
    while (tooMany - fits > 1) {
      const count = Math.floor((fits + tooMany) / 2)
      if (context.measureText(keep(count)).width <= width) {
        fits = count
      } else {
        tooMany = count
      }
    }
    return keep(fits)
  }
}
</script>

<style lang="scss">
.middle-ellipsis {
  display: block;
  position: relative;
  overflow: hidden;
  white-space: nowrap;
  // The full text keeps its place, so the available width does not depend on the shortened text.
  &[data-shortened] {
    visibility: hidden;
    &::before {
      content: attr(data-shortened);
      position: absolute;
      left: 0;
      visibility: visible;
    }
  }
}
</style>
