window.__ModuleLoader__.load({
  id:'dsh-swarm-mode',
  factory(require){
    const {createElement:h,useEffect,useState,useId,useRef}=require('react')
    const {Switch,IconChevronRightOutlineRegular:Chevron}=require('@deepseek-ai/dsh-client-ui-primitives/client')
    const key='dsh-swarm-mode',title='蜂群模式',label='开启蜂群模式'
    const css=[
      '.ds-swarm-row{display:flex;align-items:center;box-sizing:border-box;position:relative;width:100%;min-height:34px;padding:0 8px;gap:6px;border:0;border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-primary);font-family:inherit;font-size:13px;font-weight:400;line-height:20px;text-align:start}',
      'button.ds-swarm-row{cursor:pointer}.ds-swarm-row:disabled{opacity:.5;cursor:default}',
      '.ds-swarm-row:focus-visible,.ds-swarm-row:not(:disabled):not(:has(:disabled)):hover{background:var(--dsw-alias-interactive-bg-hover)}',
      '.ds-swarm-row>.ds-swarm-switch{position:static;flex:none}.ds-swarm-switch:after{content:"";position:absolute;inset:0;border-radius:var(--dsw-radius-md)}',
      '.ds-swarm-label{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.ds-swarm-state,.ds-swarm-icon{color:var(--dsw-alias-label-tertiary);flex:none}.ds-swarm-icon{width:12px;height:12px}',
      '.ds-swarm-help{margin:0;padding:4px 8px;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;overflow-wrap:anywhere}'
    ].join('\n')
    function apply(ctx){
      ctx.effect(()=>{
        const style=document.createElement('style')
        style.textContent=css
        document.head.append(style)
        return ()=>style.remove()
      },'swarm:menu')
      const requests=new Map()
      async function request(id,method,enabled){
        const controller=new AbortController()
        const timer=setTimeout(()=>controller.abort(),5000)
        try{
          const result=await ctx.connection.rpc.call('/dsh-swarm-mode',method,
            method==='get'?{sessionId:id}:{sessionId:id,enabled},controller.signal)
          if(!result?.ok || typeof result.value?.enabled!=='boolean') throw Error(result?.error?.message||'未能读取蜂群设置')
          return result.value.enabled
        }finally{clearTimeout(timer)}
      }
      function useMode(id){
        const [state,set]=useState({busy:true})
        const live=useRef(true)
        function run(method,value){
          set(s=>({...s,busy:true,error:null}))
          const job=requests.get(id) || request(id,method,value)
          requests.set(id,job)
          job.then(enabled=>{if(live.current)set({enabled,busy:false})},
            err=>{if(live.current)set({busy:false,error:err.message||'连接失败'})})
            .finally(()=>{if(requests.get(id)===job)requests.delete(id)})
        }
        useEffect(()=>{live.current=true;run('get');return ()=>{live.current=false}},[id])
        return [state,run]
      }
      function Summary({sessionId,locked,openPane}){
        const [s]=useMode(sessionId)
        return h('button',{type:'button',role:'menuitem',className:'ds-swarm-row',
          'data-model-menu-pane':key,disabled:locked,onClick:()=>openPane({key,title})},
          h('span',{className:'ds-swarm-label'},title),
          h('span',{className:'ds-swarm-state'},s.error?'重试':s.busy?'…':s.enabled?'开启':'关闭'),
          h(Chevron,{className:'ds-swarm-icon','aria-hidden':true}))
      }
      function Pane({sessionId,locked}){
        const [s,run]=useMode(sessionId),desc=useId()
        if(s.busy && s.enabled===undefined)return h('div',{className:'ds-swarm-row',role:'status'},'正在读取蜂群设置…')
        if(s.error)return h('div',null,h('p',{className:'ds-swarm-help',role:'alert'},s.error),
          h('button',{className:'ds-swarm-row',type:'button',onClick:()=>run('get')},'重新读取'))
        return h('div',null,
          h('div',{className:'ds-swarm-row'},h('span',{className:'ds-swarm-label'},label),
            h(Switch,{className:'ds-swarm-switch',label,checked:s.enabled===true,
              disabled:locked||s.busy,autoFocus:true,describedBy:desc,onChange:v=>run('set',v)})),
          h('p',{id:desc,className:'ds-swarm-help'},'根据空闲子智能体和任务依赖建议并行分工，避开写入冲突。仅对当前会话生效，可能增加 token 用量。'))
      }
      function root(Component){
        return function Entry(p){
          const child=p.useSession(s=>s.subagent!=null)
          const listed=p.useSessions(s=>s.byId[p.sessionId]?.origin==='subagent')
          return child||listed?null:h(Component,{...p,key:p.sessionId})
        }
      }
      const options='conversation.input.model.options',pane='conversation.input.model.pane'
      ctx.slots.inject(options,()=>ctx.slots.register({name:options,id:key,order:1},root(Summary)))
      ctx.slots.inject(pane,()=>ctx.slots.register({name:pane,key},root(Pane)))
    }
    return {inject:['slots','connection'],apply}
  }
})
