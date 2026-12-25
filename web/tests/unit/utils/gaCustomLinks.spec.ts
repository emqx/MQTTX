import { expect } from 'chai'
import gaCustomLinks from '@/utils/gaCustomLinks'

describe('Web links', () => {
  it('open the blog in the interface language with the Web campaign', () => {
    const utm = '?utm_source=mqttx-web&utm_medium=referral&utm_campaign=mqttx-web-about-to-blog'
    expect(gaCustomLinks('zh').about.blog).to.equal(`https://mqttx.app/zh/blog${utm}`)
    expect(gaCustomLinks('en').about.blog).to.equal(`https://mqttx.app/blog${utm}`)
    expect(gaCustomLinks('ja').about.blog).to.equal(`https://mqttx.app/blog${utm}`)
  })
})
