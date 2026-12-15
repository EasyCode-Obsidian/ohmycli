import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';
import {TokenCounter} from '../src/tokens.js';

test('exact-label search returns complete bounded evidence and keeps ranked alternatives', async t => {
  const f=fixture(); t.after(()=>f.close());
  const text=JSON.stringify([{executable:'node',args:['-e','console.log(1)'],cwd:'.',timeout_ms:1000}]);
  const artifact=f.store.artifact(f.session.id,'verification commands',text);
  f.store.event(f.session.id,'note',{text:'verification commands were saved'});
  const other=f.store.createSession('other');
  f.store.artifact(other.id,'verification commands','SECRET_OTHER_SESSION');
  const expected=f.store.search(f.session.id,'"verification commands"',10);
  const result=JSON.parse((await f.harness.tools.execute('memory_search',{query:'"VERIFICATION COMMANDS"',limit:10})).inline);
  assert.equal(result.truncated,undefined);
  assert.deepEqual(result.data.map((x:any)=>x.id),expected.map(x=>x.id));
  assert.equal(result.data[0].text,text);
  assert.equal(result.data[0].complete,true);
  assert.equal(result.data[0].checksRef,artifact.id);
  assert.equal(result.data[0].excerpt,undefined);
  assert.ok(!JSON.stringify(result).includes('SECRET_OTHER_SESSION'));
  const broad=JSON.parse((await f.harness.tools.execute('memory_search',{query:'verification',limit:10})).inline);
  assert.equal(broad.data[0].complete,undefined);
  f.store.artifact(f.session.id,'large evidence','0123456789 '.repeat(2000));
  const large=JSON.parse((await f.harness.tools.execute('memory_search',{query:'"large evidence"',limit:10})).inline);
  assert.equal(large.data[0].complete,undefined);
  assert.equal(typeof large.data[0].excerpt,'string');
});

test('complete search evidence uses at most two inline budgets and falls back intact', async t => {
  const f=fixture([], {inlineToolTokens:256}); t.after(()=>f.close());
  const tokens=new TokenCounter();
  const text='alpha beta gamma delta '.repeat(70);
  f.store.artifact(f.session.id,'bounded note',text);
  const response=await f.harness.tools.execute('memory_search',{query:'"bounded note"',limit:1});
  const result=JSON.parse(response.inline);
  assert.equal(result.data[0].text,text);
  assert.equal(result.data[0].complete,true);
  assert.ok(tokens.count(response.inline)>256);
  assert.ok(tokens.count(response.inline)<=512);
  f.store.artifact(f.session.id,'costly note','alpha beta gamma delta '.repeat(200));
  const fallback=JSON.parse((await f.harness.tools.execute('memory_search',{query:'"costly note"',limit:1})).inline);
  assert.equal(fallback.data[0].complete,undefined);
  assert.equal(typeof fallback.data[0].excerpt,'string');
});
