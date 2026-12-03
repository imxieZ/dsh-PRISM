import { createHash } from 'node:crypto'
import { open, realpath, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'

export function containedBy(root        , path        ) {
  const local = relative(root, path)
  return local !== '..' && !local.startsWith('..' + sep) && !isAbsolute(local)
}

export function parseMetrics(bytes            ) {
  const parsed = JSON.parse(Buffer.from(bytes).toString('utf8'))
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !Object.keys(parsed).length ||
    Object.values(parsed).some(value => !Number.isFinite(value))) {
    throw new Error('Metrics must be a nonempty JSON object of finite numbers')
  }
  return parsed                          
}

export async function readArtifact(workspace        , path        , signal             , metrics = false) {
  if (isAbsolute(path) || !path.startsWith('experiments/')) throw new Error('Use a path under experiments/')
  const expectedRoot = resolve(workspace, 'experiments')
  const root = await realpath(expectedRoot)
  if (root !== expectedRoot) throw new Error('The experiments directory must be local to this Workspace')
  const file = await realpath(resolve(workspace, path))
  if (!containedBy(root, file) || !(await stat(file)).isFile()) throw new Error('Artifact must be a regular file under experiments/')
  const handle = await open(file, 'r')
  try {
    const info = await handle.stat()
    const limit = metrics ? 64 * 1024 : 16 * 1024 * 1024
    if (!info.isFile() || info.size > limit) throw new Error('Artifact exceeds its byte limit or is not a regular file')
    const hash = createHash('sha256')
    let size = 0
    const parts           = []
    for await (const block of handle.createReadStream({ autoClose: false, signal })) {
      size += block.length
      if (size > limit) throw new Error('Artifact exceeds its byte limit')
      hash.update(block)
      if (metrics) parts.push(block)
    }
    const artifact = { path: relative(workspace, file), size, sha256: hash.digest('hex') }
    if (!metrics) return { artifact }
    return { artifact, metrics: parseMetrics(Buffer.concat(parts)) }
  } finally {
    await handle.close()
  }
}
