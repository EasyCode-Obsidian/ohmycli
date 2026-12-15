import {test} from 'node:test';
import assert from 'node:assert/strict';
import {searchTerms} from '../src/retrieval.js';
import {fixture} from './helpers.js';

test('sentence-final identifiers retrieve archived text while internal path and version dots remain',t=>{
  const f=fixture();t.after(()=>f.close());
  const saved=f.store.artifact(f.session.id,'prior decision','CONTRACT_728 supports version 1.2.3 in src/policy.mjs');
  assert.deepEqual(searchTerms('CONTRACT_728.'),['contract_728']);
  assert.deepEqual(searchTerms('Inspect src/policy.mjs. Version 1.2.3.'),['inspect','src/policy.mjs','version','1.2.3']);
  assert.equal(f.store.search(f.session.id,'CONTRACT_728.')[0]?.id,saved.id);
  assert.equal(f.store.search(f.session.id,'"CONTRACT_728."').length,0);
  const literal=f.store.artifact(f.session.id,'literal','CONTRACT_728.');
  assert.equal(f.store.search(f.session.id,'"CONTRACT_728."')[0]?.id,literal.id);
});
