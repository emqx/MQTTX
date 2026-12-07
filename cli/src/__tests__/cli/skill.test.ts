import { execFileSync } from 'child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join, relative, resolve } from 'path'

const cliDirectory = resolve(__dirname, '../../..')
const repository = resolve(cliDirectory, '..')
const skillDirectory = join(repository, 'skills/mqttx-cli')
const documents: { file: string; text: string }[] = []
const directories = [skillDirectory]
while (directories.length) {
  const directory = directories.shift()!
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const file = join(directory, entry.name)
    if (entry.isDirectory()) directories.push(file)
    else if (entry.name.endsWith('.md'))
      documents.push({ file: relative(repository, file), text: readFileSync(file, 'utf8') })
  }
}
const skill = documents.find(({ file }) => file === 'skills/mqttx-cli/SKILL.md')!
const skillLines = skill.text.split('\n')
const absenceLine = skillLines.findIndex((line) => line.includes('does not offer general'))
const absenceClaim = skillLines[absenceLine]?.split(' flags.')[0] || ''
const absentFlags = Array.from(absenceClaim.matchAll(/`(--[\w-]+)(?: [^`]*)?`/g), (match) => match[1])

describe('mqttx-cli skill matches CLI help', () => {
  const help = new Map<string, Set<string>>()
  let home: string

  beforeAll(() => {
    home = mkdtempSync(join(tmpdir(), 'mqttx-skill-test-'))
    const commands: string[][] = [[]]
    while (commands.length) {
      const command = commands.shift()!
      const output = execFileSync(process.execPath, ['bin/index.js', ...command, '--help'], {
        cwd: cliDirectory,
        env: { ...process.env, HOME: home },
        encoding: 'utf8',
        timeout: 10000,
      })
      expect(output).toContain('Usage: mqttx')
      const options = output.split('Options:\n')[1]?.split('\n\n')[0] || ''
      const flags = new Set<string>()
      for (const line of options.split('\n')) {
        const names = line.match(/^  (--?[\w-]+(?:, --?[\w-]+)*)/)?.[1]
        for (const flag of names?.match(/--?[\w-]+/g) || []) flags.add(flag)
      }
      expect(flags.size).toBeGreaterThan(0)
      help.set(command.join(' '), flags)
      const children = output.split('Commands:\n')[1]?.split('\n\n')[0] || ''
      for (const line of children.split('\n')) {
        const name = line.match(/^  ([\w-]+)/)?.[1]
        // Commander generates help as a router, rather than a registered executable command.
        if (name && name !== 'help') commands.push([...command, name])
      }
    }
  }, 30000)

  afterAll(() => rmSync(home, { recursive: true, force: true }))

  it('uses flags supported by each command in fenced examples', () => {
    const errors: string[] = []
    let invocations = 0
    for (const { file, text } of documents) {
      for (const block of Array.from(text.matchAll(/^(`{3,}|~{3,})[^\n]*\n([\s\S]*?)^\1[ \t]*$/gm))) {
        const firstLine = text.slice(0, block.index! + block[0].indexOf('\n') + 1).split('\n').length
        const tokens = Array.from(
          block[2].matchAll(/\\\r?\n|(?:[^\s"'|;&<>\\]|\\[^\r\n]|"(?:\\.|[^"\\])*"|'[^']*')+|[\n|;&<>]/g),
        )
          .filter(([value]) => !/^\\\r?\n$/.test(value))
          .map((match) => ({
            value: match[0].replace(/^(['"])([\s\S]*)\1$/, '$2'),
            line: firstLine + block[2].slice(0, match.index).split('\n').length - 1,
          }))
        for (let index = 0; index < tokens.length; index++) {
          if (tokens[index].value !== 'mqttx') continue
          invocations++
          let argument = index + 1
          if (tokens[argument]?.value === 'help') argument++
          let command = ''
          while (argument < tokens.length) {
            const next = [command, tokens[argument].value].filter(Boolean).join(' ')
            if (!help.has(next)) break
            command = next
            argument++
          }
          if (tokens[argument] && /^\w/.test(tokens[argument].value)) {
            errors.push(`${file}:${tokens[argument].line}: unknown command ${tokens[argument].value}`)
          }
          for (; argument < tokens.length && !/^[\n|;&<>]$/.test(tokens[argument].value); argument++) {
            const { value, line } = tokens[argument]
            if (!/^--?[A-Za-z]/.test(value)) continue
            const flag = value.split('=')[0]
            if (!help.get(command)!.has(flag)) errors.push(`${file}:${line}: mqttx ${command}: ${flag}`)
          }
        }
      }
    }
    expect(invocations).toBeGreaterThan(0)
    expect(errors).toEqual([])
  })

  it('mentions every registered command and subcommand in SKILL.md', () => {
    const errors: string[] = []
    for (const command of Array.from(help.keys())) {
      if (command && !new RegExp(`(^|[^\\w-])${command}(?=$|[^\\w-])`).test(skill.text)) {
        const line = skillLines.findIndex((text) => text.includes('covers every command')) + 1
        errors.push(`${skill.file}:${line}: missing mqttx ${command}`)
      }
    }
    expect(errors).toEqual([])
  })

  it('keeps the explicitly unsupported flags absent from every command', () => {
    expect(absenceLine).toBeGreaterThanOrEqual(0)
    expect(absentFlags.length).toBeGreaterThan(0)
    const errors: string[] = []
    for (const [command, flags] of Array.from(help)) {
      for (const flag of absentFlags) {
        if (flags.has(flag)) errors.push(`${skill.file}:${absenceLine + 1}: mqttx ${command} now supports ${flag}`)
      }
    }
    expect(errors).toEqual([])
  })

  it('only names registered flags in inline prose', () => {
    const proseExceptions: Record<string, RegExp> = {
      '--yes': /There is no `init --yes`/, // Deliberately unsupported init option.
      '--maximun-reconnect-times': /^In 1\.13\.0,/, // Historical spelling, not a current flag claim.
    }
    const registered = new Set(Array.from(help.values()).flatMap((flags) => Array.from(flags)))
    const errors: string[] = []
    for (const { file, text } of documents) {
      let fence: string | undefined
      for (const [index, line] of Array.from(text.split('\n').entries())) {
        const marker = line.match(/^(`{3,}|~{3,})/)?.[1]
        if (marker) {
          if (!fence) fence = marker
          else if (marker === fence) fence = undefined
          continue
        }
        if (fence) continue
        for (const code of Array.from(line.matchAll(/`([^`]+)`/g))) {
          for (const match of Array.from(code[1].matchAll(/--[\w-]+/g))) {
            const flag = match[0]
            if (file === skill.file && index === absenceLine && absentFlags.includes(flag)) continue
            if (!registered.has(flag) && !proseExceptions[flag]?.test(line))
              errors.push(`${file}:${index + 1}: ${flag}`)
          }
        }
      }
    }
    expect(errors).toEqual([])
  })
})
