// Consume actual TeamTaskView projections; never parse model text or mutate the board.
const paths = t => (t.writeScopes ?? []).map(s => s.replaceAll('\\','/').replace(/\/+$/,'').toLowerCase())
const overlap = (a,b) => a === '.' || b === '.' || !a || !b || a === b || a.startsWith(b+'/') || b.startsWith(a+'/')

export function nextBatch(tasks, {running,limit}) {
  if (![running,limit].every(n=>Number.isSafeInteger(n) && n>=0)) throw Error('invalid capacity')
  const free = Math.max(0,limit-running)
  const reserved = tasks.filter(t=>t.status==='in_progress').flatMap(paths)
  const waiting = tasks.filter(t=>t.status==='pending')
  // Prefer tasks that unlock downstream work. DSH computes readiness from the durable DAG.
  const impact = new Map()
  for (const t of waiting) for (const id of t.blockedBy ?? []) impact.set(id,(impact.get(id)??0)+1)
  const candidates = waiting.filter(t=>t.ready===true && t.ownerId==null && /^task-\d+$/.test(t.id))
    .sort((a,b)=>(impact.get(b.id)??0)-(impact.get(a.id)??0))
  const ids=[]
  let collisions=0
  for(const t of candidates) {
    const scopes=paths(t)
    if(t.writeScopeWarnings?.length || scopes.some(p=>reserved.some(r=>overlap(p,r)))) {
      collisions++
      continue
    }
    if(ids.length>=free || ids.length>=12) continue // bound the size of one advisory snapshot, not DSH's quota
    reserved.push(...scopes)
    ids.push(t.id)
  }
  return {ids,free,collisions,blocked:waiting.filter(t=>!t.ready).length}
}
