                                                  
import { createTypertRemoteInfo, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { z } from 'zod'
import { getNode,                 } from './graph.js'

const request = z.strictObject({
  workspaceId: z.string().min(1).max(100),
  nodeId: z.string().max(30).optional(),
  sessionId: z.string().max(100).optional(),
  includeJobs: z.boolean().optional(),
})
const result = z.object({
  revision: z.number(),
  nodes: z.array(z.record(z.string(), z.unknown())),
  relations: z.array(z.record(z.string(), z.unknown())),
  runs: z.array(z.record(z.string(), z.unknown())),
  jobs: z.array(z.record(z.string(), z.unknown())),
  children: z.array(z.record(z.string(), z.unknown())),
  totalNodes: z.number(),
  detail: z.record(z.string(), z.unknown()).optional(),
})

const pkg = 'dsh-prism-research'
const inputCodec = {
  mode: 'strict'         ,
  typeSymbol: pkg + '#SnapshotRequest',
  create: () => request,
  jsonSchema: z.toJSONSchema(request),
}
const createProjectRequest = z.strictObject({
  title: z.string().trim().min(1).max(120),
  directory: z.string().min(1),
  requestId: z.uuid(),
})
const createProjectResult = z.object({ workspaceId: z.string() })
const projectRequest = z.strictObject({ workspaceId: z.string().min(1).max(100) })
const projectResult = z.object({ prismProject: z.boolean() })
const projectSchema = (schema           , name        , description        ) => ({
  mode: 'strict'         ,
  typeSymbol: pkg + '#' + name,
  description,
  create: () => schema,
})
const projectMethod = (input           , output           , name        , description        ) => {
  const codec = { ...projectSchema(input, name + 'Request', description), jsonSchema: z.toJSONSchema(input) }
  return {
    service: 'prismController',
    description,
    invocation: { kind: 'direct'          },
    parameters: [{ name: 'request', source: 'json'         , description, codec, strictCodec: codec }],
    result: projectSchema(output, name + 'Result', description),
  }
}

const remotes = createTypertRemoteInfo({
  package: pkg,
  methods: {
    'prism/createProject': projectMethod(createProjectRequest, createProjectResult, 'CreateProject', 'Create a Prism research Workspace.'),
    'prism/project': projectMethod(projectRequest, projectResult, 'Project', 'Read the Prism origin of a DSH Workspace.'),
    'prism/snapshot': {
      service: 'prismController',
      description: 'Read the research graph and experiment records in a DSH Workspace.',
      invocation: { kind: 'direct' },
      parameters: [{
        name: 'request', source: 'json',
        description: 'DSH Workspace and optional research node selection.',
        codec: inputCodec, strictCodec: inputCodec,
      }],
      result: {
        mode: 'strict',
        typeSymbol: pkg + '#Snapshot',
        description: 'Bounded research map, saved experiments and optional node details.',
        create: () => result,
      },
    },
  },
}, z)

class PrismController extends TypertRemoteService {
           graph            

  constructor(ctx         , graph            ) {
    super(ctx, 'prismController', { namespace: 'prism' })
    this.graph = graph
  }

          requireOwner() {
    if (this.ctx.invocation.peer.principal.kind !== 'owner') {
      throw new RemoteError('prism/forbidden', 'Only the DSH Host owner can open this research data', {})
    }
  }

  async createProject({ title, directory, requestId }                                      ) {
    this.requireOwner()
    this.ctx.invocation.signal.throwIfAborted()
    const registry = this.ctx.workspaceRegistry
    // Native create returns the existing record on a path collision, even if
    // the sidebar registered it concurrently. Use a claim to identify our own write.
    const claimTitle = `Prism (${requestId})`
    const workspace = await registry.create(directory, claimTitle)
    if (this.graph.projectRequestId(workspace.id) !== requestId) {
      if (workspace.title !== claimTitle) {
        throw new RemoteError('prism/workspace-exists', '此目录已登记为 DSH 工作区，请选择其他目录或新建文件夹。', {})
      }
      // Finish the durable registration once started, even if the client disconnects.
      await this.graph.transact(workspace.id, new AbortController().signal, graph => {
        graph.prismProject = true
        graph.prismProjectRequestId = requestId
      })
    }
    if (workspace.title === claimTitle) await workspace.setTitle(title)
    return { workspaceId: workspace.id }
  }

  async project({ workspaceId }                                ) {
    this.requireOwner()
    return { prismProject: !!this.ctx.workspaceRegistry.get(workspaceId) && this.graph.isPrismProject(workspaceId) }
  }

  async snapshot({ workspaceId, nodeId, sessionId, includeJobs }                         ) {
    this.requireOwner()
    const workspace = this.ctx.workspaceRegistry.get(workspaceId)
    if (!workspace) {
      throw new RemoteError('prism/workspace-not-found', 'Unknown research Workspace', {})
    }
    if (sessionId && !workspace.sessionIds.includes(sessionId)) {
      throw new RemoteError('prism/session-outside-workspace', 'Session does not belong to this Workspace', {})
    }
    const children = sessionId ? (await this.ctx.subagents.listDescendants(sessionId, this.ctx.invocation.signal))
      .filter(row => row.mode === 'continuable').slice(-50)
      .map(row => ({ id: row.id, parentId: row.parentId, label: row.label ?? row.path ?? row.id })) : []
    const { revision, nodes, relations, runs } = this.graph.read(workspaceId)
    return {
      revision,
      nodes: nodes.slice(-250).map(({ content: _content, evidence: _evidence, ...node }) => node),
      relations: relations.filter(edge => edge.active !== false).slice(-400),
      runs: runs.slice(-80),
      children,
      jobs: sessionId && includeJobs ? await readJobs(this.ctx, [sessionId, ...children.slice(-30).map(row => row.id)]) : [],
      totalNodes: nodes.length,
      ...(nodeId ? { detail: getNode({ nodes }, nodeId) } : {}),
    }
  }
}

                                                                                             

async function readJobs(ctx         , owners          ) {
  const signal = ctx.invocation.signal
  const jobs           = []
  for (const owner of owners) {
    signal.throwIfAborted()
    const snapshot = await ctx.sessionQuery.readSession(owner)
    const timeline = new Map                ()
    for (const event of snapshot.events) {
      if (event.type !== 'job/registered' && event.type !== 'job/settled') continue
      if (event.data.owner !== owner) continue
      const { jobId, label, startedAt } = event.data
      let status = 'unconfirmed'
      if (event.type === 'job/settled') status = event.data.status
      else {
        try { status = ctx.jobs.get(jobId, owner).status } catch { /* The registry is process-local. */ }
      }
      timeline.set(jobId, { id: jobId, owner, label, startedAt, status })
    }
    jobs.push(...timeline.values())
  }
  return jobs.sort((a, b) => b.startedAt - a.startedAt).slice(0, 100)
}

export function mountResearchRemote(ctx         , graph            ) {
  new PrismController(ctx, graph)
  ctx.effect(() => ctx.typert.register({
    package: pkg, face: 'host', schemas: [], invocations: remotes.descriptors,
  }))
}
