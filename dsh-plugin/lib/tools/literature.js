import { readFile } from 'node:fs/promises'

                                                                                              

export function normalizeDoi(value        ) {
  const doi = value.trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '').toLowerCase()
  if (doi.length > 250 || !/^10\.\d{4,9}\/[^\s]+$/.test(doi)) throw new Error('Invalid DOI')
  return doi
}

function plainText(value         ) {
  return typeof value === 'string'
    ? value.replace(/<[^>]*>/g, ' ').replaceAll('&amp;', '&')
      .replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"')
      .replace(/\s+/g, ' ').trim()
    : ''
}

function paperFromCrossref(item     )        {
  const doi = normalizeDoi(item.DOI)
  return {
    doi,
    title: plainText(item.title?.[0]).slice(0, 1000),
    content: plainText(item.abstract).slice(0, 30_000),
    year: item.published?.['date-parts']?.[0]?.[0] ?? null,
    url: 'https://doi.org/' + doi,
  }
}

// A fixture path is supplied only by the Host operator, never by tool arguments.
async function localCatalog(signal             )                               {
  const path = process.env.PRISM_PAPER_CATALOG
  if (!path) return
  const entries          = JSON.parse(await readFile(path, { encoding: 'utf8', signal }))
  if (!Array.isArray(entries)) throw new Error('Invalid operator literature catalog')
  return entries.map(paperFromCrossref)
}

async function crossref(path        , signal             ) {
  const response = await fetch('https://api.crossref.org/works' + path, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    redirect: 'error',
  })
  if (!response.ok) throw new Error('Crossref returned HTTP ' + response.status)
  return (await response.json()).message
}

export async function findPapers(query        , limit        , beforeYear                    , signal             ) {
  const local = await localCatalog(signal)
  if (local) {
    const terms = query.toLowerCase().split(/\s+/)
    return local.filter(item => {
      const haystack = (item.title + ' ' + item.content).toLowerCase()
      return terms.every(term => haystack.includes(term))
        && (beforeYear === undefined || item.year !== null && item.year <= beforeYear)
    }).slice(0, limit)
  }
  const params = new URLSearchParams({ query, rows: String(limit), select: 'DOI,title,abstract,published' })
  if (beforeYear !== undefined) params.set('filter', 'until-pub-date:' + beforeYear + '-12-31')
  const result = await crossref('?' + params, signal)
  return result.items.map(paperFromCrossref).filter((paper       ) => paper.title)
}

export async function resolvePaper(value        , signal             ) {
  const doi = normalizeDoi(value)
  const local = await localCatalog(signal)
  if (local) {
    const result = local.find(item => item.doi === doi)
    if (!result) throw new Error('DOI is absent from the operator literature catalog')
    return result
  }
  const paper = paperFromCrossref(await crossref('/' + encodeURIComponent(doi), signal))
  if (paper.doi !== doi || !paper.title) throw new Error('Crossref did not verify the requested DOI')
  return paper
}
