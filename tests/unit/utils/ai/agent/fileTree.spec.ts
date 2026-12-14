import { expect } from 'chai'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { strToU8, zipSync } from 'fflate'
import { buildFileTree, collectFolderPaths, readArchiveFile } from '@/utils/ai/agent/fileTree'

describe('agent fileTree', () => {
  it('builds a sorted tree with folders before files and collects folder paths', () => {
    const tree = buildFileTree([
      { path: 'README.md', size: 120 },
      { path: 'src/utils/mqtt.ts', size: 340 },
      { path: 'src/index.ts', size: 210 },
      { path: 'package.json', size: 90 },
    ])

    expect(tree.map((n) => `${n.type}:${n.name}`)).to.deep.equal(['folder:src', 'file:package.json', 'file:README.md'])
    expect(tree[0].children?.map((n) => `${n.type}:${n.name}`)).to.deep.equal(['folder:utils', 'file:index.ts'])
    expect(collectFolderPaths(tree)).to.deep.equal(['src', 'src/utils'])
  })

  it('reads text and detects binary entries inside a saved zip archive', async () => {
    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'mqttx-filetree-'))
    const zipPath = path.join(tmpDir, 'demo.zip')
    try {
      const bytes = zipSync({
        'demo/src/app.py': strToU8('print("mqtt")\n'),
        'demo/assets/icon.bin': new Uint8Array([0x00, 0x01, 0x02, 0x03]),
      })
      await fs.promises.writeFile(zipPath, Buffer.from(bytes))

      const textPreview = await readArchiveFile(zipPath, 'src/app.py')
      expect(textPreview).to.deep.equal({
        path: 'src/app.py',
        content: 'print("mqtt")\n',
        language: 'python',
        truncated: false,
        binary: false,
      })

      const binPreview = await readArchiveFile(zipPath, 'assets/icon.bin')
      expect(binPreview?.binary).to.equal(true)

      const missing = await readArchiveFile(zipPath, 'nope.txt')
      expect(missing).to.equal(null)
    } finally {
      await fs.promises.rm(tmpDir, { recursive: true, force: true })
    }
  })
})
