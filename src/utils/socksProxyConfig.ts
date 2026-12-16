import { isIP } from 'net'
import { domainToASCII } from 'url'

export function isValidProxyAddress(host: string, port: number): boolean {
  if (typeof host !== 'string' || !Number.isInteger(port) || port < 1 || port > 65535) return false
  if (isIP(host)) return true
  if (/[\s:/@?#\\%]/.test(host)) return false
  const domain = domainToASCII(host).replace(/\.$/, '')
  return (
    domain.length <= 253 && domain.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))
  )
}

export function validateSocksProxy(
  proxy: SocksProxyConfig,
  password: string,
): 'proxyAddressError' | 'proxyAuthError' | undefined {
  if (!isValidProxyAddress(proxy.host, proxy.port)) return 'proxyAddressError'
  const username = proxy.username || ''
  if (
    !!username !== !!(password || proxy.encryptedPassword) ||
    Buffer.byteLength(username) > 255 ||
    Buffer.byteLength(password) > 255
  ) {
    return 'proxyAuthError'
  }
}
