import crypto from 'crypto'
import { z } from 'zod/v4'
import { tool, ToolSet } from 'ai'
import { pickCertificateFile, readCertificateFile, readCertificates } from '../certificateFile'

const DAY_MS = 24 * 60 * 60 * 1000

/** Whole days until the certificate expires; negative once it has expired */
export const certificateDaysLeft = (validTo: string | number | Date, now: number = Date.now()): number =>
  Math.floor((new Date(validTo).getTime() - now) / DAY_MS)

const describeCertificate = (cert: crypto.X509Certificate, now: number) => {
  const daysLeft = certificateDaysLeft(cert.validTo, now)
  return {
    validFrom: cert.validFrom,
    validTo: cert.validTo,
    expired: daysLeft < 0,
    daysLeft,
    isCA: cert.ca,
  }
}

const inspectSchema = z.strictObject({
  checkKey: z.boolean().optional().describe('Ask the user to also select the matching private key locally.'),
})

const readFile = async (pick: typeof pickCertificateFile, kind: 'cert' | 'key', signal?: AbortSignal) => {
  if (signal?.aborted) return
  try {
    const file = await pick(kind)
    if (!file || signal?.aborted) return
    return readCertificateFile(file)
  } catch {
    throw new Error('Could not read the selected file.')
  }
}

export const createCertificateTools = (pick = pickCertificateFile): ToolSet => ({
  inspect_certificate: tool({
    title: 'Inspect certificate',
    description:
      'Open a local file picker and check certificate validity, CA status and optionally a private key match. ' +
      'Only check results are returned. Do not ask for file paths.',
    inputSchema: inspectSchema,
    execute: async (input, { abortSignal }) => {
      const { checkKey } = inspectSchema.parse(input)
      const file = await readFile(pick, 'cert', abortSignal)
      if (!file) return { denied: true }
      const certs = readCertificates(file)
      const now = Date.now()
      const certificates = certs.map((cert) => describeCertificate(cert, now))
      if (!checkKey) return { certificates }

      const keyFile = await readFile(pick, 'key', abortSignal)
      if (!keyFile) return { denied: true }
      if (/ENCRYPTED PRIVATE KEY|Proc-Type: 4,ENCRYPTED/.test(keyFile.toString('utf8'))) {
        return { certificates, key: { encrypted: true } }
      }
      let key: crypto.KeyObject
      try {
        key = crypto.createPrivateKey(keyFile)
      } catch {
        throw new Error('Not a private key file')
      }
      return {
        certificates,
        key: {
          matchesCertificate: certs.some((cert) => cert.checkPrivateKey(key)),
        },
      }
    },
  }),
})
