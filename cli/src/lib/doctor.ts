import { confirm } from '@inquirer/prompts'
import { diagnose, installToolkit, DoctorOptions } from './toolkit'

export async function doctor(options: DoctorOptions & { json?: boolean; passwordEnv?: string }) {
  try {
    if (options.passwordEnv) {
      options.password = process.env[options.passwordEnv]
      if (options.password === undefined) throw new Error('Password environment variable is not set.')
    }
    const result = await diagnose(options).catch(async (error: unknown) => {
      if (
        !(error instanceof Error) ||
        error.message !== 'TOOLKIT_NOT_FOUND' ||
        options.json ||
        !process.stdin.isTTY ||
        !process.stdout.isTTY
      )
        throw error
      console.log('Connection diagnostics require EMQX Toolkit. One installation works for both MQTTX Desktop and CLI.')
      console.log('Sign in to GitHub CLI (gh) with access to the private emqx/emqx-toolkit repository.')
      const install = await confirm({
        message: 'Install EMQX Toolkit and run diagnostics?',
        default: false,
      })
      if (!install) return
      console.log('Installing EMQX Toolkit…')
      await installToolkit()
      return diagnose(options)
    })
    if (!result) {
      process.exitCode = 2
      return
    }
    const { report } = result
    if (options.json) console.log(JSON.stringify(report))
    else {
      console.log(report.target, report.clientId, report.startedAt)
      for (const check of report.checks) {
        console.log(
          check.stage.padEnd(9),
          check.status.padEnd(8),
          check.status === 'skip' ? '' : check.ms + ' ms',
          check.code || '',
          check.summary || '',
        )
        if (check.status === 'fail' || check.status === 'warning') {
          for (const line of check.evidence) console.log('  ' + line)
        }
        if (check.suggestion) console.log('  ' + check.suggestion)
      }
    }
    if (report.checks.some((check) => check.status === 'fail')) process.exitCode = 1
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const missing = message === 'TOOLKIT_NOT_FOUND'
    const result = {
      error: missing ? message : 'DOCTOR_ERROR',
      message: missing
        ? 'Install emqx-toolkit on PATH or run mqttx doctor interactively without --json for guided setup.'
        : message,
    }
    if (options.json) console.log(JSON.stringify(result))
    else console.error(result.message)
    process.exitCode = 2
  }
}
