<template>
  <div :id="id" :style="{ width, height }"></div>
</template>

<script lang="ts">
import { Component, Vue, Prop, Watch } from 'vue-property-decorator'
import { Getter } from 'vuex-class'
import * as echarts from 'echarts/core'
import { TitleComponent, ToolboxComponent, TooltipComponent, GridComponent, LegendComponent } from 'echarts/components'
import { LineChart } from 'echarts/charts'
import { UniversalTransition } from 'echarts/features'
import { CanvasRenderer } from 'echarts/renderers'
import { getChartThemeColors } from '@/utils/chartTheme'

echarts.use([
  TitleComponent,
  ToolboxComponent,
  TooltipComponent,
  GridComponent,
  LegendComponent,
  LineChart,
  CanvasRenderer,
  UniversalTransition,
])

@Component
export default class LineChartExtent extends Vue {
  @Prop({ required: true }) public id!: string
  @Prop({ default: '450px' }) public height!: string
  @Prop({ default: '100%' }) public width!: string
  @Prop({ default: 'transparent' }) public backgroundColor!: string
  @Prop({ default: '' }) public chartTitle!: string
  @Prop({ default: null }) public formatter?: (value: number) => string
  @Prop({ default: 'area' }) public type!: 'area' | 'line'
  @Prop({
    default: () => ({
      xData: [],
      seriesData: [],
    }),
  })
  public chartData!: AreaLineSeriesData

  @Getter('currentTheme') private theme!: Theme

  @Watch('chartData', { deep: true })
  onChartDataChanged(val: any) {
    this.updateChart()
  }

  // Leave undefined so vue-class-component excludes the mutable instance from reactive data.
  private areaLineChart?: echarts.ECharts

  private generateChartOption() {
    const colors = getChartThemeColors()
    return {
      backgroundColor: this.backgroundColor,
      color: this.chartData.seriesData.map((item) => item.areaStyle.colorFrom),
      title: {
        text: this.chartTitle,
        textStyle: { color: colors.text, fontSize: 14, fontWeight: 500 },
      },
      tooltip: {
        trigger: 'axis',
        axisPointer: {
          type: 'cross',
          label: {
            backgroundColor: '#6a7985',
            formatter: (params: any) => {
              if (params.axisDimension === 'y') {
                return this.formatter ? this.formatter(params.value) : params.value
              }
              return params.value
            },
          },
        },
        formatter: (params: any[]) => {
          let result = `${echarts.format.encodeHTML(params[0].axisValue)}<br/>`
          for (const { marker, seriesName, value } of params) {
            const formatted = this.formatter ? this.formatter(value) : value
            const label = echarts.format.encodeHTML(`${seriesName}: ${formatted}`)
            result += `${marker} ${label}<br/>`
          }
          return result
        },
      },
      legend: {
        data: this.chartData.seriesData.map((item) => item.name),
        textStyle: {
          color: colors.text,
        },
      },
      toolbox: {
        feature: {
          saveAsImage: {},
        },
        iconStyle: {
          borderColor: colors.text,
        },
      },
      grid: {
        left: 8,
        right: 12,
        bottom: 4,
        containLabel: true,
      },
      xAxis: [
        {
          type: 'category',
          boundaryGap: false,
          data: this.chartData.xData,
          axisLine: { lineStyle: { color: colors.axis } },
          axisTick: { show: false },
          axisLabel: { color: colors.subText, fontSize: 10 },
        },
      ],
      yAxis: [
        {
          type: 'value',
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: {
            color: colors.subText,
            fontSize: 10,
            formatter: (value: number) => {
              return this.formatter ? this.formatter(value) : value
            },
          },
          splitLine: { lineStyle: { color: colors.splitLine, type: 'dashed' } },
        },
      ],
      series: this.chartData.seriesData.map((item) => ({
        name: item.name,
        type: 'line',
        stack: 'Total',
        smooth: this.type === 'area',
        // Keep smoothing inside the data range on near-identical x values.
        smoothMonotone: 'x',
        showSymbol: false,
        lineStyle: {
          width: this.type === 'line' ? 2 : 0,
          color: item.areaStyle.colorFrom,
        },
        ...(this.type === 'area' && {
          areaStyle: {
            opacity: 0.8,
            color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
              {
                offset: 0,
                color: item.areaStyle.colorFrom,
              },
              {
                offset: 1,
                color: item.areaStyle.colorTo,
              },
            ]),
          },
        }),
        emphasis: {
          focus: 'series',
        },
        data: item.data,
      })),
    }
  }

  initChart() {
    const chartDom = document.getElementById(this.id) as HTMLElement
    this.areaLineChart = echarts.init(chartDom, this.theme !== 'light' ? 'dark' : 'light')
    this.updateChart()
  }

  updateChart() {
    if (this.areaLineChart) {
      const option = this.generateChartOption()
      this.areaLineChart.setOption(option)
    }
  }

  private handleResize() {
    if (this.areaLineChart) {
      this.areaLineChart.resize()
    }
  }

  mounted() {
    this.initChart()
    window.addEventListener('resize', this.handleResize)
  }

  beforeDestroy() {
    if (this.areaLineChart) {
      this.areaLineChart.dispose()
    }
    window.removeEventListener('resize', this.handleResize)
  }
}
</script>
