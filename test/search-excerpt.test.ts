import {test} from 'node:test';
import assert from 'node:assert/strict';
import {searchExcerpt} from '../src/retrieval.js';
import {fixture} from './helpers.js';

test('archive excerpts locate matches in original text despite Unicode lowercase expansion',()=>{
 const text='İ🙂 '.repeat(1000)+'TARGET_921: preserve 317.'+' trailing'.repeat(100);
 const excerpt=searchExcerpt(text,['target_921']);
 assert.ok(excerpt.includes('TARGET_921: preserve 317.'));
 assert.ok(text.includes(excerpt));assert.equal(Buffer.from(excerpt).toString(),excerpt);
 const regexLiteral='İ'.repeat(1000)+'foo[bar].js exact';
 assert.ok(searchExcerpt(regexLiteral,['foo[bar].js']).includes('foo[bar].js exact'));
});

test('archive search returns the matching original evidence after a long Unicode prefix',t=>{
 const f=fixture();t.after(()=>f.close());
 const text='İ🙂 '.repeat(1000)+'TARGET_921: preserve 317.'+' trailing'.repeat(100);
 const artifact=f.store.artifact(f.session.id,'original evidence',text);
 const result=f.store.search(f.session.id,'TARGET_921',1);
 assert.equal(result.length,1);assert.equal(result[0]!.id,artifact.id);
 assert.match(result[0]!.excerpt,/TARGET_921: preserve 317/);
 assert.ok(text.includes(result[0]!.excerpt));
 assert.equal(f.store.getArtifact(f.session.id,artifact.id).text,text);
});

test('archive excerpt boundaries preserve complete surrogate pairs and literal original text',()=>{
 const text='x'.repeat(101)+'🙂'+'x'.repeat(98)+'TARGET'+'y'.repeat(800);
 const excerpt=searchExcerpt(text,['target']);
 assert.equal(Buffer.from(excerpt).toString(),excerpt);assert.ok(text.includes(excerpt));
 const tail='start'+'x'.repeat(694)+'🙂tail';
 const cropped=searchExcerpt(tail,['start']);assert.equal(Buffer.from(cropped).toString(),cropped);assert.ok(tail.startsWith(cropped));
});
