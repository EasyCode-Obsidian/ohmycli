import {test} from 'node:test';
import assert from 'node:assert/strict';
import {getEncoding} from 'js-tiktoken';
import {TokenCounter} from '../src/tokens.js';

for(const encoding of ['o200k_base','cl100k_base'] as const) test(encoding+' count and clipping match the reference encoder',()=>{
 const reference=getEncoding(encoding),tokens=new TokenCounter(encoding);
 const texts=['','hello world','中文、日语かな、한국어🙂👩‍💻','İ ı ß e\u0301 é\r\n\t','<|endoftext|> <|fim_prefix|>',
  '\uFEFFleading BOM','unpaired \uD800 surrogate \uDC00','export function f(x) { return x?.a ?? 42; }\n',
  '验证🙂 line 1234567890\r\n'.repeat(300)];
 for(const text of texts){
  const ids=reference.encode(text,[],[]);
  assert.equal(tokens.count(text),ids.length);
  assert.equal(tokens.count({text}),reference.encode(JSON.stringify({text}),[],[]).length);
  for(const budget of [0,1,7,31,256,4096]){
   const expected=budget<=0?'':ids.length<=budget?text:reference.decode(ids.slice(0,budget)).replace(/\uFFFD+$/u,'');
   assert.equal(tokens.clip(text,budget),expected);
  }
 }
});
