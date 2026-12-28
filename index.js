import { homedir } from 'node:os'
import { join } from 'node:path'
import { existsSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { nextBatch } from './plan.js'

// A custom RPC channel is mounted on one specific WebServer. Cordis must
// dispose and re-register it when either transport service is replaced.
export const inject=['connection','webServer']
const valid=id=>typeof id==='string' && /^[a-zA-Z0-9_:-]{1,160}$/.test(id)
const digest=s=>createHash('sha256').update(s).digest('hex')
const ok=value=>({ok:true,value})
const fail=message=>({ok:false,error:{code:'swarm/unavailable',message,details:{}}})
const grace=90000
const changed='状态已变化或成员仍在运行，请刷新后重新核对'
const unavailable='暂时无法读取任务或容量，已停止建议'
function remember(map,key,value,max){
  map.delete(key)
  map.set(key,value)
  if(map.size>max)map.delete(map.keys().next().value)
  return value
}

export function apply(host) {
  // Keep the saved switch reachable while the agent services start or reload.
  let ctx
  const dir=join(process.env.DSH_HOME || join(homedir(),'.dsh'),'swarm-mode','sessions')
  const path=(id,suffix='.on')=>join(dir,digest(id)+suffix)
  const enabled=id=>existsSync(path(id))
  const paused=id=>existsSync(path(id,'.pause'))
  const watches=new Map(),runs=new Map(),pending=new Set(),locks=new Set()
  function setFlag(file,on){
    if(!on)return rmSync(file,{force:true})
    mkdirSync(dir,{recursive:true})
    if(!existsSync(file))writeFileSync(file,'1\n',{flag:'wx',mode:0o600})
  }
  function live(id){
    const root=ctx?.agents.get(id)
    return root && root.session.id===id && ctx.subagents.rootOf(root)===root ? root : null
  }

  // DSH owns defaults, explicit authorization and actual discovery. Never relay model
  // names, account identifiers, provider text or credentials into prompts or the UI.
  function policy(){
    const depth=ctx.subagents.resolveMaxDepth?.()
    const ceiling=ctx.subagents.maxActiveSubagents
    const info={depth:depth??null,ceiling:ceiling??null,model:'native',choice:false,authorized:0,registered:null}
    let routes
    try{
      const service=ctx.get?.('subagentModelSelection')
      if(!service)return info
      info.model=service.defaultRoute()?'configured':'parent'
      routes=service.allowedRoutes()
      if(routes===undefined)return info
      if(!Array.isArray(routes)||!routes.length)throw Error('empty DSH policy')
      info.authorized=routes.length
      info.choice=true
    }catch{
      info.model='unavailable'
      return info
    }
    // listProviders is the local registry, not a provider API call. A registered
    // provider is not proof of availability of any specific model.
    try{
      const providers=ctx.get?.('llm')?.listProviders?.()
      if(Array.isArray(providers)){
        const ids=new Set(providers.map(p=>p.id))
        info.registered=routes.filter(r=>ids.has(r.provider)).length
      }
    }catch{ /* The official discovery tool will handle an unavailable catalog. */ }
    return info
  }

  function routeAdvice(s,agent,step){
    const fallback='沿用 DSH 默认设置，省略选模参数。'
    if(!s.choice||s.registered===0)return fallback
    try{
      // Use only this step's exposed schemas, not the global plugin inventory.
      // A program-only registry, an older preset or a filtered tool needs no override.
      const get=step
        ? name=>step.agent===agent?step.declarations.find(t=>t.name===name):undefined
        : name=>ctx.get?.('tools')?.get(name,agent)
      const fields=get('subagent')?.parameters?.properties
      const discovery=get('list_subagent_models')?.parameters?.properties
      if(!fields?.provider||!fields.model||!discovery?.provider||!discovery.model)return fallback
      return '常规分工省略选模参数。仅在任务确有不同能力需求时按需用 list_subagent_models 查本机授权：无参查提供方，按 provider 查模型'+
        (fields.reasoning_effort?'，再按 provider 和 model 查可选推理强度':'')+
        '。只向 subagent 传已核实的 provider、model 配对；目录不可用则沿用默认。不要按名称猜能力或价格。'
    }catch{return fallback}
  }


  // Keep only observation times and task identities, never subjects or transcripts.
  function snapshot(root){
    const id=root.session.id
    const cap=ctx.subagents.capacityOf(root)
    const team=ctx.agentTeams.isEnabled(root)
    const tasks=team?ctx.agentTeams.listTasks(root):[]
    const rules=policy()
    // Single source of truth for the native panel and the model's candidate list.
    const plan=nextBatch(tasks,cap,{canDelegate:rules.depth!==0})
    const now=Date.now(), previous=watches.get(id), current=new Map(), review=[]
    for(const t of tasks){
      if(rules.depth===0||t.status!=='in_progress'||!valid(t.ownerId)||t.ownerId===id||
         !/^task-\d+$/.test(t.id)||!Number.isSafeInteger(t.revision))continue
      if(runs.has(t.ownerId)||ctx.agents.get(t.ownerId))continue
      const key=JSON.stringify([id,t.id,t.revision,t.ownerId])
      const watch=previous?.get(key)??{since:now,ownerId:t.ownerId}
      current.set(key,watch)
      if(now-watch.since<grace)continue
      const receipt=path(key,'.notice')
      const delivery=existsSync(receipt)?(readFileSync(receipt,'utf8')==='sent'?'sent':'unknown'):null
      review.push({id:t.id,revision:t.revision,ownerId:t.ownerId,ownerName:t.ownerName||t.ownerId,
        delivery,canCheck:!delivery && plan.free>0 && !t.writeScopeWarnings?.length &&
          (t.blockedBy??[]).every(dep=>tasks.some(p=>p.id===dep&&p.status==='completed'))})
    }
    remember(watches,id,current,128)
    const versions=Object.fromEntries(tasks.map(t=>[t.id,t.revision]))
    return {enabled:true,paused:false,team,versions,...rules,running:cap.running,limit:cap.limit,...plan,review}
  }
  function refresh(id){
    if(!valid(id)||pending.has(id))return
    pending.add(id)
    // Finish folding the native journal before reading the board. Coalesce bursts.
    queueMicrotask(()=>{
      pending.delete(id)
      try{
        if(!enabled(id)||paused(id))return
        const root=live(id)
        if(root)snapshot(root)
        else watches.delete(id)
      }catch{watches.delete(id)}
    })
  }
  function onSession(s,e){
    if(e.type==='team/task'||e.type==='team/mode'){
      if(e.type==='team/mode')watches.delete(s.id)
      refresh(s.id)
    }
  }
  function edge(info,start){
    if(start)remember(runs,info.id,info.runId,2048)
    else {
      if(runs.has(info.id)&&runs.get(info.id)!==info.runId)return
      runs.delete(info.id)
    }
    for(const [id,list] of watches){
      for(const [key,w] of list)if(w.ownerId===info.id){list.delete(key);refresh(id)}
    }
    try{
      const parent=ctx.agents.get(info.parentSessionId)
      if(parent)refresh(ctx.subagents.rootOf(parent).session.id)
    }catch{/* detached parent: recheck on the next snapshot */}
  }

  async function notify(id,p,signal,send){
    const {taskId,revision,ownerId}=p
    if(!/^task-\d+$/.test(taskId)||!valid(ownerId)||!Number.isSafeInteger(revision))return fail(changed)
    const key=JSON.stringify([id,taskId,revision,ownerId])
    const lock=JSON.stringify([id,ownerId])
    function check(){
      if(!enabled(id)||paused(id))return
      const root=live(id)
      if(!root||!snapshot(root).review.some(t=>t.id===taskId&&t.revision===revision&&t.ownerId===ownerId&&t.canCheck))return
      const w=watches.get(id).get(key)
      if(send&&(!w.token||w.token!==p.token||Date.now()>=w.expiry))return
      return {root,w}
    }
    if(locks.has(lock))return fail('正在核对该成员，请勿重复操作')
    locks.add(lock)
    try{
      const before=check()
      if(!before)return fail(changed)
      const members=await ctx.subagents.listDescendants(id,signal)
      signal.throwIfAborted()
      if(!members.some(m=>m.kind==='child'&&m.id===ownerId&&m.mode==='continuable'&&m.activity==='inactive'))
        return fail('未找到可继续且未激活的本团队成员')
      const fresh=check()
      if(!fresh||fresh.root!==before.root||fresh.w!==before.w)return fail(changed)
      if(!send){
        fresh.w.token=randomUUID()
        fresh.w.expiry=Date.now()+30000
        return ok({enabled:true,token:fresh.w.token})
      }
      delete fresh.w.token
      // Atomic reservation before the irreversible call. Never retry an ambiguous delivery.
      const receipt=path(key,'.notice')
      writeFileSync(receipt,'pending',{flag:'wx',mode:0o600})
      try{
        const text='请先核对共享任务 '+taskId+'（版本 '+revision+'）及已有产物。仅在仍由你负责、版本一致且无需等待时继续原任务；不要重复外部操作，若已处理或受阻请报告状态。'
        await ctx.subagents.sendMessage(fresh.root,ownerId,[{type:'text',text}],{signal})
        writeFileSync(receipt,'sent',{mode:0o600})
        return ok({enabled:true,accepted:true})
      }catch{return fail('投递结果未知，已阻止重复发送，请核对收件箱')}
    }finally{locks.delete(lock)}
  }

  host.connection.rpc.handle('/dsh-swarm-mode',async(method,p,signal,peer)=>{
    if(peer?.principal?.kind!=='owner')return fail('需要本机所有者权限')
    const id=p?.sessionId
    if(!valid(id))return fail('会话无效')
    try{
      signal??=new AbortController().signal
      signal.throwIfAborted()
      if(method==='set'||method==='pause'){
        const toggle=method==='set'
        if(typeof p.enabled!=='boolean'||(!toggle&&!enabled(id)))return fail('开关值或状态无效')
        setFlag(path(id,toggle?'.on':'.pause'),p.enabled)
        if(toggle&&!p.enabled)setFlag(path(id,'.pause'),false)
        watches.delete(id)
        refresh(id)
      }else if(method==='inspect'||method==='remind')return await notify(id,p,signal,method==='remind')
      else if(method!=='status'&&method!=='get')return fail('操作无效')
      const mode={enabled:enabled(id),paused:paused(id)}
      if(!ctx)return ok({...mode,ready:false,issue:'正在等待 DSH 智能体服务'})
      if(method!=='status')return ok({...mode,...policy()})
      if(!mode.enabled||mode.paused)return ok(mode)
      const root=live(id)
      if(!root)return ok({...mode,issue:'主会话尚未激活，等待下一轮对话'})
      return ok(snapshot(root))
    }catch{
      if(method==='status')watches.delete(id)
      return fail(method==='status'?unavailable:'操作未确认，请刷新后核对')
    }
  })

  const dispatch={
    name:'swarm:dispatch',order:245,interpolate:false,required:true,
    text:({agent,toolStep})=>{
      const id=agent?.session?.id
      if(!valid(id))return ''
      try{
        if(!enabled(id)||paused(id)||ctx.subagents.rootOf(agent)!==agent)return ''
        const s=snapshot(agent)
        if(s.depth===0)return ''
        const hints=['蜂群：遵守授权和预算。简单任务自行处理；仅独立工作值得并行时分工，优先复用成员，合并前核验证据。']
        if(!s.free)hints.push('容量已满，不新开成员。')
        else hints.push(routeAdvice(s,agent,toolStep))
        if(!s.team)hints.push('团队关闭，不代开。')
        else{
          if(s.ids.length)hints.push('候选非锁：'+s.ids.join(',')+'。核对目标、写入范围和最新版本；分配不等于唤醒。')
          if(s.review.length)hints.push('待用户核对：'+s.review.map(t=>t.id).join(',')+'。勿重复派工或发信。')
          else if(!s.ids.length&&(s.blocked||s.collisions))hints.push('有依赖或写入冲突，核对共享任务板。')
        }
        return hints.join('\n')
      }catch{watches.delete(id);return ''}
    }
  }
  host.inject(['systemPrompt','agentTeams','subagents','agents'],scope=>{
    scope.on('session/event',onSession,{global:true})
    scope.on('subagent/start',info=>edge(info,true),{global:true})
    scope.on('subagent/end',info=>edge(info,false),{global:true})
    scope.systemPrompt.context(dispatch)
    scope.effect(()=>{
      ctx=scope
      return ()=>{
        if(ctx!==scope)return
        ctx=undefined
        watches.clear()
        runs.clear()
      }
    },'swarm: agent lifecycle')
  })
}
