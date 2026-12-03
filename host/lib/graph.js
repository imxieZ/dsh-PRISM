import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { createHash } from 'node:crypto'
import { z } from 'zod'

const reference = z.object({ paper_id: z.string(), quote: z.string() })
const node = z.object({
  id: z.string(),
  kind: z.enum(['problem', 'paper', 'approach', 'method', 'idea']),
  title: z.string(),
  content: z.string(),
  doi: z.string().optional(),
  url: z.string().optional(),
  evidence: z.array(reference).optional(),
  audit_id: z.string().optional(),
})
const relation = z.object({
  id: z.string(), source: z.string(), target: z.string(), relation: z.string(), reason: z.string(),
  active: z.boolean().optional(), evidence: z.string().optional(),
})
const audit = z.object({
  id: z.string(), revision: z.number().int().nonnegative(),
  root: z.string(), auditor: z.string(), evidence: z.array(reference),
  verdict: z.enum(['pass', 'revise']), findings: z.string(),
  candidate: z.string(),
})
const run = z.object({
  job_id: z.string(), owner: z.string(), root: z.string(), status: z.string(),
  summary: z.string(),
  metrics: z.record(z.string(), z.number()).optional(),
  artifacts: z.array(z.object({ path: z.string(), sha256: z.string(), size: z.number(), remote: z.literal(true).optional() })),
})
const graph = z.object({
  prismProject: z.literal(true).optional(),
  prismProjectRequestId: z.uuid().optional(),
  revision: z.number().int().nonnegative(),
  nodes: z.array(node),
  relations: z.array(relation),
  audits: z.array(audit),
  runs: z.array(run),
})
                                  
                                     
                                                

const domain = defineDomain({
  name: 'prism_research',
  version: 1,
  layout: 'per-record',
  tables: { projects: domainTable               (graph) },
})

const empty = ()        => ({ revision: 0, nodes: [], relations: [], audits: [], runs: [] })
export const prefixes = { problem: 'Q', paper: 'P', approach: 'A', method: 'M', idea: 'I' }         
const lineage = new Set(['refines', 'extends', 'replaces', 'combines', 'adapts', 'borrows_from'])
const relations = new Map([
  ['AQ', ['addresses']],
  ['MA', ['belongs_to']],
  ['MM', ['refines', 'extends', 'replaces', 'combines', 'adapts', 'alternative_to']],
  ['PM', ['proposes', 'describes', 'uses', 'evaluates', 'supports', 'contradicts']],
  ['PI', ['supports', 'contradicts', 'inspires']],
  ['PQ', ['investigates']],
  ['II', ['refines', 'alternative_to', 'combines', 'borrows_from']],
  ['IM', ['derived_from']],
  ['IQ', ['addresses']],
])
export const relationKinds = [...new Set([...relations.values()].flat())]
export const relationDirections = [...relations].map(([[source, target], kinds]) =>
  `${source} -> ${target}: ${kinds.join(', ')}`,
).join('. ')

export async function openGraph(storageDomain                                             ) {
  const handle = await storageDomain.open(domain)
  const projects = handle.table('projects')
  const pending = new Map                          ()
  const read = (id        )        => structuredClone(projects.get(id) ?? empty())
  return {
    close: () => handle.close(),
    read,
    isPrismProject: (id        )          => projects.get(id)?.prismProject === true,
    projectRequestId: (id        )                     => projects.get(id)?.prismProjectRequestId,
    transact   (id        , signal             , update                       )             {
      const operation = (pending.get(id) ?? Promise.resolve()).catch(() => {}).then(async () => {
        signal.throwIfAborted()
        const state = read(id)
        const result = update(state)
        await projects.put(id, state)
        return result
      })
      pending.set(id, operation)
      const clear = () => { if (pending.get(id) === operation) pending.delete(id) }
      operation.then(clear, clear)
      return operation
    },
  }
}
                                                              

export function text(value        , limit        ) {
  const result = value?.trim()
  if (!result || result.length > limit) throw new Error('Required text is empty or exceeds its length limit')
  return result
}

export function candidateId(title        , content        ) {
  return createHash('sha256').update(JSON.stringify([text(title, 500), text(content, 20_000)])).digest('hex')
}

export function getNode(state                      , id        )            {
  if (!/^[QPMAI]\d{4,}$/.test(id)) throw new Error('Invalid node ID')
  const record = state.nodes.find(node => node.id === id)
  if (!record) throw new Error(`Node ${id} does not exist in this Workspace`)
  return record
}

export function addNode(state       , input                       ) {
  const prefix = prefixes[input.kind]
  const n = state.nodes.filter(node => node.kind === input.kind).length + 1
  const record = { id: prefix + String(n).padStart(4, '0'), ...input }
  state.nodes.push(record)
  state.revision++
  return record
}

function normalize(value        ) {
  return value.normalize('NFC').trim().replace(/\s+/g, ' ')
}

export function validateEvidence(state       , items            ) {
  if (!Array.isArray(items) || items.length < 1 || items.length > 20) throw new Error('Supply 1–20 evidence references')
  return items.map(({ paper_id, quote }) => {
    const paper = getNode(state, paper_id)
    const clean = normalize(text(quote, 1500))
    if (paper.kind !== 'paper' || clean.length < 12 ||
        ![paper.title, paper.content].some(source => normalize(source).includes(clean))) {
      throw new Error(`Quotation was not found in the saved source ${paper_id}`)
    }
    return { paper_id, quote: clean }
  })
}

export function addRelation(state       , source        , kind        , target        , reason        , evidence         ) {
  getNode(state, source)
  getNode(state, target)
  if (source === target) throw new Error('Source and target must be different nodes')
  const allowed = relations.get(source[0] + target[0])
  if (!allowed) throw new Error(`No relation is allowed from ${source} to ${target}`)
  if (!allowed.includes(kind)) throw new Error(`Allowed relations from ${source} to ${target}: ${allowed.join(', ')}`)
  const existing = state.relations.find(edge => edge.active !== false && edge.source === source && edge.target === target && edge.relation === kind)
  if (existing) return existing
  if (kind === 'belongs_to' && state.relations.some(edge => edge.active !== false && edge.source === source && edge.relation === kind)) {
    throw new Error('The method already belongs to an approach')
  }
  if (lineage.has(kind)) {
    const queue = [target]
    const seen = new Set        ()
    while (queue.length) {
      const id = queue.pop() 
      if (id === source) throw new Error('Lineage relation would create a cycle')
      if (seen.has(id)) continue
      seen.add(id)
      for (const edge of state.relations) if (edge.active !== false && edge.source === id && lineage.has(edge.relation)) queue.push(edge.target)
    }
  }
  const edge = {
    id: 'E' + String(state.relations.length + 1).padStart(4, '0'), source, relation: kind, target,
    reason: text(reason, 2000), active: true, ...(evidence === undefined ? {} : { evidence: text(evidence, 4000) }),
  }
  state.relations.push(edge)
  state.revision++
  return edge
}

export function reviseRelation(state       , id        , action                         , reason        , evidence         ) {
  const edge = state.relations.find(item => item.id === id)
  if (!edge) throw new Error('Unknown relation ID')
  if (action === 'deactivate') {
    if (edge.active === false) return edge
    if (edge.relation === 'derived_from' && !state.relations.some(other =>
      other !== edge && other.active !== false && other.source === edge.source && other.relation === 'derived_from')) {
      throw new Error('Add a replacement method before deactivating the last Idea method')
    }
    edge.active = false
  } else if (edge.active === false) {
    throw new Error('Cannot update an inactive relation')
  }
  edge.reason = text(reason, 2000)
  if (evidence !== undefined) edge.evidence = text(evidence, 4000)
  state.revision++
  return edge
}
