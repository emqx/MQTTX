const MonacoWebpackPlugin = require('monaco-editor-webpack-plugin')
const path = require('path')

module.exports = {
  productionSourceMap: false,
  devServer: {
    hot: true,
    host: '0.0.0.0',
    disableHostCheck: true,
  },
  // Instruct Vue CLI to transpile dependencies that ship modern JavaScript
  // (ESM, optional chaining, nullish coalescing) with Babel, since webpack 4
  // cannot parse that syntax on its own.
  transpileDependencies: ['zod-to-json-schema', 'ai', /[\\/]node_modules[\\/]@ai-sdk[\\/]/, '@vercel/oidc', 'zod'],
  chainWebpack: (config) => {
    // The desktop renderer loads the sandbox through Node, including renderer-only builds.
    // Merge with the electron-builder externals (typeorm, mqtt, ...) instead of replacing them.
    // `@ai-sdk/mistral` dynamically imports the optional `livekit-client` peer for realtime voice.
    config.externals(
      [
        config.get('externals'),
        { vm2: 'commonjs vm2', mqtt: 'commonjs mqtt', ws: 'commonjs ws', 'livekit-client': 'commonjs livekit-client' },
      ].filter(Boolean),
    )
    // The AI SDK v5+ packages rely on package `exports` subpaths that webpack 4
    // cannot resolve, so resolve them with Node, which honors `exports` and finds
    // copies nested under the importing package. For zod v4 this picks the CJS
    // build, which webpack 4 can parse.
    const aliases = {
      // SheetJS only wires up Node's file system automatically in its CommonJS build.
      xlsx$: require.resolve('xlsx'),
      // KaTeX echoes unparsable LaTeX as raw HTML, which would let Agent reply text
      // inject markup; replies need no math, so resolve it to a no-op plugin.
      'markdown-it-katex$': path.resolve(__dirname, 'src/utils/markdownItNoop.js'),
      '@ai-sdk/provider-utils/experimental-decision$': require.resolve('@ai-sdk/provider-utils/experimental-decision'),
      '@ai-sdk/provider-utils/experimental-extraction$': require.resolve(
        '@ai-sdk/provider-utils/experimental-extraction',
      ),
      '@ai-sdk/anthropic/internal$': require.resolve('@ai-sdk/anthropic/internal'),
      '@ai-sdk/deepseek/internal$': require.resolve('@ai-sdk/deepseek/internal'),
      '@ai-sdk/openai/internal$': require.resolve('@ai-sdk/openai/internal'),
      'eventsource-parser/stream$': require.resolve('eventsource-parser/stream', {
        paths: [path.dirname(require.resolve('@ai-sdk/provider-utils'))],
      }),
      '@vercel/oidc$': path.resolve(__dirname, 'node_modules/@vercel/oidc/dist/index-browser.js'),
      'zod/v4$': require.resolve('zod/v4'),
      'zod/v4/core$': require.resolve('zod/v4/core'),
      'zod/v4/mini$': require.resolve('zod/v4/mini'),
    }
    Object.entries(aliases).forEach(([key, value]) => config.resolve.alias.set(key, value))

    // Some dependencies (e.g. zod v4's CJS build) use the .cjs extension, which
    // Vue CLI's JavaScript rule does not match by default.
    config.module.rule('js').test(/\.([cm]?js|jsx)$/)

    // Add a rule to handle .mjs files (JavaScript modules).
    // This ensures that .mjs files in node_modules are processed correctly.
    config.module
      .rule('mjs')
      .test(/\.mjs$/)
      .type('javascript/auto')
      .include.add(/node_modules/)
      .end()

    // Add a rule to handle .txt files as raw text
    config.module
      .rule('txt')
      .test(/\.txt$/)
      .use('raw-loader')
      .loader('raw-loader')
      .end()

    // The repository's published MQTTX CLI skill is Markdown; only handle skills/**/*.md as raw text
    config.module
      .rule('skill-markdown')
      .test(/\.md$/)
      .include.add(path.resolve(__dirname, 'skills'))
      .end()
      .use('raw-loader')
      .loader('raw-loader')
      .end()

    // Use Electron mock in test environment
    if (process.env.NODE_ENV === 'test') {
      config.resolve.alias.set(
        path.resolve(__dirname, 'src/store') + '$',
        path.resolve(__dirname, 'tests/unit/mocks/store.js'),
      )
      config.resolve.alias.set('electron', path.resolve(__dirname, 'tests/unit/mocks/electron.js'))
      config.resolve.alias.set('@electron/remote', path.resolve(__dirname, 'tests/unit/mocks/electron.js'))
      config.resolve.alias.set('electron-store', path.resolve(__dirname, 'tests/unit/mocks/electron-store.js'))
      // Use CommonJS so json-bigint receives the BigNumber constructor in tests.
      config.resolve.alias.set('bignumber.js$', path.resolve(__dirname, 'node_modules/bignumber.js/bignumber.js'))
      // Keep the native SQLite driver out of the webpack test bundle.
      config.externals({
        mqtt: 'commonjs mqtt',
        ws: 'commonjs ws',
        sqlite3: 'commonjs sqlite3',
        vm2: 'commonjs vm2',
        typescript: 'commonjs typescript',
        '@napi-rs/keyring': 'commonjs @napi-rs/keyring',
        'livekit-client': 'commonjs livekit-client',
      })
    }
  },
  configureWebpack: {
    plugins: [
      new MonacoWebpackPlugin({
        output: 'static/',
        languages: ['json', 'javascript'],
        features: [
          '!accessibilityHelp',
          '!bracketMatching',
          'caretOperations',
          'clipboard',
          'codeAction',
          'codelens',
          'colorDetector',
          '!comment',
          'contextmenu',
          'coreCommands',
          'cursorUndo',
          '!dnd',
          '!find',
          '!folding',
          '!fontZoom',
          '!format',
          '!gotoError',
          '!gotoLine',
          '!gotoSymbol',
          '!hover',
          '!iPadShowKeyboard',
          '!inPlaceReplace',
          'inspectTokens',
          'linesOperations',
          '!links',
          '!multicursor',
          '!parameterHints',
          'quickCommand',
          'quickOutline',
          '!referenceSearch',
          '!rename',
          'smartSelect',
          'snippets',
          'suggest',
          '!toggleHighContrast',
          'toggleTabFocusMode',
          'transpose',
          'wordHighlighter',
          'wordOperations',
          'wordPartOperations',
        ],
      }),
    ],
  },
  pluginOptions: {
    electronBuilder: {
      nodeIntegration: true,
      mainProcessWatch: ['src/main/cloud/**/*.ts'],
      // Prevent bundling of certain imported packages and instead retrieve these external dependencies at runtime.
      // In order to connect to websocket.
      externals: ['mqtt', 'ws', 'vm2', 'log4js', 'typeorm', '@napi-rs/keyring'],
      chainWebpackMainProcess: (config) => {
        config.resolve.alias.set('xlsx$', require.resolve('xlsx'))
        config.entry('cloud-install-worker').add(path.resolve(__dirname, 'src/main/cloud/installer-worker.ts'))
        // The MCP SDK is only reachable through package `exports` subpaths and ships syntax
        // webpack 4 cannot parse, so let Node require its subpaths at runtime.
        config.externals([
          config.get('externals'),
          (context, request, callback) =>
            /^@modelcontextprotocol\/sdk\//.test(request) ? callback(null, `commonjs ${request}`) : callback(),
        ])
      },
      builderOptions: {
        beforePack: require('./scripts/prepare-keyring'),
        afterSign: require('./scripts/macos/notarize'),
        productName: 'MQTTX',
        publish: [
          {
            provider: 'generic',
            url: 'https://www.emqx.com/en/downloads/MQTTX',
          },
        ],
        nsis: {
          oneClick: false,
          allowElevation: true,
          allowToChangeInstallationDirectory: true,
          createDesktopShortcut: true,
          createStartMenuShortcut: true,
          artifactName: 'MQTTX-Setup-${version}-${arch}.${ext}',
        },
        win: {
          files: ['!node_modules/@napi-rs/keyring-!(win32-${arch}-msvc)/**/*'],
          artifactName: 'MQTTX-${version}-${arch}-win.${ext}',
          icon: './public/icons/app.ico',
          target: [
            {
              target: 'nsis',
              arch: [
                'x64',
                'ia32',
                // FIXME: sqlite3 does not provide prebuilt binaries for Windows ARM64, needs to be compiled manually
                // Issue: https://github.com/TryGhost/node-sqlite3/issues/1799
                // 'arm64'
              ],
            },
            {
              target: 'zip',
              arch: ['x64', 'ia32'],
            },
          ],
        },
        mac: {
          forceCodeSigning: Boolean(process.env.MACOS_KEYCHAIN),
          files: ['!node_modules/@napi-rs/keyring-!(darwin-${arch})/**/*'],
          icon: './public/icons/mac/Icon.icns',
          target: [
            {
              target: 'dmg',
              arch: ['x64', 'arm64'],
            },
            // FIXME: pkg target is not working, it will cause the app to crash when built.
            // Issue: https://github.com/electron-userland/electron-builder/issues/6015
            // {
            //   target: 'pkg',
            //   arch: ['x64', 'arm64'],
            // },
            {
              target: 'zip',
              arch: ['x64', 'arm64'],
            },
          ],
        },
        linux: {
          files: ['!node_modules/@napi-rs/keyring-!(linux-${arch}-gnu)/**/*'],
          // The directory lets electron-builder infer the icon size from its filename.
          icon: './public/icons',
          target: [
            { target: 'AppImage', arch: ['x64', 'arm64'] },
            { target: 'deb', arch: ['x64', 'arm64'] },
            { target: 'rpm', arch: ['x64', 'arm64'] },
            { target: 'snap', arch: ['x64'] },
          ],
        },
      },
    },
  },
}
