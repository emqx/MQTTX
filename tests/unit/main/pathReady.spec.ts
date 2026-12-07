import { expect } from 'chai'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import { runInNewContext } from 'vm'

const ts = __non_webpack_require__(resolve('node_modules/typescript'))
const source = ts.transpileModule(readFileSync(resolve('src/main/pathReady.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019 },
}).outputText

function loadPath(platform: string, shellPath: Promise<string | undefined>) {
  const env = { PATH: '/original' }
  const exports: { pathReady?: Promise<void> } = {}
  let shellCalls = 0
  runInNewContext(source, {
    exports,
    process: { platform, env },
    require(id: string) {
      expect(id).to.equal('shell-path')
      return () => {
        shellCalls++
        return shellPath
      }
    },
  })
  return { env, ready: exports.pathReady!, shellCalls }
}

describe('async shell PATH', () => {
  it('starts at import without blocking and updates PATH before readiness resolves', async () => {
    let resolveShell!: (path: string) => void
    const shell = new Promise<string>((resolve) => (resolveShell = resolve))
    const { env, ready, shellCalls } = loadPath('darwin', shell)
    expect(shellCalls).to.equal(1)
    expect(env.PATH).to.equal('/original')
    resolveShell('/shell/bin:/usr/bin')
    await ready
    expect(env.PATH).to.equal('/shell/bin:/usr/bin')
  })

  it('keeps the fix-path fallback for an empty shell PATH', async () => {
    const { env, ready } = loadPath('darwin', Promise.resolve(''))
    await ready
    expect(env.PATH).to.equal('./node_modules/.bin:/.nodebrew/current/bin:/usr/local/bin:/original')
  })

  it('does not run a shell or change PATH on other platforms', async () => {
    for (const platform of ['linux', 'win32']) {
      const { env, ready, shellCalls } = loadPath(platform, Promise.resolve('/shell/bin'))
      await ready
      expect(shellCalls).to.equal(0)
      expect(env.PATH).to.equal('/original')
    }
  })
})
