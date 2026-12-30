// The small synchronous host API available to trusted scenario modules.
;(() => {
  const log = (...args) => __log(args.map(String).join(' '))
  globalThis.console = { log, info: log, warn: log, error: log, debug: log }

  class Buffer extends Uint8Array {
    static from(value, encodingOrOffset, length) {
      if (typeof value === 'string') return new Buffer(__bytes(value, encodingOrOffset || 'utf8'))
      if (
        value instanceof ArrayBuffer ||
        (typeof SharedArrayBuffer !== 'undefined' && value instanceof SharedArrayBuffer)
      ) {
        return new Buffer(value, encodingOrOffset, length)
      }
      return new Buffer(value)
    }
    static alloc(size, fill = 0) {
      return new Buffer(size).fill(fill)
    }
    static isBuffer(value) {
      return value instanceof Buffer
    }
    toString(encoding = 'utf8', start = 0, end = this.length) {
      // Buffer clamps negative offsets to zero. TypedArray.subarray counts backwards.
      return __text(this.subarray(Math.max(0, start), Math.max(0, end)), encoding)
    }
  }
  globalThis.Buffer = Buffer
  globalThis.TextEncoder = class {
    encode(text = '') {
      return __bytes(String(text), 'utf8')
    }
  }
  globalThis.TextDecoder = class {
    decode(bytes) {
      return __text(new Uint8Array(bytes), 'utf8')
    }
  }

  const path = {
    sep: __sep,
    dirname: (file) => __path('dirname', [file]),
    basename: (file, suffix) => {
      const base = __path('basename', [file])
      return suffix && base.endsWith(suffix) ? base.slice(0, -suffix.length) : base
    },
    extname: (file) => __path('extname', [file]),
    isAbsolute: (file) => __path('absolute', [file]) === 'true',
    join: (...parts) => __path('join', parts),
    normalize: (file) => __path('join', [file]),
    resolve: (...parts) => __path('resolve', parts),
  }
  const fs = {
    existsSync: (file) => __exists(file),
    readFileSync(file, options) {
      const bytes = __read(file)
      const encoding = typeof options === 'string' ? options : options?.encoding
      return encoding ? __text(bytes, encoding) : Buffer.from(bytes)
    },
  }
  const modules = { 'node:fs': fs, 'node:path': path, 'node:buffer': { Buffer } }
  const cache = new Map()
  const compiled = new Map()
  function compile(text) {
    return new Function('exports', 'require', 'module', '__filename', '__dirname', text.replace(/^#!.*/, ''))
  }
  globalThis.__compileCommonJS = (name, source) => {
    try {
      compiled.set(name, compile(source))
      return true
    } catch (e) {
      if (e instanceof SyntaxError) return false
      throw e
    }
  }
  function requireFile(name) {
    if (Object.hasOwn(modules, name)) return modules[name]
    if (cache.has(name)) return cache.get(name).exports
    const module = { exports: {} }
    cache.set(name, module)
    try {
      const read = () => __text(__read(name), 'utf8').replace(/^\uFEFF/, '')
      if (name.endsWith('.json')) {
        module.exports = JSON.parse(read())
      } else {
        const require = (request) => requireFile(__resolve(name, request))
        const load = compiled.get(name) ?? compile(read())
        compiled.delete(name)
        load.call(module.exports, module.exports, require, module, name, path.dirname(name))
      }
      return module.exports
    } catch (error) {
      cache.delete(name)
      throw new Error(name + ': ' + error)
    }
  }
  globalThis.__requireFile = requireFile

  // Object.freeze alone does not make a Map, a Set or a getter immutable.
  // Check data descriptors without evaluating getters and allow repeated references.
  function freezeData(value, name, visiting = new Set(), done = new Set()) {
    if (value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value))
      return value
    const invalid = () => new TypeError(name + ' must contain only JSON data')
    if (typeof value !== 'object' || visiting.has(value)) throw invalid()
    if (done.has(value)) return value
    const array = Array.isArray(value)
    const proto = Object.getPrototypeOf(value)
    if (array ? proto !== Array.prototype : proto !== Object.prototype && proto !== null) throw invalid()
    visiting.add(value)
    const keys = Reflect.ownKeys(value)
    if (array && keys.length !== value.length + 1) throw invalid()
    for (const [index, key] of keys.entries()) {
      if (array && key === 'length') continue
      if (array && key !== String(index)) throw invalid()
      const desc = Object.getOwnPropertyDescriptor(value, key)
      if (typeof key !== 'string' || !desc.enumerable || !Object.hasOwn(desc, 'value')) throw invalid()
      freezeData(desc.value, name, visiting, done)
    }
    visiting.delete(value)
    done.add(value)
    Object.freeze(value)
    return value
  }
  function object(value, name) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      throw new TypeError(name + ' must be an object')
    }
    return value
  }

  function normalize(frame) {
    object(frame, 'Each result')
    if (!Object.hasOwn(frame, 'message')) throw new TypeError('Missing message in generator result')
    const { message } = frame
    if (Object.hasOwn(frame, 'binary')) throw new TypeError('Use Uint8Array for a binary message')
    // JSON.stringify turns non-finite numbers into null, which Rust would
    // otherwise treat as an absent override. Check before serializing.
    for (const key of ['topic', 'qos', 'retain']) checkOverride(key, frame[key])
    if (frame.properties !== undefined) {
      const props = object(frame.properties, 'properties')
      for (const key of Object.keys(props)) checkOverride(key, props[key])
    }
    if (message instanceof Uint8Array) {
      return { ...frame, message: __text(message, 'base64'), binary: true }
    }
    if (ArrayBuffer.isView(message) || message instanceof ArrayBuffer) {
      throw new TypeError('Use Uint8Array for a binary message')
    }
    if (typeof message !== 'string' && (message === null || typeof message !== 'object')) {
      throw new TypeError('Expected message to be a string, object, array or Uint8Array')
    }
    return frame
  }

  function checkOverride(key, value) {
    if (value === null || (typeof value === 'number' && !Number.isFinite(value))) {
      throw new TypeError('Invalid ' + key + ' in generator result')
    }
  }

  globalThis.__scenario = (namespace, filename, config) => {
    const scenario = typeof namespace.generator === 'function' ? namespace : namespace.default
    if (typeof scenario?.generator !== 'function') throw new TypeError('Expected an exported generator(faker, options)')
    const name = scenario.name || path.basename(filename, path.extname(filename))
    const defaults = freezeData(object(scenario.defaults ?? {}, 'defaults'), 'defaults')
    const description = scenario.description ?? ''
    const { params, ...common } = JSON.parse(config)
    common.scenario = name
    common.params = freezeData({ ...defaults, ...params }, 'params')
    common.shared = freezeData(scenario.shared === undefined ? {} : scenario.shared, 'shared')
    const states = new Map()
    // Rust supplies a fresh seed from the device stream for every sample.
    // A single Faker and locale can then serve thousands of independent devices.
    const faker = createFaker({
      next: __random,
      seed: (n) => __seed((Array.isArray(n) ? n.reduce((v, i) => Math.imul(31, v) + i, 0) : n) >>> 0),
    })
    const float = faker.number.float.bind(faker.number)
    faker.number.float = (options) => {
      if (
        options?.precision !== undefined &&
        options.multipleOf === undefined &&
        options.fractionDigits === undefined
      ) {
        const { precision, ...rest } = options
        return float({ ...rest, multipleOf: precision })
      }
      return float(options)
    }
    return {
      description: JSON.stringify({ name, defaults, description }),
      sample(context, seed) {
        const device = JSON.parse(context)
        if (!states.has(device.clientId)) states.set(device.clientId, {})
        const state = states.get(device.clientId)
        __seed(seed)
        faker.setDefaultRefDate(new Date(device.now))
        const result = scenario.generator(faker, { ...common, ...device, state })
        if (result?.then) throw new TypeError('generator must be synchronous')
        const frames = result === null ? [] : Array.isArray(result) ? result : [result]
        if (frames.length > 1024) throw new RangeError('Too many messages in one sample (maximum 1024)')
        return JSON.stringify(frames.map(normalize))
      },
    }
  }
})()
