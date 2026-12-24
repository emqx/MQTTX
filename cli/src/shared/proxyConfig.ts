import { X509Certificate } from 'crypto'
import { readFileSync } from 'fs'
import { isIP } from 'net'
import { domainToASCII } from 'url'

export type MqttProxyType = 'socks5' | 'http' | 'https'

export interface MqttProxyConfig {
  // Existing SOCKS5 records and backups have no type.
  type?: MqttProxyType
  host: string
  port: number
  username?: string
  encryptedPassword?: string
}

export function readProxyCa(path: string): Buffer {
  const ca = readFileSync(path)
  if (!ca.includes('-----BEGIN CERTIFICATE-----')) throw new Error('Expected a PEM certificate for the HTTPS proxy CA')
  new X509Certificate(ca)
  return ca
}

export function isValidProxyAddress(host: string, port: number): boolean {
  if (typeof host !== 'string' || !Number.isInteger(port) || port < 1 || port > 65535) return false
  if (isIP(host)) return true
  if (/[\s:/@?#\\%]/.test(host)) return false
  const domain = domainToASCII(host).replace(/\.$/, '')
  return (
    domain.length <= 253 && domain.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))
  )
}

export function isValidProxyType(type: unknown): boolean {
  return type === undefined || type === 'socks5' || type === 'http' || type === 'https'
}

export function validateProxy(
  proxy: MqttProxyConfig,
  password: string,
): 'proxyAddressError' | 'proxyAuthError' | 'httpProxyAuthError' | undefined {
  if (!isValidProxyType(proxy.type) || !isValidProxyAddress(proxy.host, proxy.port)) return 'proxyAddressError'
  const username = proxy.username || ''
  const incomplete = !!username !== !!(password || proxy.encryptedPassword)
  if (proxy.type === 'http' || proxy.type === 'https') {
    if (incomplete || username.includes(':')) return 'httpProxyAuthError'
  } else if (incomplete || Buffer.byteLength(username) > 255 || Buffer.byteLength(password) > 255) {
    return 'proxyAuthError'
  }
}
