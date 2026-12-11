import fs from 'fs'
import { strFromU8, unzipSync } from 'fflate'
import { languageFromFilename } from './markdown'

export interface FlatFileEntry {
  path: string
  size: number
}

export interface FileTreeNode {
  name: string
  path: string
  type: 'folder' | 'file'
  size?: number
  children?: FileTreeNode[]
}

export interface ArchiveFilePreview {
  path: string
  content: string
  language: string
  truncated: boolean
  binary: boolean
}

const MAX_PREVIEW_BYTES = 128 * 1024

/** Builds a sorted hierarchical tree from flat POSIX file paths */
export const buildFileTree = (files: FlatFileEntry[]): FileTreeNode[] => {
  const root: FileTreeNode[] = []

  const ensureFolder = (nodes: FileTreeNode[], name: string, folderPath: string): FileTreeNode => {
    let existing = nodes.find((node) => node.type === 'folder' && node.name === name)
    if (!existing) {
      existing = { name, path: folderPath, type: 'folder', children: [] }
      nodes.push(existing)
    }
    return existing
  }

  for (const file of files) {
    const normalized = file.path.replace(/^\/+|\/+$/g, '')
    if (!normalized) continue
    const segments = normalized.split('/')
    let current = root
    let prefix = ''
    for (let i = 0; i < segments.length; i += 1) {
      const seg = segments[i]
      prefix = prefix ? `${prefix}/${seg}` : seg
      if (i === segments.length - 1) {
        current.push({
          name: seg,
          path: normalized,
          type: 'file',
          size: file.size,
        })
      } else {
        const folder = ensureFolder(current, seg, prefix)
        current = folder.children as FileTreeNode[]
      }
    }
  }

  const sortNodes = (nodes: FileTreeNode[]): FileTreeNode[] => {
    nodes.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'folder' ? -1 : 1
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
    })
    for (const node of nodes) {
      if (node.children) sortNodes(node.children)
    }
    return nodes
  }

  return sortNodes(root)
}

/** Returns all folder paths in a tree, useful for default-expanded states */
export const collectFolderPaths = (nodes: FileTreeNode[]): string[] => {
  const paths: string[] = []
  const walk = (items: FileTreeNode[]) => {
    for (const item of items) {
      if (item.type === 'folder') {
        paths.push(item.path)
        if (item.children) walk(item.children)
      }
    }
  }
  walk(nodes)
  return paths
}

/** Checks whether a byte slice looks like binary data (contains NUL bytes) */
const looksBinary = (bytes: Uint8Array): boolean => {
  const limit = Math.min(bytes.length, 4096)
  for (let i = 0; i < limit; i += 1) {
    if (bytes[i] === 0) return true
  }
  return false
}

/**
 * Extracts and decodes a single file from a saved archive ZIP for inline code preview.
 * Matches both `<archiveName>/<filePath>` and `<filePath>` entries inside the ZIP.
 */
export const readArchiveFile = async (
  archivePath: string,
  relativeFilePath: string,
): Promise<ArchiveFilePreview | null> => {
  const normalizedTarget = relativeFilePath.replace(/^\/+/, '')
  let buffer: Buffer
  try {
    buffer = await fs.promises.readFile(archivePath)
  } catch {
    return null
  }

  let entries: Record<string, Uint8Array>
  try {
    entries = unzipSync(new Uint8Array(buffer))
  } catch {
    return null
  }

  const matchedKey = Object.keys(entries).find((entryPath) => {
    if (entryPath === normalizedTarget) return true
    const slashIdx = entryPath.indexOf('/')
    return slashIdx !== -1 && entryPath.slice(slashIdx + 1) === normalizedTarget
  })

  if (!matchedKey) return null
  const raw = entries[matchedKey]
  if (looksBinary(raw)) {
    return {
      path: normalizedTarget,
      content: '',
      language: 'text',
      truncated: false,
      binary: true,
    }
  }

  const truncated = raw.byteLength > MAX_PREVIEW_BYTES
  const slice = truncated ? raw.subarray(0, MAX_PREVIEW_BYTES) : raw
  return {
    path: normalizedTarget,
    content: strFromU8(slice),
    language: languageFromFilename(normalizedTarget),
    truncated,
    binary: false,
  }
}
