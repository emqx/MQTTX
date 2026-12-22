import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { TLSSocket } from 'node:tls'
import { broker, run } from '../harness'

test('mqtts verifies the broker CA, presents a client certificate and negotiates ALPN', async (t) => {
  // Generate short-lived certificates so that no keys or expiry dates are checked in.
  const cwd = mkdtempSync(join(tmpdir(), 'mqttx-tls-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const openssl = (command: string) => execFileSync('openssl', command.split(' '), { cwd, stdio: 'pipe' })
  // Use a single CA extension set, independent of the runner's openssl.cnf.
  // LibreSSL on macOS and OpenSSL both produce portable PKCS#8 keys with RSA.
  writeFileSync(join(cwd, 'req.cnf'), '[req]\ndistinguished_name=dn\n[dn]\n[ca]\nbasicConstraints=critical,CA:TRUE\n')
  const req = 'req -config req.cnf -new -newkey rsa:2048 -sha256 -nodes'
  openssl(req + ' -x509 -days 1 -subj /CN=TestCA -keyout ca.key -out ca.pem -extensions ca')
  for (const name of ['server', 'client']) {
    const serial = name === 'server' ? 2 : 3
    writeFileSync(join(cwd, name + '.ext'), 'extendedKeyUsage=' + name + 'Auth\nsubjectAltName=IP:127.0.0.1\n')
    openssl(req + ` -subj /CN=${name} -keyout ${name}.key -out ${name}.csr`)
    openssl(
      `x509 -req -sha256 -in ${name}.csr -CA ca.pem -CAkey ca.key -set_serial ${serial} -days 1 -extfile ${name}.ext -out ${name}.pem`,
    )
  }
  const ca = join(cwd, 'ca.pem')
  const auth = ['--cert', join(cwd, 'client.pem'), '--key', join(cwd, 'client.key')]
  let protocol: string | false | null = null
  const { args, packets } = await broker(
    t,
    5,
    (p, peer) => {
      if (p.cmd === 'connect') {
        if (peer.socket instanceof TLSSocket && peer.socket.authorized) protocol = peer.socket.alpnProtocol
        peer.accept()
      }
      if (p.cmd === 'publish') peer.send({ cmd: 'puback', messageId: p.messageId })
    },
    {
      ca: readFileSync(ca),
      cert: readFileSync(join(cwd, 'server.pem')),
      key: readFileSync(join(cwd, 'server.key')),
      requestCert: true,
      rejectUnauthorized: true,
      ALPNProtocols: ['mqtt'],
    },
  )
  const pub = ['pub', ...args, '-t', 'shared/tls', '-q', '1', '-rp', '0', '-l', 'mqtts', '--alpn', 'mqtt']
  for (const partial of [auth, ['--ca', ca]]) {
    const cli = run(t, [...pub, ...partial])
    assert.equal((await cli.exit()).code, 1, cli.output())
    assert.equal(packets.length, 0, 'unexpected MQTT data after failed TLS authentication')
  }
  const cli = run(t, [...pub, ...auth, '--ca', ca])
  assert.equal((await cli.exit()).code, 0, cli.output())
  assert.equal(protocol, 'mqtt')
  assert.equal(packets.filter((p) => p.cmd === 'publish').length, 1)
})
