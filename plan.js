// Native task views are authoritative; declared scopes are advisory, not file locks.
const paths = t => (t.writeScopes ?? []).map(s => s.replaceAll('\\','/').replace(/\/+$/,'').toLowerCase())
const overlap = (a,b) => a === '.' || b === '.' || !a || !b || a === b || a.startsWith(b+'/') || b.startsWith(a+'/')
const conflicts = (a,b) => a.some(p=>b.some(q=>overlap(p,q)))

export function nextBatch(tasks,{running,limit},{canDelegate=true}={}) {
  if (![running,limit].every(n=>Number.isSafeInteger(n) && n>=0)) throw Error('invalid capacity')
  const free=Math.max(0,limit-running), size=canDelegate?free:0
  const active=tasks.filter(t=>t.status==='in_progress').map(t=>({id:t.id,paths:paths(t)}))
  const waiting=tasks.filter(t=>t.status==='pending')
  const impact=new Map()
  for(const t of waiting) for(const id of t.blockedBy??[]) impact.set(id,(impact.get(id)??0)+1)
  const candidates=waiting.filter(t=>t.ready===true && t.ownerId==null && /^task-\d+$/.test(t.id))
    .map(t=>({id:t.id,rank:impact.get(t.id)??0,paths:paths(t),warning:!!t.writeScopeWarnings?.length}))
    .sort((a,b)=>b.rank-a.rank)
  const complete=new Set(tasks.filter(t=>t.status==='completed').map(t=>t.id))
  const blockedTasks=waiting.filter(t=>!t.ready).map(t=>({id:t.id,by:(t.blockedBy??[]).filter(id=>!complete.has(id))}))
  const eligible=[],fixed=[]
  for(const t of candidates){
    const by=active.filter(a=>conflicts(t.paths,a.paths)).map(a=>a.id)
    if(t.warning||by.length)fixed.push({id:t.id,by})
    else eligible.push(t)
  }
  function select(order){
    const picks=[],skips=[...fixed]
    for(const t of order){
      const by=picks.filter(p=>conflicts(t.paths,p.paths)).map(p=>p.id)
      if(by.length)skips.push({id:t.id,by})
      else if(picks.length<size)picks.push(t)
    }
    return {picks,skips}
  }
  let best=select(eligible)
  // Keep stable board order unless a same-rank alternative actually opens more slots.
  if(best.picks.length<size && best.skips.length>fixed.length && eligible.length<=256){
    for(const t of eligible)t.degree=eligible.filter(u=>u!==t&&u.rank===t.rank&&conflicts(t.paths,u.paths)).length
    const alt=select([...eligible].sort((a,b)=>b.rank-a.rank||a.degree-b.degree))
    if(alt.picks.length>best.picks.length && best.picks.every((p,i)=>alt.picks[i].rank>=p.rank))best=alt
  }
  return {ids:best.picks.map(t=>t.id),free,collisions:best.skips.length,blocked:blockedTasks.length,
    conflicts:best.skips,blockedTasks,assigned:active.length}
}
