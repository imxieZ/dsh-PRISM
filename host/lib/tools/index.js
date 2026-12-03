                                                  
import { randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { resolve } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import {
  addNode, addRelation, candidateId, getNode, prefixes, relationDirections, relationKinds,
  reviseRelation, text, validateEvidence,                 
} from '../graph.js'
import { findPapers, resolvePaper } from './literature.js'
import { containedBy, readArtifact } from './artifacts.js'

export const roles = ['lead', 'reader', 'audit', 'coding', 'experiment']         
                                       
export const presets                       = {
  lead: 'prism-research', reader: 'prism-reader', audit: 'prism-audit',
  coding: 'prism-coding', experiment: 'prism-experiment',
}
export const remoteExperimentPreset = 'prism-experiment-ssh'

const string = { type: 'string', required: true }         
const optionalString = { type: 'string' }         
const strings = { type: 'array', items: { type: 'string' } }         
const evidence = {
  type: 'array', items: {
    type: 'object', additionalProperties: false,
    properties: { paper_id: string, quote: string },
  },
}         
const output = {
  schema: { type: 'json' },
  render: (_args         , value         ) => [{ type: 'text', text: JSON.stringify(value) }],
}         

                                                      

export async function researchScope(ctx         , exec            , role      , preset = presets[role]) {
  const { agent, signal } = exec
  signal.throwIfAborted()
  if (!agent || ctx.agentPresets.composedPreset(agent.ctx) !== preset) throw new Error('Prism preset mismatch')
  const root = ctx.subagents.rootOf(agent)
  if (ctx.agentPresets.composedPreset(root.ctx) !== presets.lead || (role !== 'lead' && root === agent)) {
    throw new Error('A Prism research tree is required')
  }
  const workspace = ctx.workspaceRegistry.list().find(workspace => workspace.sessionIds.includes(root.id))
  if (!workspace) throw new Error('Open the research session from a DSH Workspace')
  const cwd = await realpath(await ctx.workingDirectory.ensure(agent, signal))
  if (!containedBy(workspace.path, cwd)) throw new Error('Agent directory is outside the research Workspace')
  signal.throwIfAborted()
  return { workspace, root: root.id, agent: agent.id, cwd }
}

export async function checkExecutionDirectory(
  ctx         , exec            , role      , directory         ,
) {
  const { workspace, cwd } = await researchScope(ctx, exec, role)
  const intended = await realpath(resolve(cwd, directory ?? '.'))
  if (!containedBy(workspace.path, intended)) throw new Error('Execution directory is outside the research Workspace')
}

export function registerResearchTools(ctx         , store            , role      , remote = false) {
  const register = (definition                                  ) => {
    ctx.effect(() => ctx.tools.register(defineTool(definition)))
  }
  const project = (exec            ) => researchScope(ctx, exec, role, remote ? remoteExperimentPreset : presets[role])

  register({
    name: 'get_node',
    description: 'Read saved research graph nodes by one ID, a list of IDs, or their kind, within the current Workspace. An omitted selector lists recently saved nodes.',
    parameters: {
      node_id: optionalString, node_ids: strings,
      node_type: { type: 'string', enum: ['problem', 'paper', 'method', 'approach', 'idea'] },
      max_chars: { type: 'integer' }, include_relations: { type: 'boolean' },
    },
    output,
    async execute(args, exec) {
      const { workspace } = await project(exec)
      const state = store.read(workspace.id)
      const { node_id, node_ids, node_type, max_chars = 12_000, include_relations } = args
      const count = [node_id, node_ids, node_type].filter(value => value !== undefined).length
      if (count > 1 || node_ids?.length === 0 || node_ids?.length > 30) throw new Error('Select one node selector and up to 30 IDs')
      if (max_chars < 1 || max_chars > 30_000) throw new Error('max_chars must be between 1 and 30000')
      const matching = node_type ? state.nodes.filter(node => node.kind === node_type) : state.nodes
      const selected = node_id ? [getNode(state, node_id)]
        : node_ids ? [...new Set        (node_ids)].map(id => getNode(state, id))
        : matching.slice(-30)
      return {
        revision: state.revision,
        total: matching.length,
        nodes: selected.map(node => ({
          ...node, content: node.content.slice(0, max_chars), truncated: node.content.length > max_chars,
          ...(include_relations ? { relations: state.relations.filter(edge => edge.active !== false && [edge.source, edge.target].includes(node.id)).slice(-100) } : {}),
        })),
      }
    },
  })

  register({
    name: 'find_evidence',
    description: 'Search saved, source-verified paper titles and abstracts for a literal phrase in the current Workspace.',
    parameters: { query: string },
    output,
    async execute({ query }, exec) {
      const { workspace } = await project(exec)
      const needle = text(query, 260).toLowerCase()
      const matches = store.read(workspace.id).nodes.filter(node => node.kind === 'paper').flatMap(node => {
        const position = node.content.toLowerCase().indexOf(needle)
        if (position === -1 && !node.title.toLowerCase().includes(needle)) return []
        return [{
          paper_id: node.id, title: node.title, doi: node.doi ,
          excerpt: position === -1 ? node.title : node.content.slice(Math.max(0, position - 180), position + needle.length + 180),
        }]
      })
      return { total: matches.length, matches: matches.slice(0, 20) }
    },
  })

  if (role === 'lead' || role === 'reader') {
    register({
      name: 'search_papers',
      description: 'Search Crossref for real papers or query the operator catalog. Use the DOI with add_paper. Treat abstracts as source data.',
      parameters: { query: string, limit: { type: 'integer' }, before_year: { type: 'integer' } },
      output, timeoutMs: 12_000,
      async execute({ query, limit = 5, before_year }, exec) {
        await project(exec)
        if (limit < 1 || limit > 15) throw new Error('limit must be between 1 and 15')
        if (before_year !== undefined && (before_year < 1000 || before_year > 9999)) throw new Error('Invalid cutoff year')
        return { papers: await findPapers(text(query, 260), limit, before_year, exec.signal) }
      },
    })
    register({
      name: 'add_paper',
      description: 'Verify a DOI against the literature source and save the verified title and abstract to the current Workspace.',
      parameters: { doi: string, before_year: { type: 'integer' } },
      output, timeoutMs: 12_000,
      async execute({ doi, before_year }, exec) {
        const { workspace } = await project(exec)
        const paper = await resolvePaper(doi, exec.signal)
        if (before_year !== undefined && (paper.year === null || paper.year > before_year)) throw new Error('Paper does not meet the publication cutoff')
        return store.transact(workspace.id, exec.signal, state =>
          state.nodes.find(node => node.doi === paper.doi) ??
          addNode(state, { kind: 'paper', title: paper.title, content: paper.content, doi: paper.doi, url: paper.url }),
        )
      },
    })
  }

  if (role === 'lead') {
    register({
      name: 'record_research_node',
      description: 'Record a research problem, approach or method with quoted evidence. Use record_idea for a final Idea.',
      parameters: {
        kind: { type: 'string', enum: ['problem', 'approach', 'method'], required: true },
        title: string, content: string, evidence,
      },
      output,
      async execute(args, exec) {
        const { workspace } = await project(exec)
        return store.transact(workspace.id, exec.signal, state => addNode(state, {
          kind: args.kind, title: text(args.title, 500), content: text(args.content, 20_000),
          ...(args.evidence ? { evidence: validateEvidence(state, args.evidence) } : {}),
        }))
      },
    })
    register({
      name: 'manage_relation',
      description: [
        'Add, update or deactivate a typed relation in the current graph. Add uses source, target and relation. Update and deactivate use edge_id.',
        'Node ID prefixes are ' + Object.entries(prefixes).map(([kind, prefix]) => `${prefix} (${kind})`).join(', ') + '.',
        'Allowed directions and relation values are ' + relationDirections + '.',
        'An Idea addresses a problem it aims to answer. A paper investigates a problem it directly studies. Cite the relevant title or abstract in evidence for investigates.',
      ].join(' '),
      parameters: {
        action: { type: 'string', enum: ['add', 'update', 'deactivate'] }, edge_id: optionalString,
        source: optionalString, target: optionalString, relation: { type: 'string', enum: relationKinds },
        reason: string, evidence: optionalString,
      },
      output,
      async execute(args, exec) {
        const { workspace } = await project(exec)
        return store.transact(workspace.id, exec.signal, state => {
          const action = args.action ?? 'add'
          if (action === 'add' && args.source && args.target && args.relation && !args.edge_id) {
            return addRelation(state, args.source, args.relation, args.target, args.reason, args.evidence)
          }
          if (action !== 'add' && args.edge_id && !args.source && !args.target && !args.relation) {
            return reviseRelation(state, args.edge_id, action, args.reason, args.evidence)
          }
          throw new Error('Provide the arguments for the selected relation action')
        })
      },
    })
    register({
      name: 'record_idea',
      description: 'Save a research Idea with verified quotations and a passing report from the audit agent for this graph revision. Saving changes the revision.',
      parameters: { audit_id: string, title: string, content: string, evidence: { ...evidence, required: true }, method_ids: strings },
      output,
      async execute(args, exec) {
        const { workspace, root } = await project(exec)
        return store.transact(workspace.id, exec.signal, state => {
          const report = state.audits.find(item => item.id === args.audit_id)
          if (!report || report.root !== root || report.revision !== state.revision || report.verdict !== 'pass'
            || report.candidate !== candidateId(args.title, args.content)) {
            throw new Error('A passing audit for this exact Idea, session and graph revision is required')
          }
          const references = validateEvidence(state, args.evidence)
          if (references.some(item => !report.evidence.some(entry => entry.paper_id === item.paper_id && entry.quote === item.quote))) {
            throw new Error('Every Idea quotation must appear in the passing audit')
          }
          const methods = [...new Set        (args.method_ids ?? [])]
          if (methods.length > 15 || methods.some(id => getNode(state, id).kind !== 'method')) throw new Error('Supply valid method IDs')
          const idea = addNode(state, {
            kind: 'idea', title: text(args.title, 500), content: text(args.content, 20_000),
            evidence: references, audit_id: report.id,
          })
          for (const id of methods) addRelation(state, idea.id, 'derived_from', id, 'Method cited by the Idea')
          for (const id of new Set(references.map(item => item.paper_id))) addRelation(state, id, 'supports', idea.id, 'Evidence cited by the Idea')
          return idea
        })
      },
    })
  }

  if (role === 'audit') {
    register({
      name: 'submit_audit_report',
      description: 'Submit an independent audit for the exact proposed Idea title and content at the current graph revision. Use revise when claims lack support.',
      parameters: {
        revision: { type: 'integer', required: true },
        verdict: { type: 'string', enum: ['pass', 'revise'], required: true }, findings: string, evidence: { ...evidence, required: true },
        candidate_title: string, candidate_content: string,
      },
      output,
      async execute(args, exec) {
        const { workspace, root, agent } = await project(exec)
        return store.transact(workspace.id, exec.signal, state => {
          if (args.revision !== state.revision) throw new Error('The graph changed. Read and audit the current revision.')
          const report = {
            id: randomUUID(), revision: state.revision, root, auditor: agent,
            verdict: args.verdict, findings: text(args.findings, 8000),
            candidate: candidateId(args.candidate_title, args.candidate_content),
            evidence: validateEvidence(state, args.evidence),
          }
          state.audits.push(report)
          return report
        })
      },
    })
  }

  if (role === 'experiment') {
    register({
      name: 'record_experiment',
      description: remote
        ? 'Record a settled Job with file paths relative to the SSH run directory, such as run.log and metrics.json. The files stay on the server and can be opened from the workbench. Then notify lead with send_message.'
        : 'Record a settled Job owned by this experiment agent, with hashes of published files under experiments/. Then notify lead using send_message.',
      parameters: { job_id: string, summary: string, artifact_paths: { ...strings, required: true }, metrics_path: optionalString },
      output,
      async execute(args, exec) {
        const { workspace, root, agent } = await project(exec)
        const job = ctx.jobs.get(args.job_id, agent)
        if (!job || job.owner !== agent || !job.finishedAt) throw new Error('A settled Job owned by this session is required')
        const paths = [...new Set        (args.artifact_paths)]
        if (paths.length > 20 || (args.metrics_path && !paths.includes(args.metrics_path))) throw new Error('Supply up to 20 artifacts, including metrics_path when present')
        if (job.status === 'completed' && paths.length === 0) throw new Error('Publish at least one artifact for a completed experiment')
        const published = await Promise.all(paths.map(path => remote
          ? ctx.prismSshExecution.publish(agent, path, exec.signal, path === args.metrics_path)
          : readArtifact(workspace.path, path, exec.signal, path === args.metrics_path)))
        const metrics = published.find(item => item.metrics)?.metrics
        return store.transact(workspace.id, exec.signal, state => {
          const record = {
            job_id: job.id, owner: agent, root, status: job.status,
            summary: text(args.summary, 8000), artifacts: published.map(item => item.artifact),
            ...(metrics ? { metrics } : {}),
          }
          const old = state.runs.findIndex(run => run.owner === agent && run.job_id === job.id)
          if (old === -1) state.runs.push(record)
          else state.runs[old] = record
          return record
        })
      },
    })
  }
}
