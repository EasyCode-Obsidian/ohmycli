import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture,reply} from './helpers.js';
import type {Metrics} from '../src/types.js';

test('presearch cache diagnostics compare actual inference attempts, not intermediate prepares',async t=>{
 const f=fixture([reply('Found'),reply('Checked')]);t.after(()=>f.close());
 f.harness.workspace.mkdir('docs',true);f.harness.workspace.write('docs/rule.txt','ACTIVE_SPEC keep public API',null);
 const metrics:Metrics[]=[];
 await f.harness.run('Search docs/ for ACTIVE_SPEC.',{onMetrics:m=>metrics.push(m)});
 assert.equal(metrics[0]!.cache!.compared,false);
 assert.equal(metrics[0]!.cache!.reusableInputTokensEstimate,0);
 const previous=f.provider.requests[0]!;
 await f.harness.run('Search docs/ for ACTIVE_SPEC.',{onMetrics:m=>metrics.push(m)});
 const cache=metrics[1]!.cache!;
 assert.equal(cache.compared,true);
 assert.equal(cache.appendOnly,true);
 const sent=f.provider.requests[1]!;
 assert.deepEqual(sent.items.slice(0,previous.items.length),previous.items);
 // The reusable estimate must stop at the previous sent request, not include
 // its answer, the second user directive or the second presearch notice.
 const noItems=f.harness.context.requestTokens({...previous,items:[]})-64;
 const common=previous.items.reduce((sum,item)=>sum+f.harness.context.itemTokens(item),0);
 assert.equal(cache.reusableInputTokensEstimate,noItems+common);
});
