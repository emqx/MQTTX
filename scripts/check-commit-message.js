const fs = require('fs')
const { execFileSync } = require('child_process')

function checkMessage(text, { kind }) {
  const message = text
    .split(/\r?\n/)
    .filter((line) => kind !== 'commit' || !line.startsWith('#'))
    .join('\n')
  const subject = message.split('\n')[0]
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
      message,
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
      messages = [[value, fs.readFileSync(value, 'utf8')]]
    } else if (option === '--pr') {
      messages = [['PR', `${process.env.PR_TITLE || ''}\n\n${process.env.PR_BODY || ''}`]]
    } else if (option === '--range' && value) {
      const commits = execFileSync('git', ['log', '--no-merges', '--format=%H', value, '--'], { encoding: 'utf8' })
        .trim()
        .split('\n')
        .filter(Boolean)
      messages = commits.map((sha) => [
        sha,
        execFileSync('git', ['log', '-1', '--format=%B', sha], { encoding: 'utf8' }),
      ])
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
