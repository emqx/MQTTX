import { expect } from 'chai'
import {
  completeIncompleteMarkdown,
  formatLanguageLabel,
  highlightCode,
  isTerminalLanguage,
  languageFromFilename,
  normalizeLanguage,
  renderSafeMarkdown,
  splitMarkdownBlocks,
} from '@/utils/ai/agent/markdown'

describe('agent markdown', () => {
  describe('splitMarkdownBlocks', () => {
    it('splits prose and fenced code blocks while marking open fences during streaming', () => {
      const source = 'First paragraph\n\n```python\nprint("hi")\n```\n\nSecond paragraph\n\n```json\n{"a": 1'
      const blocks = splitMarkdownBlocks(source)

      expect(blocks).to.have.length(4)
      expect(blocks[0]).to.deep.equal({ type: 'markdown', content: 'First paragraph', closed: true })
      expect(blocks[1]).to.deep.equal({ type: 'code', content: 'print("hi")', language: 'python', closed: true })
      expect(blocks[2]).to.deep.equal({ type: 'markdown', content: 'Second paragraph', closed: true })
      expect(blocks[3]).to.deep.equal({ type: 'code', content: '{"a": 1', language: 'json', closed: false })
    })

    it('preserves legacy <mcp-call> tags alongside markdown and code blocks', () => {
      const source = 'Before\n<mcp-call>{"server":"fs","tool":"ls"}</mcp-call>\nAfter'
      const blocks = splitMarkdownBlocks(source)

      expect(blocks.map((b) => b.type)).to.deep.equal(['markdown', 'mcp', 'markdown'])
      expect(blocks[1]).to.deep.equal({ type: 'mcp', content: '{"server":"fs","tool":"ls"}', closed: true })
    })
  })

  describe('completeIncompleteMarkdown', () => {
    it('closes dangling bold, inline code, strikethrough and strips half-written links', () => {
      expect(completeIncompleteMarkdown('Hello **world')).to.equal('Hello **world**')
      expect(completeIncompleteMarkdown('Use `mqttx pub')).to.equal('Use `mqttx pub`')
      expect(completeIncompleteMarkdown('Old ~~value')).to.equal('Old ~~value~~')
      expect(completeIncompleteMarkdown('See [docs](https://mqttx.app/doc')).to.equal('See docs')
      expect(completeIncompleteMarkdown('Preview ![pic](https://example.com/a.pn')).to.equal('Preview ')
    })

    it('leaves balanced Markdown untouched', () => {
      const balanced = 'Check **MQTTX** with `qos: 1` and [site](https://mqttx.app).'
      expect(completeIncompleteMarkdown(balanced)).to.equal(balanced)
    })
  })

  describe('renderSafeMarkdown', () => {
    it('escapes raw HTML, blocks executable links, blocks remote images and wraps tables', () => {
      const html = renderSafeMarkdown(
        '<script>alert(1)</script>\n\n[bad](javascript:alert(1)) [ok](https://mqttx.app)\n\n![pic](https://evil.test/a.png)\n\n| A | B |\n| - | - |\n| 1 | 2 |',
      )

      expect(html).to.not.contain('<script>')
      expect(html).to.not.contain('href="javascript:')
      expect(html).to.contain('href="https://mqttx.app"')
      expect(html).to.contain('target="_blank"')
      expect(html).to.contain('rel="noopener noreferrer"')
      expect(html).to.not.contain('<img')
      expect(html).to.contain('[image: pic] https://evil.test/a.png')
      expect(html).to.contain('<div class="md-table-wrap"><table>')
    })

    it('auto-closes unfinished inline formatting when streaming is true', () => {
      const html = renderSafeMarkdown('Connecting to **broker', true)
      expect(html).to.contain('<strong>broker</strong>')
    })
  })

  describe('language and highlight helpers', () => {
    it('normalizes aliases, formats labels and detects terminal languages', () => {
      expect(normalizeLanguage('ts')).to.equal('typescript')
      expect(normalizeLanguage('sh')).to.equal('bash')
      expect(formatLanguageLabel('py')).to.equal('Python')
      expect(formatLanguageLabel('')).to.equal('Text')
      expect(isTerminalLanguage('bash')).to.equal(true)
      expect(isTerminalLanguage('python')).to.equal(false)
      expect(languageFromFilename('src/client.py')).to.equal('python')
      expect(languageFromFilename('Dockerfile')).to.equal('bash')
    })

    it('highlights supported languages safely and escapes HTML in unknown languages', () => {
      const jsonHtml = highlightCode('{"ok": true}', 'json')
      expect(jsonHtml).to.contain('token')
      const unknownHtml = highlightCode('<img onerror=1>', 'unknownlang')
      expect(unknownHtml).to.equal('&lt;img onerror=1&gt;')
    })
  })
})
