import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { dialog } from '@electron/remote'
import store from '@/store'
import connections from '@/lang/connections'

/** Only a local file picker can supply paths for MQTTX Agent certificate operations. */
export const pickCertificateFile = async (kind: 'ca' | 'cert' | 'key'): Promise<string | undefined> => {
  const labels = connections[kind]
  const title = labels[store.getters.currentLang as Language] || labels.en
  const { canceled, filePaths } = await dialog.showOpenDialog({
    title,
    properties: ['openFile'],
    filters: [{ name: title, extensions: kind === 'key' ? ['key', 'pem', 'der'] : ['crt', 'cer', 'pem', 'der'] }],
  })
  return canceled ? undefined : filePaths[0]
}

export const readCertificateFile = (file: string): Buffer => {
  if (!path.isAbsolute(file) || !fs.statSync(file).isFile()) throw new Error('Invalid certificate or key file')
  return fs.readFileSync(file)
}

const PEM_CERTIFICATE = /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g

export const readCertificates = (data: Buffer): crypto.X509Certificate[] => {
  const text = data.toString('utf8')
  const blocks = text.includes('-----BEGIN CERTIFICATE-----') ? text.match(PEM_CERTIFICATE) : null
  const inputs: Array<string | Buffer> = blocks && blocks.length ? blocks : [data]
  return inputs.map((input) => {
    try {
      return new crypto.X509Certificate(input)
    } catch {
      // Never forward the parser error: it can contain certificate bytes
      throw new Error('Not a certificate file')
    }
  })
}
