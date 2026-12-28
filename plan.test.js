import test from 'node:test'
import assert from 'node:assert/strict'
import {nextBatch} from './plan.js'

const task = (i, scope, fields = {}) => ({
  id: 'task-' + i, status: 'pending', ready: true,
  writeScopes: scope ? [scope] : [], ...fields
})
const batch = (tasks, running = 0, limit = 4) => nextBatch(tasks, {running, limit})

test('prioritizes tasks with downstream blockers and respects free slots', () => {
  const tasks = [task(1), task(2), task(3, null, {ready:false, blockedBy:['task-2']})]
  assert.deepEqual(batch(tasks, 3).ids, ['task-2'])
  assert.deepEqual(batch(tasks, 5).ids, [])
  assert.equal(batch(tasks).blocked, 1)
})
test('excludes overlapping writes across active tasks and within a batch', () => {
  const tasks = [task(1, 'src', {status:'in_progress'}), task(2, 'SRC/file.js'),
    task(3, 'docs'), task(4, 'Docs/index.md'), task(5, 'src-extra')]
  assert.deepEqual(batch(tasks).ids, ['task-3','task-5'])
  assert.equal(batch(tasks).collisions, 2)
})
test('skips assigned tasks, native write warnings, invalid IDs and completed work', () => {
  assert.deepEqual(batch([task(1,null,{ownerId:'member'}), task(2,null,{status:'completed'}),
    task(3,null,{writeScopeWarnings:['overlap']}), task('bad'), task(5)]).ids, ['task-5'])
})
test('follows all native slots, supports disabled delegation and rejects invalid capacity', () => {
  const tasks=Array.from({length:40},(_,i)=>task(i+1))
  for(const n of [1,5,13,27,99])assert.equal(batch(tasks,0,n).ids.length,Math.min(n,tasks.length))
  assert.deepEqual(nextBatch(tasks,{running:1,limit:7},{canDelegate:false}).ids,[])
  assert.throws(()=>batch([], -1), /invalid capacity/)
})
