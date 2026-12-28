import { homedir } from 'node:os'
import { join } from 'node:path'
import { existsSync, mkdirSync, writeFileSync, unlinkSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { nextBatch } from './plan.js'

export const inject = ['connection','systemPrompt','agentTeams','subagents']
const valid = id => typeof id==='string' && /^[a-zA-Z0-9_:-]{1,160}$/.test(id)
const fail = message => ({ok:false,error:{code:'swarm/unavailable', message,details:{}}})

export function apply(ctx) {
  const dir=join(process.env.DSH_HOME || join(homedir(),'.dsh'),'swarm-mode','sessions')
  const flag=id=>join(dir,createHash('sha256').update(id).digest('hex')+'.on')
  // A flag per root avoids competing writes to a global settings file. No prompts are saved.
  ctx.connection.rpc.handle('/dsh-swarm-mode',async(method,payload,signal,peer)=>{
    if(peer?.principal?.kind!=='owner')return fail('需要本机所有者权限')
    const id=payload?.sessionId
    if(!valid(id) || !['get','set'].includes(method))return fail('会话或操作无效')
    const file=flag(id)
    try {
      signal?.throwIfAborted()
      if(method==='set'){
        if(typeof payload.enabled!=='boolean')return fail('开关值无效')
        if(payload.enabled){
          mkdirSync(dir,{recursive:true})
          if(!existsSync(file))writeFileSync(file,'1\n',{flag:'wx',mode:0o600})
        }else if(existsSync(file))unlinkSync(file)
      }
      const enabled=existsSync(file)
      if(method==='set' && enabled!==payload.enabled)return fail('未能确认设置')
      return {ok:true,value:{enabled}}
    }catch{return fail('暂时无法保存蜂群设置，请重试')}
  })
  // Context is scoped to the current assembly, not a permanent system section.
  // Recheck the live root, capacity and task views on every assembly, not on a timer.
  ctx.systemPrompt.context({
    name:'swarm:dispatch',order:245,interpolate:false,required:true,
    text:({agent})=>{
      const id=agent?.session?.id
      if(!valid(id))return ''
      try{
        if(!existsSync(flag(id)) || ctx.subagents.rootOf(agent)!==agent)return ''
        const cap=ctx.subagents.capacityOf(agent)
        const team=ctx.agentTeams.isEnabled(agent)
        const plan=nextBatch(team?ctx.agentTeams.listTasks(agent):[],cap)
        const hints=[
          '蜂群模式（仅本步主会话、仅当前目标）：简单或串行任务自己做。独立探索、分文件实现、关键结论反证有收益才并行；保留主线，不重复派工。遵守当前权限、预算和用户限制。',
          '复用合适的成员；独立任务用 subagent，需继承上下文才用 subagent_fork。仅从可用模型中选择。要求成员回报可复核证据，合并前检查差异与测试。',
          '子代理占用 '+cap.running+'/'+cap.limit+'，新增空位 '+plan.free+'。'+(plan.free===0?'不要新开；核对 list_agents，主线可先自行推进。':'容量是快照，不是派满的目标。')
        ]
        if(team){
          hints.push('并行时用共享任务注明 blocked_by、write_scopes；按最新 revision 认领。分配或解阻不会唤醒成员，需其继续时用 send_message。不要仅为等任务板更新而 wait_agent。')
          if(plan.ids.length)hints.push('可并行候选（仅限本轮相关，非锁，先核对范围）：'+plan.ids.join(', '))
          if(plan.collisions || plan.blocked)hints.push('跳过写入冲突 '+plan.collisions+'，依赖未就绪 '+plan.blocked+'。')
        }else hints.push('共享任务板已关闭；使用独立分工与消息，不改团队开关。')
        return hints.join('\n')
      }catch{return ''} // never prevent an ordinary model request
    }
  })
}
