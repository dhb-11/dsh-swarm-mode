window.__ModuleLoader__.load({
  id:'dsh-swarm-mode',
  factory(require){
    const {createElement:h,Fragment,useEffect,useState,useId,useRef}=require('react')
    const {Switch,Modal,Button,IconChevronRightOutlineRegular:Chevron}=require('@deepseek-ai/dsh-client-ui-primitives/client')
    const key='dsh-swarm-mode',title='蜂群模式',label='开启蜂群模式'
    const css=[
      '.ds-swarm-row{display:flex;align-items:center;box-sizing:border-box;position:relative;width:100%;min-height:34px;padding:0 8px;gap:6px;border:0;border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-primary);font-family:inherit;font-size:13px;font-weight:400;line-height:20px;text-align:start}',
      'button.ds-swarm-row{cursor:pointer}.ds-swarm-row:disabled{opacity:.5;cursor:default}',
      '.ds-swarm-row:focus-visible,.ds-swarm-row:not(:disabled):not(:has(:disabled)):hover{background:var(--dsw-alias-interactive-bg-hover)}',
      '.ds-swarm-row>.ds-swarm-switch{position:static;flex:none}.ds-swarm-switch:after{content:"";position:absolute;inset:0;border-radius:var(--dsw-radius-md)}',
      '.ds-swarm-label{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.ds-swarm-state,.ds-swarm-icon{color:var(--dsw-alias-label-tertiary);flex:none}.ds-swarm-icon{width:12px;height:12px}',
      '.ds-swarm-help{margin:0;padding:4px 8px;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;overflow-wrap:anywhere}',
      '.ds-swarm-tag,.ds-swarm-controls,.ds-swarm-mini{display:inline-flex;align-items:center;white-space:nowrap;font-family:inherit;line-height:18px;font-size:12px;font-weight:400;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}',
      '.ds-swarm-controls .ds-swarm-mini,[data-activity-actions] .ds-swarm-mini{padding:2px 6px;width:auto;height:24px;margin:0;border:0;cursor:pointer;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary)}',
      '.ds-swarm-controls .ds-swarm-mini:hover,[data-activity-actions] .ds-swarm-mini:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}',
      '.ds-swarm-tag.pick{color:var(--dsw-alias-state-success-primary,#42ad80)}.ds-swarm-tag.notice,[data-activity-actions] .ds-swarm-mini.notice{color:var(--dsw-alias-state-warn-primary,#c68b32)}',
      '.ds-swarm-confirm{font-size:14px;line-height:1.6;overflow-wrap:anywhere}.ds-swarm-confirm p{margin:6px 0 0;color:var(--dsw-alias-label-secondary)}'
    ].join('\n')
    function apply(ctx){
      ctx.effect(()=>{
        const style=document.createElement('style')
        style.textContent=css
        document.head.append(style)
        return ()=>style.remove()
      },'swarm:menu')
      // Set and get must never share an in-flight promise: a read cannot acknowledge a write.
      const listeners=new Set()
      // Settings notifications are invalidations, never the authority for limits.
      // Re-read effective values from the host, including resets to defaults.
      const changes=new Set()
      function invalidate(){for(const fn of changes)fn()}
      ctx.inject(['remote'],scope=>{
        scope.effect(()=>scope.remote.$on('settings/document-updated',invalidate),'swarm:settings')
        scope.effect(()=>scope.remote.$on('llm/adapters-updated',invalidate),'swarm:models')
      })
      ctx.effect(()=>{
        window.addEventListener('focus',invalidate)
        return ()=>window.removeEventListener('focus',invalidate)
      },'swarm:focus')
      const generation=ctx.connection.generation
      if(generation)ctx.effect(()=>generation.subscribe(()=>{
        if(generation.getSnapshot()!==undefined)invalidate()
      }),'swarm:reconnect')

      // Only idempotent reads may ride out a cold start. A write (especially
      // remind) can already have reached the host when its response is lost.
      const delays=[180,450,1000,1800]
      async function request(id,method,payload={},current=()=>true){
        const controller=new AbortController()
        const timer=setTimeout(()=>controller.abort(),method==='remind'?15000:6000)
        try{
          const read=method==='get'||method==='status'
          let result
          for(let attempt=0;;attempt++){
            if(!current()||controller.signal.aborted)throw Error('读取已取消')
            try{
              result=await ctx.connection.rpc.call('/dsh-swarm-mode',method,
                {sessionId:id,...payload},controller.signal)
              if(!read||result?.value?.ready!==false||attempt>=delays.length)break
            }catch(err){
              const code=err?.message?.match(/transport failure for \/dsh-swarm-mode\/\w+: HTTP (404|405|503)$/)?.[1]
              if(!code||!read)throw err
              if(attempt>=delays.length)throw Error('蜂群接口未就绪（HTTP '+code+'），请检查插件是否已启用。')
            }
            await new Promise(resolve=>setTimeout(resolve,delays[attempt]))
          }
          if(!result?.ok||typeof result.value?.enabled!=='boolean')throw Error(result?.error?.message||'未能读取蜂群设置')
          if(method==='set'||method==='pause')for(const fn of listeners)fn(id)
          return result.value
        }finally{clearTimeout(timer)}
      }
      function useMode(id){
        const [state,set]=useState({busy:true}),seq=useRef(0)
        const writing=useRef(false),pending=useRef(false)
        function run(method,value){
          const change=method!=='get'
          if(writing.current){if(!change)pending.current=true;return}
          writing.current=change
          const turn=++seq.current
          set(s=>({...s,busy:change||s.enabled===undefined,error:null}))
          request(id,method,method==='get'?{}:{enabled:value},()=>turn===seq.current).then(
            mode=>{if(seq.current===turn)set({...mode,busy:false})},
            err=>{if(seq.current===turn)set({busy:false,error:err.message||'连接失败'})})
            .finally(()=>{
              if(!change)return
              writing.current=false
              if(turn===seq.current&&pending.current){pending.current=false;run('get')}
            })
        }
        useEffect(()=>{
          const update=()=>run('get')
          const sync=other=>{if(other===id&&!writing.current)update()}
          changes.add(update);listeners.add(sync);update()
          return ()=>{++seq.current;changes.delete(update);listeners.delete(sync)}
        },[id])
        return [state,run]
      }
      // All native section headers and rows for one Session share a single read.
      // No per-row timers, no observer while the native panel is unmounted.
      const feeds=new Map()
      function connect(id,listener){
        let feed=feeds.get(id)
        if(!feed){
          const subs=new Set()
          let timer,dirty=false,busy=false,disposed=false
          const read=async()=>{
            if(disposed)return
            if(busy){dirty=true;return}
            clearTimeout(timer)
            busy=true
            let result
            try{result=await request(id,'status',{},()=>!disposed&&!dirty)}
            catch(e){result={issue:e.message||'连接失败'}}
            busy=false
            if(disposed)return
            if(dirty){dirty=false;return void read()}
            feed.value=result
            for(const fn of subs)fn(result)
            if(result.enabled&&!result.paused){
              const tick=()=>{if(!document.hidden)read();else timer=setTimeout(tick,10000)}
              timer=setTimeout(tick,10000)
            }
          }
          const sync=other=>{if(other===id)read()}
          const refresh=()=>{if(feed.value?.enabled!==false)read()}
          changes.add(refresh)
          feed={subs,read,value:null,dispose(){
            disposed=true;clearTimeout(timer);changes.delete(refresh);listeners.delete(sync);feeds.delete(id)
          }}
          feeds.set(id,feed)
          listeners.add(sync)
          read()
        }
        feed.subs.add(listener)
        listener(feed.value)
        return ()=>{feed.subs.delete(listener);if(!feed.subs.size)feed.dispose()}
      }
      function useFeed(id){
        const [state,set]=useState(null)
        useEffect(()=>connect(id,set),[id])
        return state
      }
      const tag=(text,title,kind='')=>h('span',{className:'ds-swarm-tag '+kind,title},text)
      function Controls({sessionId:id}){
        const s=useFeed(id), [busy,setBusy]=useState(false), [err,setErr]=useState('')
        if(!s||s.enabled===false)return null
        async function pause(){
          if(busy)return
          setBusy(true);setErr('')
          try{await request(id,'pause',{enabled:!s.paused})}
          catch(e){setErr(e.message)}
          finally{setBusy(false)}
        }
        return h('span',{className:'ds-swarm-controls'},
          s.issue||err?h('button',{type:'button',className:'ds-swarm-mini',title:err||s.issue,
            onClick:()=>{setErr('');feeds.get(id)?.read()}},'蜂群 · 重试'):
          h('button',{type:'button',className:'ds-swarm-mini',onClick:pause,disabled:busy,
            title:s.paused?'恢复本会话的蜂群建议':'暂停建议和提醒，不中断已有任务',
            'aria-label':s.paused?'恢复蜂群建议':'暂停蜂群建议'},s.paused?'蜂群已暂停 · 恢复':s.depth===0?'委派已禁用 · 暂停':'蜂群 · 暂停'))
      }
      function Capacity({sessionId}){
        const s=useFeed(sessionId)
        if(s?.depth===0)return tag('委派已禁用','DSH 最大递归深度为 0')
        return s?.limit!=null?tag('占用 '+s.running+'/'+s.limit+' · 空位 '+s.free,'原生名额包括驻留、启动和停止中的成员，左侧数字是列表总数'):null
      }
      function Board({sessionId,useProjection}){
        const s=useFeed(sessionId),team=useProjection('agentTeam'),last=useRef(team)
        useEffect(()=>{
          if(last.current!==team){last.current=team;if(s?.enabled&&!s.paused)feeds.get(sessionId)?.read()}
        },[sessionId,team,s?.enabled,s?.paused])
        if(!s?.team||!team?.enabled||s.depth===0)return null
        const pending=s.review.filter(t=>!t.delivery).length
        return tag('候选 '+s.ids.length+(pending?' · 待核对 '+pending:''),
          '依赖未就绪 '+s.blocked+' · 写入冲突 '+s.collisions+' · 空位 '+s.free,pending?'notice':'')
      }

      // A native shell overlay survives a floating panel dismissal. The server binds
      // its short-lived confirmation to the original session, owner and revision.
      let dialog=null
      const watchers=new Set()
      function show(value){dialog=value;for(const cb of watchers)cb(value)}
      async function verify(id,t){
        if(dialog)return
        const body={taskId:t.id,revision:t.revision,ownerId:t.ownerId}
        const step={id,body,owner:t.ownerName,phase:'checking'}
        show(step)
        try{
          const result=await request(id,'inspect',body)
          if(dialog===step)show({...step,phase:'confirm',body:{...body,token:result.token}})
        }catch(e){if(dialog===step)show({...step,phase:'error',message:e.message})}
      }
      async function send(d){
        if(dialog!==d||d.phase!=='confirm')return
        show({...d,phase:'sending'})
        try{
          const result=await request(d.id,'remind',d.body)
          if(!result.accepted)throw Error('未确认投递，请查看收件箱')
          show({...d,phase:'done',message:'已送入收件箱。任务是否完成以共享任务板为准。'})
        }catch(e){show({...d,phase:'error',message:e.message||'请核对收件箱'})}
        finally{feeds.get(d.id)?.read()}
      }
      function Confirmation(){
        const [d,set]=useState(dialog)
        useEffect(()=>{watchers.add(set);set(dialog);return ()=>watchers.delete(set)},[])
        useEffect(()=>{
          if(d?.phase!=='confirm')return
          const timer=setTimeout(()=>{if(dialog===d)show({...d,phase:'error',message:'确认已过期，请重新核对'})},30000)
          return ()=>clearTimeout(timer)
        },[d])
        if(!d)return null
        const sending=d.phase==='sending',confirm=d.phase==='confirm'
        const close=()=>{if(!sending&&dialog===d)show(null)}
        return h(Modal,{open:true,onClose:close,title:'蜂群 · 核对成员',closeLabel:'关闭',tone:confirm?'warning':undefined,
          footer:h(Fragment,null,
            h(Button,{variant:'outline',disabled:sending,'data-modal-autofocus':true,onClick:close},d.message?'知道了':'取消'),
            confirm&&h(Button,{variant:'primary',onClick:()=>send(d)},'确认提醒'))},
          h('div',{className:'ds-swarm-confirm'},
            h('strong',null,d.body.taskId+' · '+d.owner+' · v'+d.body.revision),
            h('p',{role:d.phase==='error'?'alert':'status'},d.message||(sending?'正在投递…':confirm?
              '已分配至少 90 秒，未观察到成员激活。请先排除正在等输入或后台任务的情况。提醒可能唤醒成员并产生费用。':'正在核对任务版本与成员状态…'))))
      }
      function TaskAction({sessionId:id,itemId,status,useProjection}){
        const s=useFeed(id), team=useProjection('agentTeam')
        if(!s?.team||!team?.enabled||s.depth===0||!['running','waiting'].includes(status))return null
        const task=team.tasks.find(t=>t.id===itemId)
        if(!task||task.revision!==s.versions[itemId])return null
        const t=s.review.find(x=>x.id===itemId)
        if(t&&task.ownerId===t.ownerId&&status==='running'){
          if(t.delivery)return tag(t.delivery==='sent'?'已提醒':'查收件箱','当前版本不会重复发送')
          if(!t.canCheck)return tag('待核对','先检查空位、依赖和写入冲突','notice')
          return h('button',{type:'button',className:'ds-swarm-mini notice',onClick:()=>verify(id,t),
            title:'未观察到成员激活；先核对，再决定是否提醒','aria-label':'核对成员 '+itemId},'核对成员')
        }
        if(status!=='waiting')return null
        if(s.ids.includes(itemId))return tag('候选','依赖已满足，未检测到已申报的写入冲突；尚未派工','pick')
        const block=s.blockedTasks.find(x=>x.id===itemId)
        if(block)return tag('等依赖',block.by.length?'等待 '+block.by.join('、'):'依赖未就绪')
        const conflict=s.conflicts.find(x=>x.id===itemId)
        if(conflict)return tag('写入冲突',conflict.by.length?'与 '+conflict.by.join('、')+' 范围重叠':'任务板报告写入冲突','notice')
        return null
      }
      function Summary({sessionId,locked,openPane}){
        const [s]=useMode(sessionId)
        return h('button',{type:'button',role:'menuitem',className:'ds-swarm-row',
          'data-model-menu-pane':key,disabled:locked,onClick:()=>openPane({key,title})},
          h('span',{className:'ds-swarm-label'},title),
          h('span',{className:'ds-swarm-state'},s.error?'重试':s.busy?'…':s.enabled?(s.paused?'已暂停':'开启'):'关闭'),
          h(Chevron,{className:'ds-swarm-icon','aria-hidden':true}))
      }
      function SettingsLink({locked,dismiss,reportFailure}){
        // Do not reproduce the native picker or save a parallel settings document.
        function navigation(){
          try{
            const nav=ctx.get?.('pluginNavigation')
            const entries=ctx.slots.entriesOfSlot?.('plugins.item')
            if(entries&&!entries.some(e=>e.options?.id==='subagent'))return
            return typeof nav?.openItem==='function'?nav:undefined
          }catch{return undefined}
        }
        const help='请在 DSH 的「插件 → 子智能体」中设置'
        if(!navigation())return h('p',{className:'ds-swarm-help'},help)
        return h('button',{className:'ds-swarm-row',role:'menuitem',type:'button',disabled:locked,
          onClick:()=>{
            const nav=navigation()
            if(!nav)return reportFailure?.(help)
            try{dismiss?.();nav.openItem('subagent')}catch{reportFailure?.(help)}
          }},
          h('span',{className:'ds-swarm-label'},'打开 DSH 子智能体设置'),
          h(Chevron,{className:'ds-swarm-icon','aria-hidden':true}))
      }
      function modelLabel(s){
        if(s.depth===0)return '委派已禁用，蜂群不建议新派工。'
        if(s.model==='unavailable')return '请核对 DSH 选模设置'
        if(s.model==='native')return '模型由 DSH 管理'
        const mode=s.model==='parent'?'默认跟随父模型':'使用指定默认模型'
        if(!s.choice)return mode+' · 自主选模关闭'
        return mode+' · 已授权 '+s.authorized+' 项'+(s.registered===0?'（提供方未加载）':'')
      }
      function Pane({sessionId,locked,dismiss,reportFailure}){

        const [s,run]=useMode(sessionId),desc=useId()
        if(s.busy && s.enabled===undefined)return h('div',{className:'ds-swarm-row',role:'status'},'正在读取蜂群设置…')
        if(s.error)return h('div',null,h('p',{className:'ds-swarm-help',role:'alert'},s.error),
          h('button',{className:'ds-swarm-row',type:'button',onClick:()=>run('get')},'重新读取'))
        return h('div',null,
          h('div',{className:'ds-swarm-row'},h('span',{className:'ds-swarm-label'},label),
            h(Switch,{className:'ds-swarm-switch',label,checked:s.enabled===true,
              disabled:locked||s.busy,autoFocus:true,describedBy:desc,onChange:v=>run('set',v)})),
          s.ready===false&&h('p',{className:'ds-swarm-help',role:'status'},s.issue),
          s.ceiling!=null&&h('p',{className:'ds-swarm-help'},'DSH 并行上限 '+s.ceiling+(s.depth==null?'':' · 递归深度 '+s.depth),
            h('br'),modelLabel(s)),
          h(SettingsLink,{locked:locked||s.busy,dismiss,reportFailure}),
          s.enabled&&s.paused&&h('button',{type:'button',className:'ds-swarm-row',disabled:locked||s.busy,onClick:()=>run('pause',false)},'蜂群已暂停 · 恢复建议'),
          h('p',{id:desc,className:'ds-swarm-help'},'仅当前会话。按空位、依赖和写入范围建议分工，面板可核对成员。并行可能增加用量。'))
      }
      function root(Component){
        return function Entry(p){
          const child=p.useSession(s=>s.subagent!=null)
          const listed=p.useSessions(s=>s.byId[p.sessionId]?.origin==='subagent')
          return child||listed?null:h(Component,{...p,key:p.sessionId})
        }
      }
      // Extend only unused keys. Keep the native totals, rows, expander, and job controls.
      function attach(name,key,Component){
        ctx.slots.inject(name,()=>{
          if(ctx.slots.entriesOfSlot?.(name)?.some(e=>e.options?.key===key))return
          return ctx.slots.register({name,key,priority:100},root(Component))
        })
      }
      const header='conversation.session.panel.section.actions'
      attach(header,'environment',Controls)
      attach(header,'subagents',Capacity)
      attach(header,'shared-tasks',Board)
      attach('conversation.session.panel.activity.item.actions','shared-tasks',TaskAction)
      ctx.slots.inject('shell.overlay',()=>ctx.slots.register({name:'shell.overlay',id:key},Confirmation))
      const options='conversation.input.model.options',pane='conversation.input.model.pane'
      ctx.slots.inject(options,()=>ctx.slots.register({name:options,id:key,order:1},root(Summary)))
      ctx.slots.inject(pane,()=>ctx.slots.register({name:pane,key},root(Pane)))
    }
    return {inject:['slots','connection'],apply}
  }
})
