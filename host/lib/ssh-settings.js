import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { access, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join, posix } from 'node:path'
import { z } from 'zod'

const remotePath = z.string().trim().min(2).max(1024)
  .refine(path => path.startsWith('/') && posix.normalize(path) === path && !/[\x00-\x1f\x7f]/.test(path), '需要规范的远端绝对路径')
export const serverFields = z.strictObject({
  host: z.string().trim().regex(/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,119}$/, '需要 OpenSSH 主机别名'),
  workspace: remotePath,
  python: remotePath,
  gpu: z.union([z.literal(''), z.string().regex(/^GPU-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i)]),
  helper: remotePath,
  helperHash: z.string().trim().regex(/^[a-f0-9]{64}$/i),
  node: z.union([z.literal(''), remotePath]),
})
                                          
const providerRoot = '@deepseek-ai'
const connectionId = 'prism-ssh-connection'
const sshExecutionModule = 'dsh-plugin-prism-auto-research/ssh-execution'
const legacySshExecutionModule = 'dsh-prism-research/ssh-execution'
const sshProbe = `set -eu
printf 'ssh\n'
work=$1 python=$2 gpu=$3 helper=$4 digest=$5 node=$6
cd -- "$work"
test "$(pwd -P)" = "$work"
probe=$(mktemp "$work/.prism-connection.XXXXXXXX")
rm -- "$probe"
printf 'workspace\n'
"$python" -I -B -c 'import sys; print("python " + sys.version.split()[0])'
test -r "$helper"
if [ -n "$node" ]; then
  "$node" --version >/dev/null
else
  test -x "$helper"
fi
actual=$("$python" -I -B -c 'import hashlib,sys; h=hashlib.sha256(); f=open(sys.argv[1],"rb"); [h.update(b) for b in iter(lambda:f.read(1048576), b"")]; print(h.hexdigest())' "$helper")
test "$actual" = "$digest"
printf 'helper\n'
if [ -n "$gpu" ]; then
  nvidia-smi -i "$gpu" --query-gpu=uuid --format=csv,noheader,nounits >/dev/null
  minor=$(awk -v gpu="$gpu" '
    FNR == 1 { uuid = "" }
    /^GPU UUID:/ { uuid = $3 }
    /^Device Minor:/ && tolower(uuid) == tolower(gpu) { print $3 }
  ' /proc/driver/nvidia/gpus/*/information)
  test -n "$minor"
  printf 'gpu %s\n' "$minor"
fi`

function locations() {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  const runtime = process.env.PRISM_DSH_SSH_RUNTIME
    || (process.execPath.endsWith('/prism-ssh-runtime/bin/node') ? dirname(dirname(process.execPath)) : join(home, 'prism-ssh-runtime'))
  return {
    runtime,
    managed: join(home, 'prism-ssh-managed.yml'),
    legacy: process.env.PRISM_DSH_SSH_PATCH || join(home, 'prism-ssh.yml'),
    override: !!process.env.PRISM_DSH_SSH_PATCH,
  }
}

function readOptional(path        ) {
  return readFile(path, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return null
    throw error
  })
}

function fieldsFromPatch(patch         )                {
  if (!Array.isArray(patch)) return null
  const rows = patch.flatMap(row => Array.isArray(row?.insert) ? row.insert : [])
    .find(row => row?.id === 'prism-ssh-remote')?.config
  if (!Array.isArray(rows)) return null
  const ssh = rows.find(row => row?.id === connectionId || row?.config?.helperHash)?.config
  const execution = rows.find(row => row?.name === sshExecutionModule || row?.name === legacySshExecutionModule)?.config
  if (!ssh || !execution) return null
  const parsed = serverFields.safeParse({
    host: ssh.host, workspace: execution.workspace, python: execution.python, gpu: execution.gpu ?? '',
    helper: ssh.helper, helperHash: ssh.helperHash, node: ssh.launch?.node ?? '',
  })
  return parsed.success ? parsed.data : null
}

function revisionOf(bytes               ) {
  return bytes === null ? null : createHash('sha256').update(bytes).digest('hex')
}

export async function loadServer() {
  const { managed, legacy, override, runtime } = locations()
  const saved = await readOptional(managed)
  const previous = saved === null ? await readOptional(legacy) : null
  const fields = saved !== null ? fieldsFromPatch(JSON.parse(saved))
    : previous === null ? null : fieldsFromPatch(createRequire(join(runtime, 'package.json'))('yaml').parse(previous))
  return { fields, revision: revisionOf(saved), override }
}

const quoted = (value        ) => "'" + value.replaceAll("'", "'\\''") + "'"
const checkIds = ['ssh', 'workspace', 'python', 'helper', 'gpu']         
export const connectionReport = z.object({
  checks: z.array(z.object({ id: z.enum(checkIds), value: z.string() })),
})

export async function testServer(fields        , signal             ) {
  const { host, workspace, python, gpu, helper, helperHash, node } = fields
  const command = 'sh -s -- ' + [workspace.replace(/\/$/, ''), python, gpu, helper, helperHash.toLowerCase(), node].map(quoted).join(' ')
  const { stdout } = await new Promise                    ((resolve, reject) => {
    const child = execFile('/usr/bin/ssh', [
      '-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ForwardAgent=no',
      '-o', 'ForwardX11=no', '-o', 'ClearAllForwardings=yes', '-o', 'PermitLocalCommand=no',
      '-o', 'ControlMaster=no', '-o', 'ControlPath=none', '-o', 'ConnectTimeout=8', '--', host, command,
    ], { signal, timeout: 16_000, maxBuffer: 16_384 }, (error, stdout, stderr) => {
      if (!error) return resolve({ stdout })
      const failed = checkIds.find(id => !stdout.split('\n').some(line => line === id || line.startsWith(id + ' ')))
      const detail = stderr.trim().slice(0, 400)
      reject(new Error((failed ? '检查失败 [' + failed + ']' : 'SSH 测试失败') + (detail ? ' · ' + detail : '')))
    })
    child.stdin?.on('error', () => {})
    child.stdin?.end(sshProbe)
  })
  signal.throwIfAborted()
  const checks = checkIds.flatMap(id => {
    const line = stdout.split('\n').find(line => line === id || line.startsWith(id + ' '))
    return line ? [{ id, value: line.slice(id.length).trim() }] : []
  })
  const deviceMinor = gpu ? Number(checks.find(check => check.id === 'gpu')?.value ?? NaN) : undefined
  if (checks.length !== (gpu ? 5 : 4) ||
    (gpu && (!Number.isSafeInteger(deviceMinor) || deviceMinor  < 0 || !checks.find(check => check.id === 'gpu')?.value))) {
    throw new Error('服务器没有返回完整的连接检查结果')
  }
  return { checks, deviceMinor }
}

function settingsPatch(fields        , runtime        , deviceMinor                    ) {
  const { host, python, gpu, helper, helperHash, node } = fields
  const workspace = fields.workspace.replace(/\/$/, '')
  const provider = (name        ) => join(runtime, 'node_modules', providerRoot, name, 'lib', 'index.js')
  const supplied = [
    { id: connectionId, name: provider('dsh-ssh'), config: {
      host, workspace, helper, helperHash: helperHash.toLowerCase(), launch: node ? { kind: 'node-script', node } : { kind: 'executable' },
      requestTimeoutMs: 20_000, leaseMs: 30_000,
    } },
    { id: 'prism-ssh-provider-filesystem', name: provider('dsh-fs-ssh') },
    { id: 'prism-ssh-provider-subprocess', name: provider('dsh-subprocess-ssh') },
    { id: 'prism-ssh-provider-sandbox', name: gpu ? join(runtime, 'gpu-sandbox.mjs') : provider('dsh-sandbox-ssh'),
      ...(gpu ? { config: { deviceMinor } } : {}) },
  ]
  return {
    modules: supplied.map(row => row.name),
    patch: [{ insert: [{
      id: 'prism-ssh-remote', name: '@deepseek-ai/cordis-plugin-group', group: true,
      isolate: { ssh: true, fs: true, subprocess: true, sandbox: true },
      config: [...supplied, {
        id: 'prism-ssh-execution', name: sshExecutionModule,
        config: { hostLabel: host, workspace, python, ...(gpu ? { gpu } : {}) },
      }],
    }] }],
  }
}

let pendingSave = Promise.resolve()
export async function saveServer(fields        , revision               , signal             ) {
  const { runtime, managed } = locations()
  const report = await testServer(fields, signal)
  const { patch, modules } = settingsPatch(fields, runtime, report.deviceMinor)
  await Promise.all(modules.map(path => access(path))).catch(() => {
    throw new Error('找不到本机 Prism SSH 运行时或 GPU 沙箱组件，请先完成 SSH 运行时安装。')
  })
  const save = pendingSave.then(async () => {
    if (revision !== revisionOf(await readOptional(managed))) throw new Error('配置已在其他窗口更新，请重新打开页面。')
    const staged = managed + '.' + randomUUID()
    const bytes = JSON.stringify(patch, null, 2) + '\n'
    try {
      await writeFile(staged, bytes, { mode: 0o600, flag: 'wx', signal })
      signal.throwIfAborted()
      await rename(staged, managed)
      return revisionOf(bytes) 
    } finally {
      await rm(staged, { force: true })
    }
  })
  pendingSave = save.then(() => {}, () => {})
  return { revision: await save, checks: report.checks }
}
