// Start the login shell asynchronously, and wait only when a command needs its PATH.
export const pathReady: Promise<void> =
  process.platform === 'darwin'
    ? require('shell-path')().then((shellPath: string | undefined) => {
        process.env.PATH =
          shellPath || ['./node_modules/.bin', '/.nodebrew/current/bin', '/usr/local/bin', process.env.PATH].join(':')
      })
    : Promise.resolve()
