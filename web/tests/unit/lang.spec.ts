import { expect } from 'chai'
import messages from '@/lang'

const spacedLabels = (value: unknown, path: string): string[] => {
  if (typeof value === 'string') return /^[^\x00-\xff] [^\x00-\xff]$/.test(value) ? [`${path}: ${value}`] : []
  return Object.entries(value ?? {}).flatMap(([key, child]) => spacedLabels(child, `${path}.${key}`))
}

describe('Web interface texts', () => {
  it('leave the gap of a two-character label to the label-gap style', () => {
    const { zh, ja } = messages as Record<string, unknown>
    expect([...spacedLabels(zh, 'zh'), ...spacedLabels(ja, 'ja')]).to.deep.equal([])
  })
})
