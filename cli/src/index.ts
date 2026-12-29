import { Command, Option } from 'commander'
import { getClientId } from './utils/generator'
import type * as checkUpdateModule from './utils/checkUpdate'
import type * as updateModule from './lib/update'
import {
  parseNumber,
  parseProtocol,
  parseMQTTVersion,
  parseKeyValues,
  parseMessage,
  parseQoS,
  parseQoSValue,
  parseVariadicOfBooleanType,
  parsePubTopic,
  parseFileRead,
  parseFileSave,
  parseFileWrite,
  parseFormat,
  parseOutputMode,
  parseAuthenticationMethod,
} from './utils/parse'
import type * as doctorModule from './lib/doctor'
import type * as connModule from './lib/conn'
import type * as pubModule from './lib/pub'
import type * as subModule from './lib/sub'
import type * as lsModule from './lib/ls'
import type * as initModule from './lib/init'
import { version } from '../package.json'
import state from './state'
import {
  DEFAULT_BATCH_LIMITS,
  DEFAULT_BATCH_ITEMS,
  MAX_BATCH_ITEMS,
  MIN_BATCH_BYTES,
  MAX_BATCH_BYTES,
  DEFAULT_MAX_INFLIGHT,
  DEFAULT_MQTT_PUB_MESSAGE,
  MAX_INFLIGHT_LIMIT,
} from './utils/constants'

const utm = '?utm_source=mqttx-cli&utm_medium=referral&utm_campaign='
const learnMoreText = [
  '',
  'Learn more:',
  '  Docs           https://mqttx.app/docs/cli',
  `  EMQX Platform  https://www.emqx.com/en/platform${utm}mqttx-cli-to-platform`,
  `  EMQX Cloud     https://www.emqx.com/en/cloud${utm}mqttx-cli-to-cloud`,
  `  Device Agent   https://www.emqx.com/en/device-agent${utm}mqttx-cli-to-device-agent`,
  '                 Connect your devices to your AI brain over MQTT.',
].join('\n')

export class Commander {
  program: Command

  constructor() {
    this.program = new Command()
  }

  init(): void {
    this.program
      .name('mqttx')
      .description('An MQTT client for the command line')
      .enablePositionalOptions()
      .allowUnknownOption(false)
      .version(`${version}\nhttps://mqttx.app/changelogs/v${version}`, '-v, --version')
      .addHelpText('after', learnMoreText)

    this.program
      .command('check')
      .description('Check for updates.')
      .allowUnknownOption(false)
      .hook('preAction', (thisCommand) => {
        globalThis.command = thisCommand
      })
      .action(async () => {
        await (require('./utils/checkUpdate') as typeof checkUpdateModule).checkUpdate()
      })

    this.program
      .command('update')
      .description('Update MQTTX CLI to the latest version.')
      .allowUnknownOption(false)
      .hook('preAction', (thisCommand) => {
        globalThis.command = thisCommand
      })
      .action(() => (require('./lib/update') as typeof updateModule).update())

    this.program
      .command('init')
      .description('Initialize the configuration file.')
      .allowUnknownOption(false)
      .hook('preAction', (thisCommand) => {
        globalThis.command = thisCommand
      })
      .action(() => (require('./lib/init') as typeof initModule).initConfig())

    // Commander can reject arguments or consume --json as a missing option value before the action runs.
    const args = process.argv.slice(2)
    const end = args.indexOf('--')
    const doctorJson = (end === -1 ? args : args.slice(0, end)).includes('--json')
    // A separate command keeps its error formatter local to doctor.
    const doctor = new Command('doctor')
      .allowExcessArguments(false)
      .description('Check one MQTT endpoint with EMQX Toolkit using a temporary client ID.')
      .requiredOption('-h, --hostname <HOST>', 'broker hostname or IP address')
      .option('-p, --port <PORT>', 'broker port (default: 1883 or 8883)', Number)
      .addOption(new Option('-l, --protocol <PROTO>', 'transport').choices(['mqtt', 'mqtts']).default('mqtt'))
      .addOption(new Option('-V, --mqtt-version <VERSION>', 'MQTT version').choices(['5.0', '3.1.1']).default('5.0'))
      .option('-u, --username <USER>', 'broker username')
      .option('--password-env <NAME>', 'read the broker password from an environment variable')
      .option('--ca <PATH>', 'trusted CA file')
      .option('--cert <PATH>', 'client certificate file')
      .option('--key <PATH>', 'client key file')
      .option('--json', 'print a JSON report without prompting for installation')
      .configureOutput({ outputError: () => {} })
      .exitOverride((err) => {
        if (err.exitCode === 0) process.exit(0)
        // Unknown options and invalid choices can include credentials in the original argument.
        let message = err.message.replace(/^error:\s*/i, '').trim()
        if (err.code === 'commander.unknownOption') {
          message = 'Unknown doctor option. See mqttx doctor --help. Use --password-env for passwords.'
        } else if (err.code === 'commander.invalidArgument') {
          message = 'Use mqtt or mqtts for --protocol and 5.0 or 3.1.1 for --mqtt-version.'
        }
        if (doctorJson) console.log(JSON.stringify({ error: 'DOCTOR_ERROR', message }))
        else console.error(message)
        process.exit(2)
      })
      .action((options) => {
        if (doctorJson && !options.json) doctor.error('Missing option value before --json.')
        return (require('./lib/doctor') as typeof doctorModule).doctor({
          ...options,
          port: options.port ?? (options.protocol === 'mqtts' ? 8883 : 1883),
        })
      })
    this.program.addCommand(doctor)

    this.program
      .command('conn')
      .description('Create a connection and connect to MQTT Broker.')
      .option('-V, --mqtt-version <5.0/3.1.1/3.1>', 'the MQTT version', parseMQTTVersion, 5)
      .option('-h, --hostname <HOST>', 'the broker host', state.getConfig('host'))
      .option('-p, --port <PORT>', 'the broker port', parseNumber, state.getConfig('port'))
      .option('-i, --client-id <ID>', 'the client id', getClientId())
      .option('--no-clean', 'set the clean session flag to false', true)
      .option('-k, --keepalive <SEC>', 'send a ping every SEC seconds', parseNumber, 30)
      .option('-u, --username <USER>', 'the username', state.getConfig('username'))
      .option('-P, --password <PASS>', 'the password', state.getConfig('password'))
      .option(
        '-l, --protocol <PROTO>',
        'the protocol to use, mqtt, mqtts, ws, or wss',
        parseProtocol,
        state.getConfig('protocol'),
      )
      .option('--proxy <URL>', 'proxy URL: socks5://, http:// or https:// with optional username and password')
      .option('--proxy-ca <PATH>', 'path to the PEM CA file for an HTTPS proxy')
      .option('--path <PATH>', 'the path of websocket', '/mqtt')
      .option(
        '-wh, --ws-headers <WSHEADERS...>',
        'headers for WebSocket options (only works with MQTT over WebSocket connections, e.g. -wh "Authorization: Bearer token")',
        parseKeyValues,
      )
      .option('--key <PATH>', 'path to the key file')
      .option('--cert <PATH>', 'path to the cert file')
      .option('--ca <PATH>', 'path to the ca certificate')
      .option('--insecure', 'do not verify the server certificate')
      .option('--alpn <PROTO...>', 'set one or multiple ALPN (Application Layer Protocol Negotiation) protocols')
      .option(
        '-rp, --reconnect-period <MILLISECONDS>',
        'interval between two reconnections, disable auto reconnect by setting to 0',
        parseNumber,
        1000,
      )
      .option(
        '--maximum-reconnect-times <NUMBER>',
        'the maximum reconnect times',
        parseNumber,
        state.getConfig('maxReconnectTimes'),
      )
      // properties options of MQTT 5.0
      .option('-se, --session-expiry-interval <SECONDS>', 'the session expiry interval in seconds', parseNumber)
      .option('--rcv-max, --receive-maximum <NUMBER>', 'the receive maximum value', parseNumber)
      .option('--maximum-packet-size <NUMBER>', 'the maximum packet size the client is willing to accept', parseNumber)
      .option('--topic-alias-maximum <NUMBER>', 'the topic alias maximum value', parseNumber)
      .option('--req-response-info', 'request and display response information (MQTT 5.0)')
      .option('--no-req-problem-info', 'the client requests problem information from the server')
      .option(
        '-up, --user-properties <USERPROPERTIES...>',
        'the user properties of MQTT 5.0 (e.g. -up "name: mqttx cli")',
        parseKeyValues,
      )
      // will message options
      .option('-Wt, --will-topic <TOPIC>', 'the will topic')
      .option('-Wm, --will-message <BODY>', 'the will message')
      .option('-Wq, --will-qos <0/1/2>', 'the will qos', parseQoSValue)
      .option('-Wr, --will-retain', 'send a will retained message')
      // will message properties options of MQTT 5.0
      .option('-Wd, --will-delay-interval <SECONDS>', 'the will delay interval in seconds', parseNumber)
      .option('-Wpf, --will-payload-format-indicator', 'will message is UTF-8 encoded character data or not')
      .option('-We, --will-message-expiry-interval <SECONDS>', 'lifetime of the will message in seconds', parseNumber)
      .option('-Wct, --will-content-type <CONTENTTYPE>', 'description of the will message’s content')
      .option('-Wrt, --will-response-topic <TOPIC>', 'topic name for a response message')
      .option('-Wcd, --will-correlation-data <DATA>', 'correlation data for the response message')
      .option('-Wup, --will-user-properties <USERPROPERTIES...>', 'the user properties of will message', parseKeyValues)
      .option(
        '-so, --save-options [PATH]',
        'save the parameters to the local configuration file, which supports json and yaml format, default path is ./mqttx-cli-options.json',
      )
      .option(
        '-lo, --load-options [PATH]',
        'load the parameters from the local configuration file, which supports json and yaml format, default path is ./mqttx-cli-options.json',
      )
      .option('--debug', 'enable debug mode for MQTT.js', false)
      .option(
        '-am, --authentication-method <METHOD>',
        'authentication method for MQTT 5.0 enhanced authentication (SCRAM-SHA-1, SCRAM-SHA-256, SCRAM-SHA-512)',
        parseAuthenticationMethod,
      )
      .allowUnknownOption(false)
      .hook('preAction', (thisCommand) => {
        globalThis.command = thisCommand
      })
      .action((options) => (require('./lib/conn') as typeof connModule).conn(options))

    this.program
      .command('pub')
      .description('Publish a message to a topic.')
      .option('-t, --topic <TOPIC>', 'the message topic', parsePubTopic)
      .option(
        '-m, --message <BODY>',
        'the message body (repeat -m with -b for each item)',
        parseMessage,
        DEFAULT_MQTT_PUB_MESSAGE,
      )
      .option('-q, --qos <0/1/2>', 'the QoS of the message', parseQoSValue, 0)
      .option('-r, --retain', 'send a retained message')
      .option('-d, --dup', 'mark as duplicate flag')
      .option('-s, --stdin', 'read the message body from stdin')
      .option('-M, --multiline', 'read lines from stdin as multiple messages')
      .option('-lm, --line-mode', 'enter interactive mode to send messages line by line (equivalent to -s -M)', false)
      // properties options of MQTT 5.0
      .option('-pf, --payload-format-indicator', 'the payload format indicator of the publish message')
      .option('-e, --message-expiry-interval <NUMBER>', 'the lifetime of the publish message in seconds', parseNumber)
      .option(
        '-ta, --topic-alias <NUMBER>',
        'value that is used to identify the topic instead of using the topic name',
        parseNumber,
      )
      .option('-rt, --response-topic <TOPIC>', 'string which is used as the topic name for a response message')
      .option(
        '-cd, --correlation-data <DATA>',
        'used by the sender of the request message to identify which request the response message is for when it is received',
      )
      .option(
        '-up, --user-properties <USERPROPERTIES...>',
        'the user properties of MQTT 5.0 (e.g. -up "name: mqttx cli")',
        parseKeyValues,
      )
      .option('-si, --subscription-identifier <NUMBER>', 'the identifier of the subscription', parseNumber)
      .option('-ct, --content-type <TYPE>', 'a description of the content of the publish message')
      // connect options
      .option('-V, --mqtt-version <5.0/3.1.1/3.1>', 'the MQTT version', parseMQTTVersion, 5)
      .option('-h, --hostname <HOST>', 'the broker host', state.getConfig('host'))
      .option('-p, --port <PORT>', 'the broker port', parseNumber, state.getConfig('port'))
      .option(
        '-f, --format <TYPE>',
        'the format type of the input message, support base64, json, hex, binary, cbor and msgpack',
        parseFormat,
      )
      .option('-i, --client-id <ID>', 'the client id', getClientId())
      .option('--no-clean', 'set the clean session flag to false', true)
      .option('-k, --keepalive <SEC>', 'send a ping every SEC seconds', parseNumber, 30)
      .option('-u, --username <USER>', 'the username', state.getConfig('username'))
      .option('-P, --password <PASS>', 'the password', state.getConfig('password'))
      .option(
        '-l, --protocol <PROTO>',
        'the protocol to use, mqtt, mqtts, ws, or wss',
        parseProtocol,
        state.getConfig('protocol'),
      )
      .option('--proxy <URL>', 'proxy URL: socks5://, http:// or https:// with optional username and password')
      .option('--proxy-ca <PATH>', 'path to the PEM CA file for an HTTPS proxy')
      .option('--path <PATH>', 'the path of websocket', '/mqtt')
      .option(
        '-wh, --ws-headers <WSHEADERS...>',
        'headers for WebSocket options (only works with MQTT over WebSocket connections, e.g. -wh "Authorization: Bearer token")',
        parseKeyValues,
      )
      .option('--key <PATH>', 'path to the key file')
      .option('--cert <PATH>', 'path to the cert file')
      .option('--ca <PATH>', 'path to the ca certificate')
      .option('--insecure', 'do not verify the server certificate')
      .option('--alpn <PROTO...>', 'set one or multiple ALPN (Application Layer Protocol Negotiation) protocols')
      .option(
        '-rp, --reconnect-period <MILLISECONDS>',
        'interval between two reconnections, disable auto reconnect by setting to 0',
        parseNumber,
        1000,
      )
      .option(
        '--maximum-reconnect-times <NUMBER>',
        'the maximum reconnect times',
        parseNumber,
        state.getConfig('maxReconnectTimes'),
      )
      // connect properties options of MQTT 5.0
      .option('-se, --session-expiry-interval <SECONDS>', 'the session expiry interval in seconds', parseNumber)
      .option('--rcv-max, --receive-maximum <NUMBER>', 'the receive maximum value', parseNumber)
      .option('--maximum-packet-size <NUMBER>', 'the maximum packet size the client is willing to accept', parseNumber)
      .option('--topic-alias-maximum <NUMBER>', 'the topic alias maximum value', parseNumber)
      .option('--req-response-info', 'request and display response information (MQTT 5.0)')
      .option('--no-req-problem-info', 'the client requests problem information from the server')
      .option(
        '-Cup, --conn-user-properties <USERPROPERTIES...>',
        'the connect user properties of MQTT 5.0 (e.g. -Cup "name: mqttx cli")',
        parseKeyValues,
      )
      // will message options
      .option('-Wt, --will-topic <TOPIC>', 'the will topic')
      .option('-Wm, --will-message <BODY>', 'the will message')
      .option('-Wq, --will-qos <0/1/2>', 'the will qos', parseQoSValue)
      .option('-Wr, --will-retain', 'send a will retained message')
      // will message properties options of MQTT 5.0
      .option('-Wd, --will-delay-interval <SECONDS>', 'the will delay interval in seconds', parseNumber)
      .option('-Wpf, --will-payload-format-indicator', 'will message is UTF-8 encoded character data or not')
      .option('-We, --will-message-expiry-interval <SECONDS>', 'lifetime of the will message in seconds', parseNumber)
      .option('-Wct, --will-content-type <CONTENTTYPE>', 'description of the will message’s content')
      .option('-Wrt, --will-response-topic <TOPIC>', 'topic name for a response message')
      .option('-Wcd, --will-correlation-data <DATA>', 'correlation data for the response message')
      .option('-Wup, --will-user-properties <USERPROPERTIES...>', 'the user properties of will message', parseKeyValues)
      .option(
        '-so, --save-options [PATH]',
        'save the parameters to the local configuration file, which supports json and yaml format, default path is ./mqttx-cli-options.json',
      )
      .option(
        '-lo, --load-options [PATH]',
        'load the parameters from the local configuration file, which supports json and yaml format, default path is ./mqttx-cli-options.json',
      )
      .option(
        '--file-read <PATH>',
        'read a file, one item per line with -b (pipe: --file-read /dev/stdin)',
        parseFileRead,
      )
      .option(
        '--split [CHARACTER]',
        'split the input message in a single file by a specified character, default is "\\n"',
      )
      .option(
        '-b, --batch',
        'send v1 batches with VBI lengths (MQTT 5.0 or 3.1.1). Retained items must fit in one batch',
      )
      .option(
        '--batch-max-items <NUMBER>',
        `maximum items per batch (1-${MAX_BATCH_ITEMS})`,
        parseNumber,
        DEFAULT_BATCH_LIMITS.maxItems,
      )
      .option(
        '--batch-max-bytes <SIZE>',
        `maximum batch payload bytes, including length prefixes (${MIN_BATCH_BYTES}-${MAX_BATCH_BYTES})`,
        parseNumber,
        DEFAULT_BATCH_LIMITS.maxBytes,
      )
      .option('--batch-negotiate', 'require batch-publish=v1 from the broker (MQTT 5.0)')
      .option(
        '-Pp, --protobuf-path <PATH>',
        'the path to the .proto file that defines the message format for Protocol Buffers (protobuf)',
      )
      .option(
        '-Pmn, --protobuf-message-name <NAME>',
        'the name of the protobuf message type (must exist in the .proto file)',
      )
      .option(
        '-Ap, --avsc-path <PATH>',
        'the path to the .avsc file that defines the avro schema for AVRO encoding',
        parseFileRead,
      )
      .option(
        '-S, --payload-size <SIZE>',
        'generate a random payload of specified size (e.g., 1KB, 512B, 2MB); ignored if -m, -s, -M, or --file-read is present',
      )
      .option('--debug', 'enable debug mode for MQTT.js', false)
      .option(
        '-am, --authentication-method <METHOD>',
        'authentication method for MQTT 5.0 enhanced authentication (SCRAM-SHA-1, SCRAM-SHA-256, SCRAM-SHA-512)',
        parseAuthenticationMethod,
      )
      .allowUnknownOption(false)
      .hook('preAction', (thisCommand) => {
        globalThis.command = thisCommand
      })
      .action((options) => (require('./lib/pub') as typeof pubModule).pub(options))

    this.program
      .command('sub')
      .description('Subscribes to one or more topics.')
      .option('-t, --topic <TOPIC...>', 'the message topic')
      .option('-q, --qos <0/1/2...>', 'the QoS of the message', parseQoS)
      // properties options of MQTT 5.0
      .option('-nl, --no_local [FLAG...]', 'the no local MQTT 5.0 flag', parseVariadicOfBooleanType)
      .option(
        '-rap, --retain-as-published [FLAG...]',
        'the retain as published MQTT 5.0 flag',
        parseVariadicOfBooleanType,
      )
      .option('-rh, --retain-handling <0/1/2...>', 'the retain handling MQTT 5.0', parseQoS)
      .option('-si, --subscription-identifier <NUMBER...>', 'the identifier of the subscription', parseNumber)
      .option(
        '-up, --user-properties <USERPROPERTIES...>',
        'the user properties of MQTT 5.0 (e.g. -up "name: mqttx cli")',
        parseKeyValues,
      )
      .option(
        '-f, --format <TYPE>',
        'format the message body, support base64, json, hex, binary, cbor and msgpack',
        parseFormat,
      )
      .option('-v, --verbose', 'turn on verbose mode to display incoming MQTT packets')
      .option(
        '--output-mode <default/clean>',
        'choose between the default and clean mode, which outputs the complete MQTT packet data, allowing users to pipe the output as they wish',
        parseOutputMode,
        'default',
      )
      // connect options
      .option('-V, --mqtt-version <5.0/3.1.1/3.1>', 'the MQTT version', parseMQTTVersion, 5)
      .option('-h, --hostname <HOST>', 'the broker host', state.getConfig('host'))
      .option('-p, --port <PORT>', 'the broker port', parseNumber, state.getConfig('port'))
      .option('-i, --client-id <ID>', 'the client id', getClientId())
      .option('--no-clean', 'set the clean session flag to false', true)

      .option('-u, --username <USER>', 'the username', state.getConfig('username'))
      .option('-P, --password <PASS>', 'the password', state.getConfig('password'))
      .option(
        '-l, --protocol <PROTO>',
        'the protocol to use, mqtt, mqtts, ws, or wss',
        parseProtocol,
        state.getConfig('protocol'),
      )
      .option('--proxy <URL>', 'proxy URL: socks5://, http:// or https:// with optional username and password')
      .option('--proxy-ca <PATH>', 'path to the PEM CA file for an HTTPS proxy')
      .option('--path <PATH>', 'the path of websocket', '/mqtt')
      .option(
        '-wh, --ws-headers <WSHEADERS...>',
        'headers for WebSocket options (only works with MQTT over WebSocket connections, e.g. -wh "Authorization: Bearer token")',
        parseKeyValues,
      )
      .option('--key <PATH>', 'path to the key file')
      .option('--cert <PATH>', 'path to the cert file')
      .option('--ca <PATH>', 'path to the ca certificate')
      .option('--insecure', 'do not verify the server certificate')
      .option('--alpn <PROTO...>', 'set one or multiple ALPN (Application Layer Protocol Negotiation) protocols')
      .option(
        '-rp, --reconnect-period <MILLISECONDS>',
        'interval between two reconnections, disable auto reconnect by setting to 0',
        parseNumber,
        1000,
      )
      .option(
        '--maximum-reconnect-times <NUMBER>',
        'the maximum reconnect times',
        parseNumber,
        state.getConfig('maxReconnectTimes'),
      )
      // connect properties options of MQTT 5.0
      .option('-se, --session-expiry-interval <SECONDS>', 'the session expiry interval in seconds', parseNumber)
      .option('--rcv-max, --receive-maximum <NUMBER>', 'the receive maximum value', parseNumber)
      .option('--maximum-packet-size <NUMBER>', 'the maximum packet size the client is willing to accept', parseNumber)
      .option('--topic-alias-maximum <NUMBER>', 'the topic alias maximum value', parseNumber)
      .option('--req-response-info', 'request and display response information (MQTT 5.0)')
      .option('--no-req-problem-info', 'the client requests problem information from the server')
      .option(
        '-Cup, --conn-user-properties <USERPROPERTIES...>',
        'the connect user properties of MQTT 5.0 (e.g. -Cup "name: mqttx cli")',
        parseKeyValues,
      )
      // will message options
      .option('-Wt, --will-topic <TOPIC>', 'the will topic')
      .option('-Wm, --will-message <BODY>', 'the will message')
      .option('-Wq, --will-qos <0/1/2>', 'the will qos', parseQoSValue)
      .option('-Wr, --will-retain', 'send a will retained message')
      // will message properties options of MQTT 5.0
      .option('-Wd, --will-delay-interval <SECONDS>', 'the will delay interval in seconds', parseNumber)
      .option('-Wpf, --will-payload-format-indicator', 'will message is UTF-8 encoded character data or not')
      .option('-We, --will-message-expiry-interval <SECONDS>', 'lifetime of the will message in seconds', parseNumber)
      .option('-Wct, --will-content-type <CONTENTTYPE>', 'description of the will message’s content')
      .option('-Wrt, --will-response-topic <TOPIC>', 'topic name for a response message')
      .option('-Wcd, --will-correlation-data <DATA>', 'correlation data for the response message')
      .option('-Wup, --will-user-properties <USERPROPERTIES...>', 'the user properties of will message', parseKeyValues)
      .option(
        '-so, --save-options [PATH]',
        'save the parameters to the local configuration file, which supports json and yaml format, default path is ./mqttx-cli-options.json',
      )
      .option(
        '-lo, --load-options [PATH]',
        'load the parameters from the local configuration file, which supports json and yaml format, default path is ./mqttx-cli-options.json',
      )
      // https://github.com/tj/commander.js/blob/master/examples/options-conflicts.js
      .addOption(
        new Option('--file-write <PATH>', 'append received messages to a specified file')
          .argParser(parseFileWrite)
          .conflicts('fileSave'),
      )
      .addOption(
        new Option('--file-save <PATH>', 'save each received message to a new file')
          .argParser(parseFileSave)
          .conflicts('fileWrite'),
      )
      .option('--delimiter [CHARACTER]', 'append a delimiter to the end of each message, default is "\\n"')
      .option('-b, --batch', 'decode v1 batches with VBI lengths')
      .option(
        '--batch-max-items <NUMBER>',
        `maximum items per batch (1-${MAX_BATCH_ITEMS})`,
        parseNumber,
        DEFAULT_BATCH_LIMITS.maxItems,
      )
      .option(
        '--batch-max-bytes <SIZE>',
        `maximum batch payload bytes, including length prefixes (${MIN_BATCH_BYTES}-${MAX_BATCH_BYTES})`,
        parseNumber,
        DEFAULT_BATCH_LIMITS.maxBytes,
      )
      .option(
        '-Pp, --protobuf-path <PATH>',
        'the path to the .proto file that defines the message format for Protocol Buffers (protobuf)',
      )
      .option(
        '-Pmn, --protobuf-message-name <NAME>',
        'the name of the protobuf message type (must exist in the .proto file)',
      )
      .option(
        '-Ap, --avsc-path <PATH>',
        'the path to the .avsc file that defines the avro schema for AVRO decoding',
        parseFileRead,
      )
      .option('--debug', 'enable debug mode for MQTT.js', false)
      .option(
        '-am, --authentication-method <METHOD>',
        'authentication method for MQTT 5.0 enhanced authentication (SCRAM-SHA-1, SCRAM-SHA-256, SCRAM-SHA-512)',
        parseAuthenticationMethod,
      )
      .allowUnknownOption(false)
      .hook('preAction', (thisCommand) => {
        globalThis.command = thisCommand
      })
      .action((options) => (require('./lib/sub') as typeof subModule).sub(options))

    const benchCmd = this.program.command('bench').description('MQTT Benchmark in performance testing.')

    benchCmd
      .command('conn')
      .description('Create a custom number of connections.')
      .option('-c, --count <NUMBER>', 'the number of connections', parseNumber, 1000)
      .option('-i, --interval <MILLISECONDS>', 'interval of connecting to the broker', parseNumber, 10)
      .option('-V, --mqtt-version <5.0/3.1.1/3.1>', 'the MQTT version', parseMQTTVersion, 5)
      .option('-h, --hostname <HOST>', 'the broker host', state.getConfig('host'))
      .option('-p, --port <PORT>', 'the broker port', parseNumber, state.getConfig('port'))
      .option('-I, --client-id <ID>', 'the client id, support %i (index) variable', getClientId())
      .option('--no-clean', 'set the clean session flag to false', true)
      .option('-k, --keepalive <SEC>', 'send a ping every SEC seconds', parseNumber, 30)
      .option('-u, --username <USER>', 'the username', state.getConfig('username'))
      .option('-P, --password <PASS>', 'the password', state.getConfig('password'))
      .option(
        '-l, --protocol <PROTO>',
        'the protocol to use, mqtt, mqtts, ws, or wss',
        parseProtocol,
        state.getConfig('protocol'),
      )
      .option('--proxy <URL>', 'proxy URL: socks5://, http:// or https:// with optional username and password')
      .option('--proxy-ca <PATH>', 'path to the PEM CA file for an HTTPS proxy')
      .option('--path <PATH>', 'the path of websocket', '/mqtt')
      .option(
        '-wh, --ws-headers <WSHEADERS...>',
        'headers for WebSocket options (only works with MQTT over WebSocket connections, e.g. -wh "Authorization: Bearer token")',
        parseKeyValues,
      )
      .option('--key <PATH>', 'path to the key file')
      .option('--cert <PATH>', 'path to the cert file')
      .option('--ca <PATH>', 'path to the ca certificate')
      .option('--insecure', 'do not verify the server certificate')
      .option('--alpn <PROTO...>', 'set one or multiple ALPN (Application Layer Protocol Negotiation) protocols')
      .option(
        '-rp, --reconnect-period <MILLISECONDS>',
        'interval between two reconnections, disable auto reconnect by setting to 0',
        parseNumber,
        1000,
      )
      .option(
        '--maximum-reconnect-times <NUMBER>',
        'the maximum reconnect times',
        parseNumber,
        state.getConfig('maxReconnectTimes'),
      )
      // properties options of MQTT 5.0
      .option('-se, --session-expiry-interval <SECONDS>', 'the session expiry interval in seconds', parseNumber)
      .option('--rcv-max, --receive-maximum <NUMBER>', 'the receive maximum value', parseNumber)
      .option('--maximum-packet-size <NUMBER>', 'the maximum packet size the client is willing to accept', parseNumber)
      .option('--topic-alias-maximum <NUMBER>', 'the topic alias maximum value', parseNumber)
      .option('--req-response-info', 'the client requests response information from the server')
      .option('--no-req-problem-info', 'the client requests problem information from the server')
      .option(
        '-up, --user-properties <USERPROPERTIES...>',
        'the user properties of MQTT 5.0 (e.g. -up "name: mqttx cli")',
        parseKeyValues,
      )
      // will message options
      .option('-Wt, --will-topic <TOPIC>', 'the will topic')
      .option('-Wm, --will-message <BODY>', 'the will message')
      .option('-Wq, --will-qos <0/1/2>', 'the will qos', parseQoSValue)
      .option('-Wr, --will-retain', 'send a will retained message')
      // will message properties options of MQTT 5.0
      .option('-Wd, --will-delay-interval <SECONDS>', 'the will delay interval in seconds', parseNumber)
      .option('-Wpf, --will-payload-format-indicator', 'will message is UTF-8 encoded character data or not')
      .option('-We, --will-message-expiry-interval <SECONDS>', 'lifetime of the will message in seconds', parseNumber)
      .option('-Wct, --will-content-type <CONTENTTYPE>', 'description of the will message’s content')
      .option('-Wrt, --will-response-topic <TOPIC>', 'topic name for a response message')
      .option('-Wcd, --will-correlation-data <DATA>', 'correlation data for the response message')
      .option('-Wup, --will-user-properties <USERPROPERTIES...>', 'the user properties of will message', parseKeyValues)
      .option(
        '-so, --save-options [PATH]',
        'save the parameters to the local configuration file, which supports json and yaml format, default path is ./mqttx-cli-options.json',
      )
      .option(
        '-lo, --load-options [PATH]',
        'load the parameters from the local configuration file, which supports json and yaml format, default path is ./mqttx-cli-options.json',
      )
      .option(
        '-am, --authentication-method <METHOD>',
        'authentication method for MQTT 5.0 enhanced authentication (SCRAM-SHA-1, SCRAM-SHA-256, SCRAM-SHA-512)',
        parseAuthenticationMethod,
      )
      .allowUnknownOption(false)
      .hook('preAction', (thisCommand) => {
        globalThis.command = thisCommand
      })
      .action((options) => (require('./lib/conn') as typeof connModule).benchConn(options))

    benchCmd
      .command('pub')
      .description('Publish a custom number of messages at a custom rate.')
      .option('-c, --count <NUMBER>', 'the number of connections', parseNumber, 1000)
      .option('-i, --interval <MILLISECONDS>', 'interval of connecting to the broker', parseNumber, 10)
      .option('-im, --message-interval <MILLISECONDS>', 'interval of publishing messages', parseNumber, 1000)
      .option(
        '--max-inflight <NUMBER>',
        `the maximum number of unacknowledged messages per connection (1-${MAX_INFLIGHT_LIMIT})`,
        parseNumber,
        DEFAULT_MAX_INFLIGHT,
      )
      .option(
        '-L, --limit <NUMBER>',
        'the maximum number of messages to publish. a value of 0 means no limit on the number of messages',
        parseNumber,
        0,
      )
      .option(
        '-t, --topic <TOPIC>',
        'the message topic, support %u (username), %c (client id), %i (index) variables',
        parsePubTopic,
      )
      .option('-m, --message <BODY>', 'the message body', DEFAULT_MQTT_PUB_MESSAGE)
      .option('-q, --qos <0/1/2>', 'the QoS of the message', parseQoSValue, 0)
      .option('-r, --retain', 'send a retained message')
      .option('-d, --dup', 'mark as duplicate flag')
      // properties options of MQTT 5.0
      .option('-pf, --payload-format-indicator', 'the payload format indicator of the publish message')
      .option('-e, --message-expiry-interval <NUMBER>', 'the lifetime of the publish message in seconds', parseNumber)
      .option(
        '-ta, --topic-alias <NUMBER>',
        'value that is used to identify the topic instead of using the topic name',
        parseNumber,
      )
      .option('-rt, --response-topic <TOPIC>', 'string which is used as the topic name for a response message')
      .option(
        '-cd, --correlation-data <DATA>',
        'used by the sender of the request message to identify which request the response message is for when it is received',
      )
      .option(
        '-up, --user-properties <USERPROPERTIES...>',
        'the user properties of MQTT 5.0 (e.g. -up "name: mqttx cli")',
        parseKeyValues,
      )
      .option('-si, --subscription-identifier <NUMBER>', 'the identifier of the subscription', parseNumber)
      .option('-ct, --content-type <TYPE>', 'a description of the content of the publish message')
      .option('-v, --verbose', 'print history published total and message rate')
      // connect options
      .option('-V, --mqtt-version <5.0/3.1.1/3.1>', 'the MQTT version', parseMQTTVersion, 5)
      .option('-h, --hostname <HOST>', 'the broker host', state.getConfig('host'))
      .option('-p, --port <PORT>', 'the broker port', parseNumber, state.getConfig('port'))
      .option('-I, --client-id <ID>', 'the client id, support %i (index) variable', getClientId())
      .option('--no-clean', 'set the clean session flag to false', true)
      .option('-k, --keepalive <SEC>', 'send a ping every SEC seconds', parseNumber, 30)
      .option('-u, --username <USER>', 'the username', state.getConfig('username'))
      .option('-P, --password <PASS>', 'the password', state.getConfig('password'))
      .option(
        '-l, --protocol <PROTO>',
        'the protocol to use, mqtt, mqtts, ws, or wss',
        parseProtocol,
        state.getConfig('protocol'),
      )
      .option('--proxy <URL>', 'proxy URL: socks5://, http:// or https:// with optional username and password')
      .option('--proxy-ca <PATH>', 'path to the PEM CA file for an HTTPS proxy')
      .option('--path <PATH>', 'the path of websocket', '/mqtt')
      .option(
        '-wh, --ws-headers <WSHEADERS...>',
        'headers for WebSocket options (only works with MQTT over WebSocket connections, e.g. -wh "Authorization: Bearer token")',
        parseKeyValues,
      )
      .option('--key <PATH>', 'path to the key file')
      .option('--cert <PATH>', 'path to the cert file')
      .option('--ca <PATH>', 'path to the ca certificate')
      .option('--insecure', 'do not verify the server certificate')
      .option('--alpn <PROTO...>', 'set one or multiple ALPN (Application Layer Protocol Negotiation) protocols')
      .option(
        '-rp, --reconnect-period <MILLISECONDS>',
        'interval between two reconnections, disable auto reconnect by setting to 0',
        parseNumber,
        1000,
      )
      .option(
        '--maximum-reconnect-times <NUMBER>',
        'the maximum reconnect times',
        parseNumber,
        state.getConfig('maxReconnectTimes'),
      )
      // connect properties options of MQTT 5.0
      .option('-se, --session-expiry-interval <SECONDS>', 'the session expiry interval in seconds', parseNumber)
      .option('--rcv-max, --receive-maximum <NUMBER>', 'the receive maximum value', parseNumber)
      .option('--maximum-packet-size <NUMBER>', 'the maximum packet size the client is willing to accept', parseNumber)
      .option('--topic-alias-maximum <NUMBER>', 'the topic alias maximum value', parseNumber)
      .option('--req-response-info', 'the client requests response information from the server')
      .option('--no-req-problem-info', 'the client requests problem information from the server')
      .option(
        '-Cup, --conn-user-properties <USERPROPERTIES...>',
        'the connect user properties of MQTT 5.0 (e.g. -up "name: mqttx cli")',
        parseKeyValues,
      )
      // will message options
      .option('-Wt, --will-topic <TOPIC>', 'the will topic')
      .option('-Wm, --will-message <BODY>', 'the will message')
      .option('-Wq, --will-qos <0/1/2>', 'the will qos', parseQoSValue)
      .option('-Wr, --will-retain', 'send a will retained message')
      // will message properties options of MQTT 5.0
      .option('-Wd, --will-delay-interval <SECONDS>', 'the will delay interval in seconds', parseNumber)
      .option('-Wpf, --will-payload-format-indicator', 'will message is UTF-8 encoded character data or not')
      .option('-We, --will-message-expiry-interval <SECONDS>', 'lifetime of the will message in seconds', parseNumber)
      .option('-Wct, --will-content-type <CONTENTTYPE>', 'description of the will message’s content')
      .option('-Wrt, --will-response-topic <TOPIC>', 'topic name for a response message')
      .option('-Wcd, --will-correlation-data <DATA>', 'correlation data for the response message')
      .option('-Wup, --will-user-properties <USERPROPERTIES...>', 'the user properties of will message', parseKeyValues)
      .option(
        '-so, --save-options [PATH]',
        'save the parameters to the local configuration file, which supports json and yaml format, default path is ./mqttx-cli-options.json',
      )
      .option(
        '-lo, --load-options [PATH]',
        'load the parameters from the local configuration file, which supports json and yaml format, default path is ./mqttx-cli-options.json',
      )
      .option('--file-read <PATH>', 'read the message body from the file', parseFileRead)
      .option(
        '--split [CHARACTER]',
        'split the input message in a single file by a specified character, default is "\\n"',
      )
      .option('-b, --batch', `send v1 batches of ${DEFAULT_BATCH_ITEMS} items by default (VBI lengths)`)
      .option(
        '-bi, --batch-items <NUMBER>',
        `items per batch (1-${MAX_BATCH_ITEMS}, requires -b, -L counts packets)`,
        parseNumber,
      )
      .option('--batch-negotiate', 'require batch-publish=v1 from the broker (MQTT 5.0)')
      .option(
        '-S, --payload-size <SIZE>',
        'generate a random payload of specified size (e.g., 1KB, 512B, 2MB); ignored if -m, -s, -M, or --file-read is present',
      )
      .option(
        '-am, --authentication-method <METHOD>',
        'authentication method for MQTT 5.0 enhanced authentication (SCRAM-SHA-1, SCRAM-SHA-256, SCRAM-SHA-512)',
        parseAuthenticationMethod,
      )
      .allowUnknownOption(false)
      .hook('preAction', (thisCommand) => {
        globalThis.command = thisCommand
      })
      .action((options) => (require('./lib/pub') as typeof pubModule).benchPub(options))

    benchCmd
      .command('sub')
      .description('Create a custom number of connections then subscribe to one or multiple topics.')
      .option('-c, --count <NUMBER>', 'the number of connections', parseNumber, 1000)
      .option('-i, --interval <MILLISECONDS>', 'interval of connecting to the broker', parseNumber, 10)
      .option(
        '-t, --topic <TOPIC...>',
        'the message topic, support %u (username), %c (client id), %i (index) variables',
      )
      .option('-q, --qos <0/1/2...>', 'the QoS of the message', parseQoS)
      // properties options of MQTT 5.0
      .option('-nl, --no_local [FLAG...]', 'the no local MQTT 5.0 flag', parseVariadicOfBooleanType)
      .option(
        '-rap, --retain-as-published [FLAG...]',
        'the retain as published MQTT 5.0 flag',
        parseVariadicOfBooleanType,
      )
      .option('-rh, --retain-handling <0/1/2...>', 'the retain handling MQTT 5.0', parseQoS)
      .option('-si, --subscription-identifier <NUMBER...>', 'the identifier of the subscription', parseNumber)
      .option(
        '-up, --user-properties <USERPROPERTIES...>',
        'the user properties of MQTT 5.0 (e.g. -up "name: mqttx cli")',
        parseKeyValues,
      )
      .option('-v, --verbose', 'print history received messages and rate')
      // connect options
      .option('-V, --mqtt-version <5.0/3.1.1/3.1>', 'the MQTT version', parseMQTTVersion, 5)
      .option('-h, --hostname <HOST>', 'the broker host', state.getConfig('host'))
      .option('-p, --port <PORT>', 'the broker port', parseNumber, state.getConfig('port'))
      .option('-I, --client-id <ID>', 'the client id, support %i (index) variable', getClientId())
      .option('--no-clean', 'set the clean session flag to false', true)

      .option('-u, --username <USER>', 'the username', state.getConfig('username'))
      .option('-P, --password <PASS>', 'the password', state.getConfig('password'))
      .option(
        '-l, --protocol <PROTO>',
        'the protocol to use, mqtt, mqtts, ws, or wss',
        parseProtocol,
        state.getConfig('protocol'),
      )
      .option('--proxy <URL>', 'proxy URL: socks5://, http:// or https:// with optional username and password')
      .option('--proxy-ca <PATH>', 'path to the PEM CA file for an HTTPS proxy')
      .option('--path <PATH>', 'the path of websocket', '/mqtt')
      .option(
        '-wh, --ws-headers <WSHEADERS...>',
        'headers for WebSocket options (only works with MQTT over WebSocket connections, e.g. -wh "Authorization: Bearer token")',
        parseKeyValues,
      )
      .option('--key <PATH>', 'path to the key file')
      .option('--cert <PATH>', 'path to the cert file')
      .option('--ca <PATH>', 'path to the ca certificate')
      .option('--insecure', 'do not verify the server certificate')
      .option('--alpn <PROTO...>', 'set one or multiple ALPN (Application Layer Protocol Negotiation) protocols')
      .option(
        '-rp, --reconnect-period <MILLISECONDS>',
        'interval between two reconnections, disable auto reconnect by setting to 0',
        parseNumber,
        1000,
      )
      .option(
        '--maximum-reconnect-times <NUMBER>',
        'the maximum reconnect times',
        parseNumber,
        state.getConfig('maxReconnectTimes'),
      )
      // connect properties options of MQTT 5.0
      .option('-se, --session-expiry-interval <SECONDS>', 'the session expiry interval in seconds', parseNumber)
      .option('--rcv-max, --receive-maximum <NUMBER>', 'the receive maximum value', parseNumber)
      .option('--maximum-packet-size <NUMBER>', 'the maximum packet size the client is willing to accept', parseNumber)
      .option('--topic-alias-maximum <NUMBER>', 'the topic alias maximum value', parseNumber)
      .option('--req-response-info', 'the client requests response information from the server')
      .option('--no-req-problem-info', 'the client requests problem information from the server')
      .option(
        '-Cup, --conn-user-properties <USERPROPERTIES...>',
        'the connect user properties of MQTT 5.0 (e.g. -up "name: mqttx cli")',
        parseKeyValues,
      )
      // will message options
      .option('-Wt, --will-topic <TOPIC>', 'the will topic')
      .option('-Wm, --will-message <BODY>', 'the will message')
      .option('-Wq, --will-qos <0/1/2>', 'the will qos', parseQoSValue)
      .option('-Wr, --will-retain', 'send a will retained message')
      // will message properties options of MQTT 5.0
      .option('-Wd, --will-delay-interval <SECONDS>', 'the will delay interval in seconds', parseNumber)
      .option('-Wpf, --will-payload-format-indicator', 'will message is UTF-8 encoded character data or not')
      .option('-We, --will-message-expiry-interval <SECONDS>', 'lifetime of the will message in seconds', parseNumber)
      .option('-Wct, --will-content-type <CONTENTTYPE>', 'description of the will message’s content')
      .option('-Wrt, --will-response-topic <TOPIC>', 'topic name for a response message')
      .option('-Wcd, --will-correlation-data <DATA>', 'correlation data for the response message')
      .option('-Wup, --will-user-properties <USERPROPERTIES...>', 'the user properties of will message', parseKeyValues)
      .option(
        '-so, --save-options [PATH]',
        'save the parameters to the local configuration file, which supports json and yaml format, default path is ./mqttx-cli-options.json',
      )
      .option(
        '-lo, --load-options [PATH]',
        'load the parameters from the local configuration file, which supports json and yaml format, default path is ./mqttx-cli-options.json',
      )
      .option('-b, --batch', 'count v1 batch items (VBI lengths) and failed packets')
      .option(
        '-am, --authentication-method <METHOD>',
        'authentication method for MQTT 5.0 enhanced authentication (SCRAM-SHA-1, SCRAM-SHA-256, SCRAM-SHA-512)',
        parseAuthenticationMethod,
      )
      .allowUnknownOption(false)
      .hook('preAction', (thisCommand) => {
        globalThis.command = thisCommand
      })
      .action((options) => (require('./lib/sub') as typeof subModule).benchSub(options))

    this.program
      .command('simulate')
      .description('Publish scenario-specific simulation messages at a custom rate and a number of connections.')
      .option('-sc, --scenario <SCENARIO>', 'the name of the built-in scenario to execute')
      .option('-f, --file <SCENARIO FILE PATH>', 'the path of the custom script file to simulate')
      .option('-c, --count <NUMBER>', 'the number of connections', parseNumber, 1000)
      .option('-i, --interval <MILLISECONDS>', 'interval of connecting to the broker', parseNumber, 10)
      .option('-im, --message-interval <MILLISECONDS>', 'interval of publishing messages', parseNumber, 1000)
      .option(
        '--max-inflight <NUMBER>',
        `the maximum number of unacknowledged messages per connection (1-${MAX_INFLIGHT_LIMIT})`,
        parseNumber,
        DEFAULT_MAX_INFLIGHT,
      )
      .option(
        '-L, --limit <NUMBER>',
        'the maximum number of messages to publish. a value of 0 means no limit on the number of messages',
        parseNumber,
        0,
      )
      .option(
        '-t, --topic <TOPIC>',
        'the message topic, support %u (username), %c (client id), %i (index), %sc (scenario) variables',
        parsePubTopic,
        'mqttx/simulate/%sc/%c',
      )
      .option('-q, --qos <0/1/2>', 'the QoS of the message', parseQoSValue, 0)
      .option('-r, --retain', 'send a retained message')
      .option('-d, --dup', 'mark as duplicate flag')
      // properties options of MQTT 5.0
      .option('-pf, --payload-format-indicator', 'the payload format indicator of the publish message')
      .option('-e, --message-expiry-interval <NUMBER>', 'the lifetime of the publish message in seconds', parseNumber)
      .option(
        '-ta, --topic-alias <NUMBER>',
        'value that is used to identify the topic instead of using the topic name',
        parseNumber,
      )
      .option('-rt, --response-topic <TOPIC>', 'string which is used as the topic name for a response message')
      .option(
        '-cd, --correlation-data <DATA>',
        'used by the sender of the request message to identify which request the response message is for when it is received',
      )
      .option(
        '-up, --user-properties <USERPROPERTIES...>',
        'the user properties of MQTT 5.0 (e.g. -up "name: mqttx cli")',
        parseKeyValues,
      )
      .option('-si, --subscription-identifier <NUMBER>', 'the identifier of the subscription', parseNumber)
      .option('-ct, --content-type <TYPE>', 'a description of the content of the publish message')
      .option('-v, --verbose', 'print history published total and message rate')
      // connect options
      .option('-V, --mqtt-version <5.0/3.1.1/3.1>', 'the MQTT version', parseMQTTVersion, 5)
      .option('-h, --hostname <HOST>', 'the broker host', state.getConfig('host'))
      .option('-p, --port <PORT>', 'the broker port', parseNumber, state.getConfig('port'))
      .option('-I, --client-id <ID>', 'the client id, support %i (index) variable', getClientId())
      .option('--no-clean', 'set the clean session flag to false', true)
      .option('-k, --keepalive <SEC>', 'send a ping every SEC seconds', parseNumber, 30)
      .option('-u, --username <USER>', 'the username', state.getConfig('username'))
      .option('-P, --password <PASS>', 'the password', state.getConfig('password'))
      .option(
        '-l, --protocol <PROTO>',
        'the protocol to use, mqtt, mqtts, ws, or wss',
        parseProtocol,
        state.getConfig('protocol'),
      )
      .option('--proxy <URL>', 'proxy URL: socks5://, http:// or https:// with optional username and password')
      .option('--proxy-ca <PATH>', 'path to the PEM CA file for an HTTPS proxy')
      .option('--path <PATH>', 'the path of websocket', '/mqtt')
      .option(
        '-wh, --ws-headers <WSHEADERS...>',
        'headers for WebSocket options (only works with MQTT over WebSocket connections, e.g. -wh "Authorization: Bearer token")',
        parseKeyValues,
      )
      .option('--key <PATH>', 'path to the key file')
      .option('--cert <PATH>', 'path to the cert file')
      .option('--ca <PATH>', 'path to the ca certificate')
      .option('--insecure', 'do not verify the server certificate')
      .option('--alpn <PROTO...>', 'set one or multiple ALPN (Application Layer Protocol Negotiation) protocols')
      .option(
        '-rp, --reconnect-period <MILLISECONDS>',
        'interval between two reconnections, disable auto reconnect by setting to 0',
        parseNumber,
        1000,
      )
      .option('--maximum-reconnect-times <NUMBER>', 'the maximum reconnect times', parseNumber, 10)
      // connect properties options of MQTT 5.0
      .option('-se, --session-expiry-interval <SECONDS>', 'the session expiry interval in seconds', parseNumber)
      .option('--rcv-max, --receive-maximum <NUMBER>', 'the receive maximum value', parseNumber)
      .option('--maximum-packet-size <NUMBER>', 'the maximum packet size the client is willing to accept', parseNumber)
      .option('--topic-alias-maximum <NUMBER>', 'the topic alias maximum value', parseNumber)
      .option('--req-response-info', 'the client requests response information from the server')
      .option('--no-req-problem-info', 'the client requests problem information from the server')
      .option(
        '-Cup, --conn-user-properties <USERPROPERTIES...>',
        'the connect user properties of MQTT 5.0 (e.g. -up "name: mqttx cli")',
        parseKeyValues,
      )
      // will message options
      .option('-Wt, --will-topic <TOPIC>', 'the will topic')
      .option('-Wm, --will-message <BODY>', 'the will message')
      .option('-Wq, --will-qos <0/1/2>', 'the will qos', parseQoSValue)
      .option('-Wr, --will-retain', 'send a will retained message')
      // will message properties options of MQTT 5.0
      .option('-Wd, --will-delay-interval <SECONDS>', 'the will delay interval in seconds', parseNumber)
      .option('-Wpf, --will-payload-format-indicator', 'will message is UTF-8 encoded character data or not')
      .option('-We, --will-message-expiry-interval <SECONDS>', 'lifetime of the will message in seconds', parseNumber)
      .option('-Wct, --will-content-type <CONTENTTYPE>', 'description of the will message’s content')
      .option('-Wrt, --will-response-topic <TOPIC>', 'topic name for a response message')
      .option('-Wcd, --will-correlation-data <DATA>', 'correlation data for the response message')
      .option('-Wup, --will-user-properties <USERPROPERTIES...>', 'the user properties of will message', parseKeyValues)
      .option(
        '-so, --save-options [PATH]',
        'save the parameters to the local configuration file, which supports json and yaml format, default path is ./mqttx-cli-options.json',
      )
      .option(
        '-lo, --load-options [PATH]',
        'load the parameters from the local configuration file, which supports json and yaml format, default path is ./mqttx-cli-options.json',
      )
      .option(
        '-am, --authentication-method <METHOD>',
        'authentication method for MQTT 5.0 enhanced authentication (SCRAM-SHA-1, SCRAM-SHA-256, SCRAM-SHA-512)',
        parseAuthenticationMethod,
      )
      .allowUnknownOption(false)
      .hook('preAction', (thisCommand) => {
        globalThis.command = thisCommand
      })
      .action((options) => (require('./lib/pub') as typeof pubModule).simulatePub(options))

    this.program
      .command('ls')
      .description('List information based on the provided options.')
      .option('-sc, --scenarios', 'List all built-in scenarios')
      .allowUnknownOption(false)
      .hook('preAction', (thisCommand) => {
        globalThis.command = thisCommand
      })
      .action((options) => (require('./lib/ls') as typeof lsModule).default(options))
  }
}

export default Commander
