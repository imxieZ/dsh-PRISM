                                                  
import { openGraph,                 } from './graph.js'
import { mountResearchRemote } from './remote.js'

                                      
                     
                             
   
 

export const name = 'prism-research-host'
export const inject = ['jobs', 'sessionQuery', 'storageDomain', 'subagents', 'typert', 'workspaceRegistry']

export async function apply(ctx         ) {
  const graph = await openGraph(ctx.storageDomain)
  ctx.effect(() => () => graph.close())
  ctx.provide('prismResearch', graph)
  mountResearchRemote(ctx, graph)
}
