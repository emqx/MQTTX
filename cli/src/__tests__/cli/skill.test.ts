import { Command, Option } from 'commander'
import { readFileSync, readdirSync } from 'fs'
import { join, relative, resolve } from 'path'
import { Commander } from '../../index'
import type {} from '../../types/global'

const repository = resolve(__dirname, '../../../..')
const skillDirectory = join(repository, 'skills/mqttx-cli')
const documents = [
  join(skillDirectory, 'SKILL.md'),
  ...readdirSync(join(skillDirectory, 'references'))
    .filter((name) => name.endsWith('.md'))
    .map((name) => join(skillDirectory, 'references', name)),
].map((file) => {
  const text = readFileSync(file, 'utf8')
  return { file: relative(repository, file), text, lines: documentLines(text) }
})
const skill = documents[0]
// The skill names these flags as unsupported.
const unsupported = ['--timeout', '--max-messages', '--json', '--output', '--yes']

function documentLines(text: string) {
  let fence: string | undefined
  return text.split(/\r?\n/).map((text, index) => {
    const marker = text.match(/^(`{3,}|~{3,})/)?.[1]
    if (marker) {
      if (!fence) fence = marker
      else if (marker === fence) fence = undefined
    }
    return { text: marker ? '' : text, line: index + 1, inCode: Boolean(fence) }
  })
}

describe('mqttx-cli skill matches CLI registration', () => {
  const commands = new Map<string, Set<string>>()

  beforeAll(() => {
    const commander = new Commander()
    commander.init()
    function collect(command: Command, path: string) {
      const flags = new Set(['-h', '--help'])
      // This Commander version exposes options at runtime but omits it from its Command type.
      for (const option of (command as Command & { options: Option[] }).options) {
        if (option.long) flags.add(option.long)
        if (option.short) flags.add(option.short)
      }
      commands.set(path, flags)
      for (const child of command.commands) collect(child, [path, child.name()].filter(Boolean).join(' '))
    }
    collect(commander.program, '')
  })

  it('uses flags supported by each command in fenced examples', () => {
    const errors: string[] = []
    let invocations = 0
    for (const { file, lines } of documents) {
      for (let index = 0; index < lines.length; index++) {
        const { text, line, inCode } = lines[index]
        if (!inCode) continue
        let example = text
        while (example.endsWith('\\') && lines[index + 1]?.inCode) {
          example = example.slice(0, -1) + lines[++index].text
        }
        const start = example.indexOf('mqttx ')
        if (start === -1) continue
        invocations++
        const tokens = example
          .slice(start + 'mqttx '.length)
          .split(/[|;&<>]/, 1)[0]
          .trim()
          .split(/\s+/)
          .map((token) => token.replace(/^['"]|['"]$/g, ''))
        if (tokens[0] === 'help') tokens.shift()
        let command = ''
        let argument = 0
        while (argument < tokens.length) {
          const next = [command, tokens[argument]].filter(Boolean).join(' ')
          if (!commands.has(next)) break
          command = next
          argument++
        }
        if (tokens[argument] && /^\w/.test(tokens[argument])) {
          errors.push(`${file}:${line}: unknown command ${tokens[argument]}`)
        }
        for (const token of tokens.slice(argument)) {
          if (!token.startsWith('-')) continue
          const flag = token.split('=')[0]
          if (!commands.get(command)!.has(flag)) errors.push(`${file}:${line}: mqttx ${command}: ${flag}`)
        }
      }
    }
    expect(invocations).toBeGreaterThan(0)
    expect(errors).toEqual([])
  })

  it('mentions every registered command and subcommand in SKILL.md', () => {
    const missing = Array.from(commands.keys()).filter(
      (command) => command && !new RegExp(`(^|[^\\w-])${command}(?=$|[^\\w-])`).test(skill.text),
    )
    expect(missing).toEqual([])
  })

  it('keeps the explicitly unsupported flags absent from every command', () => {
    const errors: string[] = []
    for (const [command, flags] of Array.from(commands)) {
      for (const flag of unsupported) {
        if (flags.has(flag)) errors.push(`mqttx ${command} now supports ${flag}`)
      }
    }
    expect(errors).toEqual([])
  })

  it('only names registered or explicitly unsupported flags in inline prose', () => {
    const registered = new Set(Array.from(commands.values()).flatMap((flags) => Array.from(flags)))
    const errors: string[] = []
    for (const { file, lines } of documents) {
      for (const { text, line, inCode } of lines) {
        if (inCode) continue
        for (const code of Array.from(text.matchAll(/`([^`]+)`/g))) {
          for (const [, flag] of Array.from(code[1].matchAll(/(?:^|\s)(--?[\w-]+)/g))) {
            if (!registered.has(flag) && !unsupported.includes(flag)) errors.push(`${file}:${line}: ${flag}`)
          }
        }
      }
    }
    expect(errors).toEqual([])
  })
})
