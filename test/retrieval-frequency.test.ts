import {test} from 'node:test';
import assert from 'node:assert/strict';
import {batchRelevance} from '../src/retrieval.js';
const before=(candidates:string[],terms:string[])=>{
 const lowered=candidates.map(text=>text.toLowerCase().normalize('NFKC'));
 const df=terms.map(term=>lowered.filter(text=>text.includes(term)).length);
 return lowered.map(text=>terms.reduce((sum,term,i)=>sum+(text.includes(term)
  ?Math.min(3,text.split(term).length-1)*Math.log(1+Math.max(1,candidates.length)/(1+df[i]!))*Math.min(6,term.length*.8):0),0));
};

test('capped term frequencies preserve exact scores and stable ordering',()=>{
 const candidates=['','aaaaa','aa aa aa aa aa','Missing term','ＡＣＴＩＶＥ＿ＳＰＥＣ 金额 金额','İ🙂İ🙂','x '.repeat(20000)+'tail'];
 for(const terms of [[],['aa'],['aa','aa','a'],['active_spec','金额','missing'],['i','🙂'],['x','tail'],['']]){
  const actual=batchRelevance(candidates,terms),expected=before(candidates,terms);
  assert.deepEqual(actual,expected);
  const order=(scores:number[])=>scores.map((score,i)=>({score,i})).sort((a,b)=>b.score-a.score).map(r=>r.i);
  assert.deepEqual(order(actual),order(expected));
 }
 assert.deepEqual(batchRelevance([],['x']),[]);
});
