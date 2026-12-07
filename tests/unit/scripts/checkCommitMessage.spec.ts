import { expect } from 'chai'
import { execFileSync } from 'child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
const { checkMessage } = require('../../../scripts/check-commit-message')

describe('checkMessage', () => {
  it('accepts every conventional type with optional scope and breaking-change marker', () => {
    for (const subject of [
      'feat: add a feature',
      'fix(cli): handle disconnect',
      'refactor!: simplify the API',
      'style(web)!: update styles',
      'docs: update the guide',
      'perf: reduce memory use',
      'revert: undo the change',
      'test: cover disconnect',
      'ci: check PR policy',
      'build: update the build',
      'chore: update tooling',
    ]) {
      expect(checkMessage(subject, { kind: 'commit' })).to.deep.equal([])
    }
  })

  it('accepts merge, revert, fixup and squash commit subjects', () => {
    for (const subject of [
      "Merge branch 'main' into feature",
      'Revert "fix(cli): handle disconnect"',
      'fixup! fix(cli): handle disconnect',
      'squash! feat(web): add connection',
    ]) {
      expect(checkMessage(subject, { kind: 'commit' })).to.deep.equal([])
    }
  })

  it('rejects missing or malformed subjects and nonconventional PR titles', () => {
    expect(checkMessage('', { kind: 'commit' })).to.have.length(1)
    expect(checkMessage('update policy', { kind: 'commit' })).to.have.length(1)
    expect(checkMessage("Merge branch 'main'", { kind: 'pr' })).to.have.length(1)
  })

  it('rejects closing keywords and each issue reference form in titles and bodies', () => {
    for (const [kind, text] of [
      ['commit', 'fix(cli): update policy\n\nFixes #12'],
      ['pr', 'fix(cli): closes: emqx/MQTTX#12'],
      ['pr', 'fix(cli): update policy\n\nResolved https://github.com/emqx/MQTTX/issues/12'],
      ['commit', 'fix(cli): update policy\n\nrEsOlVeS #12'],
    ]) {
      const problems = checkMessage(text, { kind })
      expect(problems).to.have.length(1)
      expect(problems[0]).to.contain('Refs #123')
    }
  })

  it('allows Refs and mentions without a closing keyword directly before the reference', () => {
    for (const mention of ['Refs #12', 'prefix #12', "fix the bug in #123's test", 'infix #12']) {
      expect(checkMessage(`fix(cli): ${mention}\n\n${mention}`, { kind: 'commit' })).to.deep.equal([])
    }
  })

  it('rejects Han, Hiragana, Katakana and Hangul in subjects', () => {
    for (const text of ['中文', 'ひらがな', 'カタカナ', '한글', '𠀀']) {
      expect(checkMessage(`fix(cli): ${text}`, { kind: 'commit' })).to.have.length(1)
    }
  })

  it('allows English bodies quoting localized UI terms', () => {
    expect(
      checkMessage('fix(desktop): translate UI terms\n\nSchema is 编解码 in Chinese.\n\nRefs #12', { kind: 'commit' }),
    ).to.deep.equal([])
  })

  it('ignores Git comments and the diff below scissors in commit message files', () => {
    const directory = mkdtempSync(join(tmpdir(), 'mqttx-commit-message-'))
    const file = join(directory, 'COMMIT_EDITMSG')
    try {
      writeFileSync(
        file,
        [
          '# 中文',
          'fix(cli): update policy',
          '',
          '# Fixes #12',
          '# ------------------------ >8 ------------------------',
          'diff --git a/example.txt b/example.txt',
          '+Fixes #12',
        ].join('\r\n'),
      )
      expect(
        execFileSync(process.execPath, [resolve('scripts/check-commit-message.js'), '--commit', file], {
          encoding: 'utf8',
        }),
      ).to.contain('Checked 1 commit message(s).')
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('keeps PR body headings when checking closing keywords', () => {
    expect(checkMessage('fix(cli): update policy\n\n# Fixes #12', { kind: 'pr' })).to.have.length(1)
  })
})
