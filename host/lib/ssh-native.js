                                                  
import { posix } from 'node:path'
import { sshRunDirectory } from './ssh-execution.js'

export const inject = ['prismSshExecution', 'systemPrompt']

export function apply(ctx         ) {
  const remote = ctx.prismSshExecution
  ctx.provide('fs', remote.fs)
  ctx.provide('sandbox', remote.sandbox)
  ctx.provide('subprocess', {
    spawn: (spec                                               ) => remote.subprocess.spawn({
      ...spec,
      ...(remote.gpu ? { env: { ...spec.env, CUDA_VISIBLE_DEVICES: remote.gpu } } : {}),
    }),
  }                         )
  ctx.provide('workingDirectory', {
    ensure: remote.ensureRun,
  }                               )
  ctx.provide('sandboxPolicy', {
    defaultMode: 'workspace-write',
    resolve(request                                                    ) {
      if (!request?.session) return { mode: 'read-only', workspaceRoot: remote.workspace }
      const inherited = remote.sandboxPolicy.resolve({ session: request.session })
      return {
        mode: inherited.mode === 'read-only' ? 'read-only' : 'workspace-write',
        workspaceRoot: sshRunDirectory(remote, request.session.id),
        sessionId: request.session.id,
      }
    },
  }                            )

  ctx.systemPrompt.context({
    name: 'prism:ssh-run-directory',
    order: ctx.systemPrompt.getContextOrder('WORKING_DIRECTORY'),
    interpolate: false,
    text: ({ agent }) => agent ? [
      `Experimental tools use SSH host ${remote.hostLabel}.`,
      `Their current directory is ${sshRunDirectory(remote, agent.id)}.`,
      `Use ${remote.python} for Python. Use relative paths for experimental files.`,
    ].join(' ') : '',
  })

  ctx.on('tools/execute', async (exec, next) => {
    if (['bash', 'read', 'write', 'edit', 'apply_patch'].includes(exec.name)) {
      if (!exec.agent) throw new Error('The active experiment session is required')
      const { workdir, sandbox_permissions } = (exec.arguments ?? {})                                                      
      if (sandbox_permissions !== undefined) throw new Error('Remote experimental tools use the session permission and the isolated run directory')
      if (exec.name === 'bash' && workdir) {
        const cwd = await remote.ensureRun(exec.agent, exec.signal)
        const intended = await remote.fs.resolve(workdir, { cwd, signal: exec.signal })
        const path = remote.fs.processPath(intended)
        if (path !== cwd && !path.startsWith(cwd + posix.sep)) throw new Error('Bash working directory is outside the SSH run directory')
      }
    }
    return next()
  })
}
