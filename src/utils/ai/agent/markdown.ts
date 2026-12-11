import MarkdownIt from 'markdown-it'
import Prism from 'prismjs'
import { escapeHtml } from '@/utils/highlightSearch'

export type MarkdownBlock =
  | { type: 'markdown'; content: string; closed: boolean }
  | { type: 'code'; content: string; language: string; closed: boolean }
  | { type: 'mcp'; content: string; closed: boolean }

const MAX_CACHE_ENTRIES = 300
const MAX_HIGHLIGHT_CHARS = 120_000
const SAFE_IMAGE_PROTOCOL = /^(blob|data):/i
const BLOCKED_LINK_PROTOCOL = /^\s*(javascript|vbscript|data):/i

const LANGUAGE_ALIASES: Record<string, string> = {
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'javascript',
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  tsx: 'typescript',
  py: 'python',
  python3: 'python',
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  console: 'bash',
  terminal: 'bash',
  yml: 'yaml',
  html: 'xml',
  htm: 'xml',
  svg: 'xml',
  xhtml: 'xml',
  cs: 'csharp',
  'c#': 'csharp',
  'c++': 'cpp',
  cxx: 'cpp',
  cc: 'cpp',
  hpp: 'cpp',
  h: 'c',
  rb: 'ruby',
  rs: 'rust',
  kt: 'kotlin',
  kts: 'kotlin',
  erl: 'erlang',
  jsonc: 'json',
  json5: 'json',
  dockerfile: 'bash',
  env: 'bash',
  ini: 'yaml',
  toml: 'yaml',
  proto: 'c',
  protobuf: 'c',
}

const LANGUAGE_LABELS: Record<string, string> = {
  javascript: 'JavaScript',
  typescript: 'TypeScript',
  json: 'JSON',
  python: 'Python',
  bash: 'Shell',
  sh: 'Shell',
  shell: 'Shell',
  zsh: 'Shell',
  console: 'Terminal',
  terminal: 'Terminal',
  yaml: 'YAML',
  yml: 'YAML',
  xml: 'XML',
  html: 'HTML',
  svg: 'SVG',
  sql: 'SQL',
  java: 'Java',
  go: 'Go',
  rust: 'Rust',
  cpp: 'C++',
  c: 'C',
  csharp: 'C#',
  php: 'PHP',
  ruby: 'Ruby',
  swift: 'Swift',
  kotlin: 'Kotlin',
  scala: 'Scala',
  erlang: 'Erlang',
  dart: 'Dart',
  markdown: 'Markdown',
  md: 'Markdown',
  plaintext: 'Text',
  text: 'Text',
  txt: 'Text',
}

const TERMINAL_LANGUAGES = new Set(['bash', 'sh', 'shell', 'zsh', 'console', 'terminal', 'cmd', 'powershell', 'pwsh'])

const EXTENSION_LANGUAGE_MAP: Record<string, string> = {
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'javascript',
  ts: 'typescript',
  tsx: 'typescript',
  json: 'json',
  py: 'python',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  yml: 'yaml',
  yaml: 'yaml',
  xml: 'xml',
  html: 'html',
  htm: 'html',
  svg: 'svg',
  sql: 'sql',
  java: 'java',
  go: 'go',
  rs: 'rust',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  cs: 'csharp',
  php: 'php',
  rb: 'ruby',
  swift: 'swift',
  kt: 'kotlin',
  scala: 'scala',
  erl: 'erlang',
  dart: 'dart',
  md: 'markdown',
  txt: 'text',
  env: 'bash',
  toml: 'yaml',
  ini: 'yaml',
  conf: 'bash',
  cfg: 'bash',
  proto: 'c',
}

/** Normalizes a raw code fence language name into a Prism grammar key */
export const normalizeLanguage = (language?: string): string => {
  const cleaned = (language || '').trim().toLowerCase().split(/\s+/)[0] || ''
  if (!cleaned) return ''
  return LANGUAGE_ALIASES[cleaned] || cleaned
}

/** Display label shown in the header of a code block */
export const formatLanguageLabel = (language?: string): string => {
  const cleaned = (language || '').trim().toLowerCase().split(/\s+/)[0] || ''
  if (!cleaned) return 'Text'
  return LANGUAGE_LABELS[cleaned] || LANGUAGE_LABELS[normalizeLanguage(cleaned)] || cleaned.toUpperCase()
}

/** Whether a code fence represents shell / CLI commands */
export const isTerminalLanguage = (language?: string): boolean => {
  const cleaned = (language || '').trim().toLowerCase().split(/\s+/)[0] || ''
  return TERMINAL_LANGUAGES.has(cleaned)
}

/** Infers a code language from a filename or path */
export const languageFromFilename = (filename: string): string => {
  const base = filename.split(/[\\/]/).pop()?.toLowerCase() || ''
  if (base === 'dockerfile' || base === 'makefile') return 'bash'
  const dotIndex = base.lastIndexOf('.')
  if (dotIndex === -1 || dotIndex === base.length - 1) return 'text'
  const ext = base.slice(dotIndex + 1)
  return EXTENSION_LANGUAGE_MAP[ext] || ext
}

/** Highlights source code with Prism, falling back safely to HTML-escaped plain text */
export const highlightCode = (code: string, language?: string): string => {
  if (!code) return ''
  if (code.length > MAX_HIGHLIGHT_CHARS) return escapeHtml(code)
  const prismLang = normalizeLanguage(language)
  const grammar = prismLang ? Prism.languages[prismLang] : undefined
  if (!grammar) return escapeHtml(code)
  try {
    return Prism.highlight(code, grammar, prismLang)
  } catch {
    return escapeHtml(code)
  }
}

/**
 * Closes unfinished inline Markdown tokens at the tail of a streaming chunk so the user never sees
 * raw `**`, `` ` ``, `~~`, or half-typed `[label](https://...` flashing in and out.
 */
export const completeIncompleteMarkdown = (source: string): string => {
  if (!source) return source
  let text = source

  // Hide a trailing half-written link or image until its closing parenthesis arrives
  text = text.replace(/!?\[([^\]]*)\]\([^)\n]*$/, (match, label: string) => (match.startsWith('!') ? '' : label || ''))

  // Count inline code backticks outside escaped characters
  let inInlineCode = false
  let boldCount = 0
  let strikeCount = 0

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (ch === '\\') {
      i += 1
      continue
    }
    if (ch === '`') {
      inInlineCode = !inInlineCode
      continue
    }
    if (inInlineCode) continue

    if (ch === '*' && text[i + 1] === '*') {
      boldCount += 1
      i += 1
    } else if (ch === '~' && text[i + 1] === '~') {
      strikeCount += 1
      i += 1
    }
  }

  if (inInlineCode) text += '`'
  if (boldCount % 2 === 1) text += '**'
  if (strikeCount % 2 === 1) text += '~~'
  return text
}

/** Splits a plain Markdown segment (without `<mcp-call>` tags) into fenced code blocks and prose blocks */
const splitMarkdownSegment = (segment: string, isFinalSegment: boolean): MarkdownBlock[] => {
  const blocks: MarkdownBlock[] = []
  const lines = segment.split('\n')

  let proseLines: string[] = []
  let inFence = false
  let fenceChar = ''
  let fenceLength = 0
  let fenceLang = ''
  let fenceLines: string[] = []

  const flushProse = (closed: boolean) => {
    const content = proseLines.join('\n').trim()
    proseLines = []
    if (content) blocks.push({ type: 'markdown', content, closed })
  }

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]

    if (!inFence) {
      const openMatch = line.match(/^[ ]{0,3}(`{3,}|~{3,})(.*)$/)
      if (openMatch) {
        const marker = openMatch[1]
        const rest = openMatch[2].trim()
        // A backtick fence info string cannot contain another backtick (CommonMark rule)
        if (!(marker[0] === '`' && rest.includes('`'))) {
          flushProse(true)
          inFence = true
          fenceChar = marker[0]
          fenceLength = marker.length
          fenceLang = rest.split(/\s+/)[0] || ''
          fenceLines = []
          continue
        }
      }

      // Split prose at blank lines into stable top-level blocks so finished paragraphs stay memoized
      if (line.trim() === '' && proseLines.length > 0) {
        const nextLine = lines[index + 1] ?? ''
        // Keep tight lists or indented continuations joined with the current prose block
        const continuesBlock =
          /^\s{2,}\S/.test(nextLine) || /^\s*([-*+]|\d+\.)\s/.test(nextLine) || /^\s*>/.test(nextLine)
        if (continuesBlock) {
          proseLines.push(line)
        } else {
          flushProse(true)
        }
      } else if (line.trim() !== '' || proseLines.length > 0) {
        proseLines.push(line)
      }
    } else {
      const closePattern = new RegExp(`^[ ]{0,3}${fenceChar}{${fenceLength},}[ \\t]*$`)
      if (closePattern.test(line)) {
        blocks.push({
          type: 'code',
          content: fenceLines.join('\n'),
          language: fenceLang,
          closed: true,
        })
        inFence = false
        fenceChar = ''
        fenceLength = 0
        fenceLang = ''
        fenceLines = []
      } else {
        fenceLines.push(line)
      }
    }
  }

  if (inFence) {
    blocks.push({
      type: 'code',
      content: fenceLines.join('\n'),
      language: fenceLang,
      closed: !isFinalSegment,
    })
  } else {
    flushProse(!isFinalSegment)
  }

  return blocks
}

/**
 * Splits assistant reply text into stable blocks: prose Markdown blocks, fenced code blocks,
 * and legacy `<mcp-call>` blocks. Completed blocks remain stable across streaming updates.
 */
export const splitMarkdownBlocks = (source: string): MarkdownBlock[] => {
  if (!source) return []

  const startTag = '<mcp-call>'
  const endTag = '</mcp-call>'
  if (!source.includes(startTag)) {
    return splitMarkdownSegment(source, true)
  }

  const blocks: MarkdownBlock[] = []
  let cursor = 0
  let startIndex = source.indexOf(startTag)

  while (startIndex !== -1) {
    if (startIndex > cursor) {
      blocks.push(...splitMarkdownSegment(source.slice(cursor, startIndex), false))
    }
    const contentStart = startIndex + startTag.length
    const endIndex = source.indexOf(endTag, contentStart)
    if (endIndex === -1) {
      blocks.push({ type: 'mcp', content: source.slice(contentStart), closed: false })
      return blocks
    }
    blocks.push({ type: 'mcp', content: source.slice(contentStart, endIndex), closed: true })
    cursor = endIndex + endTag.length
    startIndex = source.indexOf(startTag, cursor)
  }

  if (cursor < source.length) {
    blocks.push(...splitMarkdownSegment(source.slice(cursor), true))
  }
  return blocks
}

const createMarkdownRenderer = () => {
  const md = new MarkdownIt({
    html: false,
    linkify: true,
    breaks: false,
    typographer: false,
  })

  // Strictly reject executable protocols on Markdown links
  const defaultValidateLink = md.validateLink
  md.validateLink = (url: string): boolean => {
    if (BLOCKED_LINK_PROTOCOL.test(url)) return false
    return defaultValidateLink ? defaultValidateLink(url) : true
  }

  // Open links safely in an external tab/browser without opener access
  const defaultLinkOpen =
    md.renderer.rules.link_open ||
    ((tokens: any[], idx: number, options: any, _env: any, self: any) => self.renderToken(tokens, idx, options))

  md.renderer.rules.link_open = (tokens: any[], idx: number, options: any, env: any, self: any) => {
    tokens[idx].attrSet('target', '_blank')
    tokens[idx].attrSet('rel', 'noopener noreferrer')
    return defaultLinkOpen(tokens, idx, options, env, self)
  }

  // Replace remote Markdown images with safe plain text so a reply never makes the app fetch a URL
  const defaultImage =
    md.renderer.rules.image ||
    ((tokens: any[], idx: number, options: any, _env: any, self: any) => self.renderToken(tokens, idx, options))

  md.renderer.rules.image = (tokens: any[], idx: number, options: any, env: any, self: any) => {
    const token = tokens[idx]
    const src = token.attrGet('src') || ''
    if (SAFE_IMAGE_PROTOCOL.test(src)) {
      return defaultImage(tokens, idx, options, env, self)
    }
    const alt = token.content || 'no alt'
    return `<span class="md-img-blocked">${escapeHtml(`[image: ${alt}] ${src}`)}</span>`
  }

  // Wrap tables so wide tables scroll horizontally without breaking table layout
  md.renderer.rules.table_open = () => '<div class="md-table-wrap"><table>'
  md.renderer.rules.table_close = () => '</table></div>'

  return md
}

const sharedMd = createMarkdownRenderer()
const htmlCache = new Map<string, string>()

const readCache = (key: string): string | undefined => {
  const hit = htmlCache.get(key)
  if (hit !== undefined) {
    // Refresh LRU order
    htmlCache.delete(key)
    htmlCache.set(key, hit)
  }
  return hit
}

const writeCache = (key: string, value: string): void => {
  if (htmlCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = htmlCache.keys().next().value
    if (oldest !== undefined) htmlCache.delete(oldest)
  }
  htmlCache.set(key, value)
}

/**
 * Renders a Markdown chunk into safe HTML using a shared MarkdownIt instance with LRU caching.
 * When `streaming` is true, unfinished inline syntax is auto-closed to prevent visual flickering.
 */
export const renderSafeMarkdown = (source: string, streaming = false): string => {
  if (!source) return ''
  const prepared = streaming ? completeIncompleteMarkdown(source) : source
  if (!streaming) {
    const cached = readCache(prepared)
    if (cached !== undefined) return cached
  }
  const html = sharedMd.render(prepared)
  if (!streaming) {
    writeCache(prepared, html)
  }
  return html
}
