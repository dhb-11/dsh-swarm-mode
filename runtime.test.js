import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,readdirSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {apply,inject} from './index.js'
import {nextBatch} from './plan.js'

const task=(i,p={})=>({id:'task-'+i,revision:1,ready:true,status:'pending',writeScopes:[],blockedBy:[],...p})
const who={taskId:'task-1',ownerId:'worker',revision:1}
const legit={kind:'child',mode:'continuable',activity:'inactive',id:who.ownerId}
const active=()=>task(1,{ownerId:'worker',ownerName:'worker_1',status:'in_progress',ready:false,
  subject:'do not inject',description:'not an instruction',writeScopes:['src']})

async function fixture(t){
  const home=mkdtempSync(join(tmpdir(),'swarm-test-'))
  const old=process.env.DSH_HOME
  t.after(()=>{if(old===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=old
    rmSync(home,{recursive:true,force:true})})
  process.env.DSH_HOME=home
  let now=10000
  t.mock.method(Date,'now',()=>now)
  const root={id:'lead',session:{id:'lead'}},listeners={}
  const f={root,home,tasks:[],team:true,cap:{running:0,limit:3},members:[legit],sent:[],reads:0,
    advance:n=>now+=n,agents:new Map([[root.id,root]])}
  const ctx={
    inject:(deps,start)=>start(ctx),effect:fn=>fn(),
    on:(name,cb)=>{listeners[name]=cb},
    connection:{rpc:{handle:(path,fn)=>{assert.equal(path,'/dsh-swarm-mode');f.rpc=fn}}},
    systemPrompt:{context:spec=>f.hint=(agent=root,toolStep)=>spec.text({agent,toolStep})},
    agents:f.agents,agentTeams:{isEnabled:()=>f.team,listTasks:()=>{
      f.reads++;if(f.broken)throw Error('sensitive');return f.tasks}},
    subagents:{rootOf:()=>root,capacityOf:()=>f.cap,
      listDescendants:async id=>{assert.equal(id,root.id);await f.onList?.();return f.members},
      sendMessage:async (agent,id,blocks,{signal})=>{
        assert.equal(agent,root);assert.equal(id,'worker');signal.throwIfAborted()
        f.sent.push(blocks[0].text)
        if(f.deliveryError)throw Error('timeout')
        return 'msg-id'
      }}
  }
  f.ctx=ctx
  f.reload=()=>apply(ctx)
  f.reload()
  f.call=(method,body={},kind='owner',signal)=>f.rpc(method,{sessionId:'lead',...body},signal,{principal:{kind}})
  f.status=async()=>{const res=await f.call('status');assert.equal(res.ok,true);return res.value}
  f.emit=async(type='team/task')=>{
    if(type.startsWith('team/'))listeners['session/event'](root.session,{type,data:{task:f.tasks[0]}})
    else listeners['subagent/'+type.split(':')[0]]({id:'worker',parentSessionId:'lead',runId:type.split(':')[1]})
    await Promise.resolve()
  }
  f.stall=async()=>{f.tasks=[active()];await f.emit();f.advance(90000)}
  f.inspect=async()=>{const result=await f.call('inspect',who);assert.ok(result.value?.token);return {...who,token:result.value.token}}
  assert.equal(f.hint(),'')
  assert.ok((await f.call('set',{enabled:true})).ok)
  return f
}

test('pack three disjoint siblings only if better; preserve priority and diagnostics',()=>{
  const tasks=['src','src/a','src/b','src/c'].map((p,i)=>task(i+1,{writeScopes:[p]}))
  const batch=(running=0)=>nextBatch(tasks,{running,limit:3})
  assert.deepEqual(batch().ids,['task-2','task-3','task-4'])
  assert.deepEqual(batch().conflicts[0].by,['task-2','task-3','task-4'])
  assert.deepEqual(batch(2).ids,['task-1'])
  tasks.push(task(5,{ready:false,blockedBy:['task-1']}))
  assert.deepEqual(batch().ids,['task-1'])
  assert.deepEqual(batch().blockedTasks,[{id:'task-5',by:['task-1']}])
})
test('owner, session and pause boundaries; no hints on a child or when off',async t=>{
  const f=await fixture(t)
  for(const op of ['status','set','inspect','remind','pause'])assert.equal((await f.call(op,{enabled:true},'guest')).ok,false)
  assert.equal((await f.call('set',{enabled:true,sessionId:'../nested'})).ok,false)
  assert.equal(f.hint({session:{id:'lead'}}),'')
  assert.equal(f.hint({session:{id:'other'}}),'')
  const before=f.hint()
  f.cap.running=1
  assert.equal(f.hint(),before)
  f.cap.running=3
  assert.match(f.hint(),/容量已满/)
  await f.call('pause',{enabled:true});f.reload()
  assert.equal(f.hint(),'')
  assert.ok((await f.status()).paused)
  await f.call('set',{enabled:false});await f.call('set',{enabled:true})
  assert.ok(f.hint())
  f.team=false;f.broken=true
  assert.match(f.hint(),/团队关闭/)
  f.team=true
  assert.equal(f.hint(),'')
  assert.equal((await f.call('status')).ok,false)
})
test('board event starts grace without polling; stale run end cannot clear a new run',async t=>{
  const f=await fixture(t)
  f.tasks=[active(),task(2,{writeScopes:['src/app']}),task(3,{ready:false,blockedBy:['task-1']})]
  const reads=f.reads
  await f.emit()
  assert.ok(f.reads>reads)
  f.advance(89999)
  assert.equal((await f.status()).review.length,0)
  f.advance(1)
  const s=await f.status()
  assert.deepEqual(s.conflicts,[{id:'task-2',by:['task-1']}])
  assert.equal(s.review[0].ownerName,'worker_1')
  assert.doesNotMatch(f.hint(),/do not inject|worker_1|not an instruction/)
  await f.emit('start:1');await f.emit('start:2');await f.emit('end:1')
  f.advance(120000)
  assert.equal((await f.status()).review.length,0)
  await f.emit('end:2')
  assert.equal((await f.status()).review.length,0)
  f.advance(90000);assert.equal((await f.status()).review.length,1)
  f.tasks[0].status='completed';await f.emit()
  assert.equal((await f.status()).review.length,0)
  assert.equal(f.sent.length,0)
})
test('no automatic dispatch; no send for invalid, active, detached or blocked target',async t=>{
  const f=await fixture(t);await f.stall()
  for(const m of [{kind:'diagnostic'},{mode:'external'},{activity:'running'},{id:'someone-else'}]){
    f.members=[{...legit,...m}]
    assert.equal((await f.call('inspect',who)).ok,false)
  }
  f.members=[legit]
  assert.equal((await f.call('remind',who)).ok,false)
  const confirm=await f.inspect()
  f.advance(30001)
  assert.equal((await f.call('remind',confirm)).ok,false)
  f.tasks[0].writeScopeWarnings=['overlap']
  assert.equal((await f.call('inspect',who)).ok,false)
  f.tasks[0].writeScopeWarnings=[]
  f.cap.running=3
  assert.equal((await f.call('inspect',who)).ok,false)
  f.cap.running=0
  f.agents.set('worker',{status:'running'})
  assert.equal((await f.call('inspect',who)).ok,false)
  assert.equal(f.sent.length,0)
})
for(const reason of ['revision','owner','pause','team','running','abort']){
  test('reject '+reason+' change during asynchronous confirmation',async t=>{
    const f=await fixture(t);await f.stall()
    const confirm=await f.inspect(),ctrl=new AbortController()
    f.onList=async()=>{
      if(reason==='revision')f.tasks[0].revision++
      if(reason==='owner')f.tasks[0].ownerId='other'
      if(reason==='pause')await f.call('pause',{enabled:true})
      if(reason==='team')f.team=false
      if(reason==='running')await f.emit('start:1')
      if(reason==='abort')ctrl.abort()
    }
    assert.equal((await f.call('remind',confirm,'owner',ctrl.signal)).ok,false)
    assert.equal(f.sent.length,0)
  })
}
for(const failure of [false,true]){
  test('at most once across concurrency and reload: '+(failure?'uncertain receipt':'accepted'),async t=>{
    const f=await fixture(t);await f.stall()
    const confirm=await f.inspect()
    f.deliveryError=failure
    const results=await Promise.all([f.call('remind',confirm),f.call('remind',confirm)])
    assert.equal(results.filter(r=>r.ok).length,failure?0:1)
    assert.equal(f.sent.length,1)
    assert.match(f.sent[0],/task-1/)
    assert.doesNotMatch(f.sent[0],/do not inject/)
    f.reload();await f.stall()
    assert.equal((await f.status()).review[0].delivery,failure?'unknown':'sent')
    assert.equal((await f.call('inspect',who)).ok,false)
    assert.equal((await f.call('remind',confirm)).ok,false)
    assert.equal(f.sent.length,1)
    const dir=join(f.home,'swarm-mode','sessions')
    for(const file of readdirSync(dir)){
      assert.match(file,/^[0-9a-f]{64}\.(notice|on)$/)
      assert.doesNotMatch(readFileSync(join(dir,file),'utf8'),/worker|task-1|do not inject/)
    }
  })
}

test('changing official limits and model preferences live does not create a plugin quota or leak routes',async t=>{
  const f=await fixture(t)
  f.tasks=Array.from({length:24},(_,i)=>task(i+1))
  const settings={allowedRoutes:()=>undefined,defaultRoute:()=>undefined}
  f.ctx.get=name=>name==='subagentModelSelection'?settings:undefined
  let depth=3
  f.ctx.subagents.resolveMaxDepth=()=>depth
  f.ctx.subagents.maxActiveSubagents=8
  f.cap.limit=8
  const menu=(await f.call('get')).value
  assert.equal(menu.depth,3)
  assert.equal(menu.ceiling,8)
  assert.equal(menu.model,'parent')
  assert.equal(menu.choice,false)
  assert.equal((await f.status()).ids.length,8)
  f.cap.limit=16
  f.ctx.subagents.maxActiveSubagents=16
  settings.allowedRoutes=()=>[{provider:'example',model:'hidden-model'}]
  settings.defaultRoute=()=>settings.allowedRoutes()[0]
  const s=await f.status()
  assert.equal(s.choice,true)
  assert.equal(s.model,'configured')
  assert.equal(s.ids.length,16)
  assert.deepEqual(f.hint().match(/task-\d+/g),s.ids)
  assert.doesNotMatch(JSON.stringify(s)+f.hint(),/hidden-model/)
  await f.stall()
  const confirm=await f.inspect()
  depth=0
  assert.equal(f.hint(),'')
  assert.deepEqual((await f.status()).ids,[])
  assert.equal((await f.call('remind',confirm)).ok,false)
  assert.equal(f.sent.length,0)
})
test('only unresolved dependencies appear in the native task explanation',()=>{
  const tasks=[task(1,{status:'completed'}),task(2),task(3,{ready:false,blockedBy:['task-1','task-2']})]
  assert.deepEqual(nextBatch(tasks,{running:1,limit:8}).blockedTasks,[{id:'task-3',by:['task-2']}])
})

test('only declared and authorized native model discovery is suggested; no private model data',async t=>{
  const f=await fixture(t)
  const settings={defaultRoute:()=>undefined,allowedRoutes:()=>[{provider:'alpha-hidden',model:'model-hidden'}]}
  let registered=true
  const llm={listProviders:()=>registered?[{id:'alpha-hidden'}]:[]}
  const tools=['subagent','list_subagent_models'].map(name=>({name,parameters:{properties:{provider:{},model:{},reasoning_effort:{}}}}))
  const full={agent:f.root,declarations:tools}
  const registry={get:(name,scope)=>{assert.equal(scope,f.root);return tools.find(t=>t.name===name)}}
  f.ctx.get=k=>({subagentModelSelection:settings,llm,tools:registry})[k]
  const read=step=>f.hint(f.root,step)
  assert.match(read(full),/list_subagent_models/)
  assert.match(read(undefined),/list_subagent_models/)
  assert.doesNotMatch(read({agent:f.root,declarations:[tools[0]]}),/list_subagent_models/)
  assert.doesNotMatch(read({...full,agent:{}}),/list_subagent_models/)
  assert.doesNotMatch(read(full)+JSON.stringify(await f.status()),/alpha-hidden|model-hidden/)
  registered=false
  assert.equal((await f.status()).registered,0)
  assert.doesNotMatch(read(full),/list_subagent_models/)
  registered=true
  f.cap.running=f.cap.limit
  assert.doesNotMatch(read(full),/list_subagent_models/)
  f.cap.running=0
  settings.allowedRoutes=()=>undefined
  assert.doesNotMatch(read(full),/list_subagent_models/)
  settings.allowedRoutes=()=>{throw Error('hidden')}
  assert.equal((await f.status()).model,'unavailable')
  assert.doesNotMatch(read(full),/hidden|list_subagent_models/)
  assert.equal(f.sent.length,0)
})


test('RPC follows the WebServer and remains readable across agent service restarts',async t=>{
  assert.deepEqual([...inject].sort(),['connection','webServer'])
  const f=await fixture(t)
  let start,stop
  f.ctx.inject=(deps,fn)=>{assert.ok(deps.includes('agentTeams'));start=fn}
  f.ctx.effect=fn=>{stop=fn()}
  f.reload()
  const rpc=f.rpc
  assert.deepEqual((await f.call('get')).value,{enabled:true,paused:false,ready:false,issue:'正在等待 DSH 智能体服务'})
  assert.equal((await f.call('get',{},'guest')).ok,false)
  assert.equal((await f.call('remind',who)).ok,false)
  start(f.ctx)
  assert.equal((await f.status()).team,true)
  stop()
  assert.equal((await f.status()).ready,false)
  start(f.ctx)
  assert.equal(f.rpc,rpc)
  assert.equal((await f.status()).team,true)
  assert.equal(f.sent.length,0)
})
