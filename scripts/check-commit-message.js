const fs = require('fs')
const { execFileSync } = require('child_process')

function checkMessage(text, { kind }) {
  const subject = text.split(/\r?\n/)[0]
  const problems = []
  const conventionalSubject = /^(feat|fix|refactor|style|docs|perf|revert|test|ci|build|chore)(\([^)]+\))?!?: .+/
  const specialCommit = /^(Merge .+|Revert ".+"|fixup! .+|squash! .+)$/

  if (!conventionalSubject.test(subject) && !(kind === 'commit' && specialCommit.test(subject))) {
    problems.push(
      'Use a subject like "fix(cli): describe the change" (optional scope and !; types: feat, fix, refactor, style, docs, perf, revert, test, ci, build, chore).',
    )
  }
  if (
    /\b(close|closes|closed|fix|fixes|fixed|resolve|resolves|resolved):?\s+(#\d+|[\w.-]+\/[\w.-]+#\d+|https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/issues\/\d+)\b/i.test(
      text,
    )
  ) {
    problems.push('Use "Refs #123" instead of issue-closing keywords such as "Fixes #123".')
  }
  if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(subject)) {
    problems.push(
      'Write the commit subject or PR title in English; Han, Hiragana, Katakana and Hangul characters are not allowed.',
    )
  }
  return problems
}

module.exports = { checkMessage }

if (require.main === module) {
  try {
    const [option, value] = process.argv.slice(2)
    const kind = option === '--pr' ? 'pr' : 'commit'
    let messages

    if (option === '--commit' && value) {
      const text = fs
        .readFileSync(value, 'utf8')
        .split(/^# -+ >8 -+\r?$/m)[0]
        .split(/\r?\n/)
        .filter((line) => !line.startsWith('#'))
        .join('\n')
      messages = [[value, text]]
    } else if (option === '--pr') {
      messages = [['PR', `${process.env.PR_TITLE || ''}\n\n${process.env.PR_BODY || ''}`]]
    } else if (option === '--range' && value) {
      const log = execFileSync('git', ['log', '--no-merges', '--format=%H%x00%B%x1e', value, '--'], {
        encoding: 'utf8',
      })
      messages = log
        .split('\x1e')
        .map((entry) => entry.trim())
        .filter(Boolean)
        .map((entry) => entry.split('\x00'))
    } else {
      throw new Error('Usage: node scripts/check-commit-message.js --commit <file> | --pr | --range <base>..<head>')
    }

    for (const [label, text] of messages) {
      const problems = checkMessage(text, { kind })
      if (problems.length) {
        console.error(`${label}:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`)
        process.exitCode = 1
      }
    }
    if (!process.exitCode) {
      console.log(kind === 'pr' ? 'PR title and body passed.' : `Checked ${messages.length} commit message(s).`)
    }
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
