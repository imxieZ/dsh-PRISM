                                                  
                                                                        
                                                                   
import { defineTool } from '@deepseek-ai/dsh-tools'
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { mkdir, open, realpath, writeFile } from 'node:fs/promises'
import { dirname, posix, resolve } from 'node:path'
import { z } from 'zod'
import { remoteExperimentPreset, researchScope } from './tools/index.js'
import { parseMetrics } from './tools/artifacts.js'

                                        
                                                   
 

const absoluteRemotePath = z.string().refine(value => value.startsWith('/') && !value.includes('\0') && posix.normalize(value) === value)
export const Config = z.object({
  hostLabel: z.string().min(1).max(120),
  workspace: absoluteRemotePath,
  python: absoluteRemotePath,
  gpu: z.string().regex(/^GPU-[0-9a-f-]{36}$/i).optional(),
})
                                                                        
                                                                                                                      
                                                               
                                                                                             
                                                                                                                 
 

                                      
                                                    
 

export const inject = ['ssh', 'fs', 'subprocess', 'sandbox', 'agentPresets', 'subagents', 'workingDirectory', 'workspaceRegistry', 'sandboxPolicy']
export function apply(ctx         , config                        ) {
  const execution            = {
    ...config, ssh: ctx.ssh, fs: ctx.fs, subprocess: ctx.subprocess, sandbox: ctx.sandbox, sandboxPolicy: ctx.sandboxPolicy,
    async ensureRun(agent, signal) {
      await researchScope(ctx, { agent, signal }, 'experiment', remoteExperimentPreset)
      const cwd = sshRunDirectory(execution, agent.id)
      const target = await ctx.fs.resolve(cwd, { signal })
      if (ctx.fs.processPath(target) !== cwd) throw new Error('The SSH run directory resolved through a symlink')
      if ((await ctx.fs.stat(target, signal))?.type === 'directory') return cwd
      if (ctx.sandboxPolicy.resolve({ session: agent.session }).mode === 'read-only') throw new Error('Starting a remote experiment requires a writable permission preset')
      const policy = { mode: 'workspace-write', workspaceRoot: config.workspace }         
      const confined = await ctx.sandbox.confine(['/bin/mkdir', '-p', '-m', '700', '--', cwd], policy, signal)
      const handle = await ctx.subprocess.spawn({ argv: confined.argv, cwd: config.workspace, signal, stdio, graceMs: 500 })
      if ((await handle.done).exitCode !== 0) throw new Error('Could not create the SSH run directory')
      if (ctx.fs.processPath(await ctx.fs.resolve(cwd, { signal })) !== cwd) throw new Error('The SSH run directory resolved through a symlink')
      return cwd
    },
    async read(owner, path, signal, limit = artifactLimit) {
      const expected = posix.join(sshRunDirectory(execution, owner), checkedPath(path))
      const file = await ctx.fs.resolve(expected, { signal })
      if (ctx.fs.processPath(file) !== expected) throw new Error('The SSH artifact resolved through a symlink')
      const info = await ctx.fs.stat(file, signal)
      if (info?.type !== 'file' || (info.size ?? 0) > limit) throw new Error('SSH artifact is missing, is not a regular file, or exceeds its size limit')
      return ctx.fs.readBytes(file, signal, limit)
    },
    async publish(owner, path, signal, metrics) {
      return publishArtifact(owner, path, await execution.read(owner, path, signal, metrics ? 64 * 1024 : undefined), metrics)
    },
  }
  ctx.provide('prismSshExecution', execution)
  ctx.effect(async function* () {
    yield await ctx.agentPresets.register({
      id: remoteExperimentPreset,
      name: 'Prism Remote Experiment Agent',
      description: `Use native bash, read and write inside a dedicated experiment directory on ${config.hostLabel}.`,
      plugins: [
        { id: 'role', name: new URL('./role.js', import.meta.url).href, config: { role: 'experiment', remote: true } },
        { id: 'jobs', name: '@deepseek-ai/dsh-tool-jobs' },
        { id: 'subagent-control', name: '@deepseek-ai/dsh-tool-subagent-control', config: { interrupt: false } },
        {
          id: 'ssh-native-tools', name: '@deepseek-ai/cordis-plugin-group', group: true,
          isolate: { fs: true, subprocess: true, sandbox: true, shell: true, workingDirectory: true, sandboxPolicy: true },
          config: [
            { id: 'environment', name: new URL('./ssh-native.js', import.meta.url).href },
            { id: 'shell', name: '@deepseek-ai/dsh-bash-sandbox' },
            { id: 'fs-tools', name: '@deepseek-ai/dsh-tool-fs', config: { readImage: false, applyPatch: true } },
            { id: 'bash', name: '@deepseek-ai/dsh-tool-bash' },
          ],
        },
      ],
    })
  })
}

const paths = { type: 'array', items: { type: 'string' } }         
const outputLimit = 256 * 1024
const inputLimit = 512 * 1024
const artifactLimit = 16 * 1024 * 1024
const stdio = { stdin: 'ignore', stdout: { maxBytes: outputLimit }, stderr: { maxBytes: outputLimit } }         
const channels = ['stdout', 'stderr']         

export function sshRunDirectory(remote                              , owner        ) {
  if (!/^[0-9a-f-]{36}$/i.test(owner)) throw new Error('A remote experiment subagent ID is required')
  return posix.join(remote.workspace, `ssh-${owner}`)
}

function publishArtifact(owner        , path        , bytes            , metrics         ) {
  return {
    artifact: { path: `ssh-${owner}/${path}`, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), remote: true          },
    ...(metrics ? { metrics: parseMetrics(bytes) } : {}),
  }
}

function checkedPath(value        ) {
  if (value.length > 240 || !value.split('/').every(part => /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(part))) {
    throw new Error('Supply a relative file path with no hidden, parent or absolute components')
  }
  return value
}

async function readInput(workspace        , path        , signal             ) {
  const name = resolve(workspace, path)
  if (await realpath(name) !== name) throw new Error('Inputs must be ordinary Workspace files without symlinks')
  const file = await open(name, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size > inputLimit) throw new Error('Each input must be a regular text file at most 512 KiB')
    signal.throwIfAborted()
    const bytes = Buffer.alloc(inputLimit + 1)
    let bytesRead = 0
    while (bytesRead < bytes.length) {
      signal.throwIfAborted()
      const chunk = await file.read(bytes, bytesRead, bytes.length - bytesRead, bytesRead)
      if (chunk.bytesRead === 0) break
      bytesRead += chunk.bytesRead
    }
    if (bytesRead > inputLimit || bytes.subarray(0, bytesRead).includes(0)) throw new Error('Input is too large or binary')
    return { path, content: new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, bytesRead)) }
  } finally {
    await file.close()
  }
}

export function registerSshTool(ctx         ) {
  const remote = ctx.prismSshExecution
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'run_remote_python',
    description: `Run a Python script on ${remote.hostLabel} using the configured SSH workspace and Conda interpreter. Use only for requested remote work. Uploads the script and explicitly listed UTF-8 Workspace inputs, preserving relative paths. Returns a DSH Job ID and local output directory. Poll with job_output, then record_experiment with the returned artifact paths and run.log.`,
    parameters: {
      script: { type: 'string', required: true }, input_paths: paths, args: paths, artifact_paths: paths,
      timeout_seconds: { type: 'integer' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    async execute(args, exec) {
      const { workspace, agent } = await researchScope(ctx, exec, 'experiment')
      if (ctx.sandboxPolicy.resolve({ session: exec.agent .session }).mode === 'read-only') {
        throw new Error('Remote experiments require a writable Workspace permission preset')
      }
      const script = checkedPath(args.script)
      if (!script.endsWith('.py')) throw new Error('Supply a Python .py script')
      const supplied = args.input_paths ?? []
      const resultPaths = args.artifact_paths ?? []
      const argv           = args.args ?? []
      const timeout = args.timeout_seconds ?? 300
      if (supplied.length > 8 || resultPaths.length > 8 || argv.length > 24 ||
        argv.some(value => value.length > 1000 || value.includes('\0')) || timeout < 1 || timeout > 3600) {
        throw new Error('Limit is eight inputs, eight artifacts, 24 arguments and 3600 seconds')
      }
      const files = [...new Set        ([script, ...supplied.map(checkedPath)])]
      const targets = [...new Set        (resultPaths.map(checkedPath))]
      if (targets.some(path => path === 'run.log' || path.startsWith('run.log/') || files.includes(path))) {
        throw new Error('Artifact paths must be separate from inputs and the reserved run.log')
      }
      const inputs = await Promise.all(files.map(path => readInput(workspace.path, path, exec.signal)))
      const root = resolve(workspace.path, 'experiments')
      await mkdir(root, { recursive: true })
      if (await realpath(root) !== root) throw new Error('The experiments directory must be local to this Workspace')
      exec.signal.throwIfAborted()
      const directory = `ssh-${randomUUID()}`
      const local = resolve(root, directory)
      const relative = `experiments/${directory}`
      const cwd = posix.join(remote.workspace, directory)
      let process                              
      const output                    = channels.map(channel => ({
        channel,
        read: offset => process?.collected[channel]?.readFrom(offset) ?? { text: '', lossy: false, nextOffset: offset },
      }))
      const jobId = ctx.jobs.start({
        kind: 'prism-ssh', label: `SSH ${remote.hostLabel}: ${script}`, owner: agent,
        toolCall: { callId: exec.callId, rootCallId: exec.rootCallId }, output,
        run(job) {
          const controller = new AbortController()
          const deadline = AbortSignal.timeout(timeout * 1000)
          const signal = AbortSignal.any([controller.signal, deadline])
          const policy = { mode: 'workspace-write', workspaceRoot: cwd }         
          const spawn = async (command          , workdir        , workspaceRoot = cwd) => {
            const confined = await remote.sandbox.confine(command, { ...policy, workspaceRoot }, signal)
            return remote.subprocess.spawn({
              argv: confined.argv, cwd: workdir, signal, stdio, graceMs: 500,
              ...(remote.gpu ? { env: { CUDA_VISIBLE_DEVICES: remote.gpu } } : {}),
            })
          }
          const done = (async ()                      => {
            let result             = { status: 'completed' }
            let localCreated = false
            try {
              await mkdir(local)
              localCreated = true
              job.updateProgress(`Staging ${inputs.length} file(s) on ${remote.hostLabel}`)
              await remote.ssh.ready
              signal.throwIfAborted()
              const setup = await spawn(['/bin/mkdir', '-m', '700', '--', cwd], remote.workspace, remote.workspace)
              if ((await setup.done).exitCode !== 0) throw new Error('Could not create the remote run directory')
              const dirs = [...new Set(inputs.map(input => posix.dirname(input.path)))].filter(path => path !== '.')
              if (dirs.length > 0) {
                const nested = await spawn(['/bin/mkdir', '-p', '--', ...dirs], cwd)
                if ((await nested.done).exitCode !== 0) throw new Error('Could not create remote input directories')
              }
              for (const input of inputs) {
                const path = posix.join(cwd, input.path)
                const remoteFile = await remote.fs.resolve(path, { signal })
                if (remote.fs.processPath(remoteFile) !== path) throw new Error('Remote input path resolved outside the run directory')
                await remote.fs.writeText(remoteFile, input.content, { kind: 'createIfAbsent' }, signal, policy)
              }
              job.updateProgress(`Running Python on ${remote.hostLabel}`)
              process = await spawn([remote.python, '-E', '-B', '-u', '-s', script, ...argv], cwd)
              const ended = await process.done.finally(async () => {
                if (!await process .waitForExit(AbortSignal.timeout(12_000))) throw new Error('Remote process cleanup was unconfirmed')
              })
              signal.throwIfAborted()
              if (ended.exitCode !== 0) throw new Error(`Remote Python exited with code ${ended.exitCode ?? 'unknown'}`)
              job.updateProgress('Retrieving remote artifacts')
              const files = await Promise.all(targets.map(async path => {
                const expected = posix.join(cwd, path)
                const remoteFile = await remote.fs.resolve(expected, { signal })
                if (remote.fs.processPath(remoteFile) !== expected) throw new Error('Remote artifact path resolved through a symlink')
                if ((await remote.fs.stat(remoteFile, signal))?.type !== 'file') throw new Error(`Missing regular artifact: ${path}`)
                return { path, bytes: await remote.fs.readBytes(remoteFile, signal, artifactLimit) }
              }))
              signal.throwIfAborted()
              for (const file of files) {
                const path = resolve(local, file.path)
                await mkdir(dirname(path), { recursive: true })
                if (await realpath(dirname(path)) !== dirname(path)) throw new Error('Local artifact directory resolved through a symlink')
                await writeFile(path, file.bytes, { flag: 'wx', signal })
              }
            } catch (error) {
              const detail = deadline.aborted ? 'Remote experiment timed out' : String(error)
              result = { status: controller.signal.aborted ? 'killed' : 'failed', detail }
              job.append(detail + '\n', { channel: 'stderr' })
            }
            if (localCreated) {
              const log = channels.map(channel => {
                const stream = process?.collected[channel]?.readFrom(0)
                return `[${channel}]\n${stream?.lossy ? '[Output truncated]\n' : ''}${stream?.text ?? ''}`
              }).join('\n')
              try {
                if (await realpath(local) !== local) throw new Error('Local output directory resolved through a symlink')
                await writeFile(resolve(local, 'run.log'), `${log}\n[status] ${result.status} ${result.detail ?? ''}\n`, { flag: 'wx' })
              } catch (error) {
                return { status: 'failed', detail: `Could not publish remote log: ${String(error)}` }
              }
            }
            return result
          })()
          return { done, cancel: reason => controller.abort(reason) }
        },
      })
      return { job_id: jobId, output_dir: relative, artifact_paths: [`${relative}/run.log`, ...targets.map(path => `${relative}/${path}`)] }
    },
  })))
}
