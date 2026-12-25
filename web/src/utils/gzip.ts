import { Inflate } from 'pako'

export const GZIP_LIMIT_MIB = 10

export class GzipLimitError extends Error {}

// The browser zlib shim ignores maxOutputLength. Check each chunk before pako retains it.
class LimitedInflate extends Inflate {
  private bytes = 0

  onData(chunk: Uint8Array<ArrayBuffer>) {
    this.bytes += chunk.byteLength
    if (this.bytes > GZIP_LIMIT_MIB * 1024 * 1024) {
      throw new GzipLimitError()
    }
    super.onData(chunk)
  }
}

export const gunzipIfCompressed = (payload: Buffer): Buffer => {
  if (payload[0] !== 0x1f || payload[1] !== 0x8b) return payload

  const inflater = new LimitedInflate({ windowBits: 31 })
  if (!inflater.push(payload, true)) {
    throw new Error(inflater.msg)
  }
  return Buffer.from(inflater.result.buffer)
}
