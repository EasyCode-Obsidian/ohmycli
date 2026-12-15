import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers.js';
import {blockSource} from './fixtures/source-pages.js';

test('ordinary document reads use available space instead of clipping at the former tool preview limit', async context => {
  const sample = fixture();
  context.after(() => sample.close());
  sample.harness.workspace.write('document.txt', blockSource, null);
  const result = await sample.harness.tools.execute('file_read', { path: 'document.txt', limit: 20_000 });
  const data = JSON.parse(result.inline).data;
  assert.ok(sample.harness.tokens.count(result.inline) > 1400);
  assert.equal(data.content, blockSource);
  assert.equal(data.nextOffset, null);
});

test('bounded complete first pages avoid a remainder without exceeding explicit read ranges',async t=>{
 const f=fixture([], { inlineToolTokens: 1400 });t.after(()=>f.close());
 f.harness.workspace.write('code.mjs',blockSource,null);
 const args={path:'code.mjs',start_line:null,end_line:null,offset:null,limit:20000};
 const complete=await f.harness.tools.execute('file_read',args),data=JSON.parse(complete.inline).data;
 assert.equal(data.content,blockSource);assert.equal(data.nextOffset,null);
 assert.ok(f.harness.tokens.count(complete.inline)<=f.config.inlineToolTokens*2);
 f.harness.workspace.write('document.txt',blockSource,null);
 const document=await f.harness.tools.execute('file_read',{...args,path:'document.txt'});
 const excerpt=JSON.parse(document.inline).data;
 assert.ok(f.harness.tokens.count(document.inline)<=f.config.inlineToolTokens);
 assert.equal(JSON.parse(document.full).data.content,blockSource);
 assert.equal(excerpt.content,blockSource.slice(0,excerpt.nextOffset));
 const rest=await f.harness.tools.execute('file_read',{...args,path:'document.txt',offset:excerpt.nextOffset});
 assert.equal(excerpt.content+JSON.parse(rest.inline).data.content,blockSource);
 for(const options of [{...args,limit:4000},{...args,offset:50}]){
  const output=await f.harness.tools.execute('file_read',options),page=JSON.parse(output.inline).data;
  assert.ok(f.harness.tokens.count(output.inline)<=f.config.inlineToolTokens);
  assert.equal(page.content,blockSource.slice(options.offset??0,(options.offset??0)+page.content.length));
  assert.ok(page.content.length<=options.limit);
 }
 f.harness.workspace.write('large.txt',blockSource.repeat(5),null);
 const large=await f.harness.tools.execute('file_read',{...args,path:'large.txt'});
 assert.ok(f.harness.tokens.count(large.inline)<=f.config.inlineToolTokens);
 assert.ok(JSON.parse(large.inline).data.nextOffset>0);
});
