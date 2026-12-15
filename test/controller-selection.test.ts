import {test} from 'node:test';
import assert from 'node:assert/strict';
import {AgentController} from '../src/controller.js';
import {fixture} from './helpers.js';

test('startup loads only selected session and preserves latest-provider, explicit and archived selection',async t=>{
 const f=fixture();t.after(()=>f.close());
 const same=f.store.createSession(f.provider.identity),foreign=f.store.createSession('other'),archived=f.store.createSession(f.provider.identity);
 archived.archived=true;f.store.saveSession(archived);
 for(const [s,date] of [[f.session,'2020-01-01'],[same,'2021-01-01'],[foreign,'2022-01-01'],[archived,'2023-01-01']] as const)f.store.db.prepare('UPDATE sessions SET updated_at=? WHERE id=?').run(date,s.id);
 const get=f.store.getSession.bind(f.store),loads:string[]=[];
 f.store.getSession=id=>{loads.push(id);return get(id);};
 const automatic=new AgentController(f.store,f.config,()=>f.provider);
 assert.equal(automatic.selectedId,same.id);assert.deepEqual(loads,[same.id]);await automatic.close();
 loads.length=0;
 const explicit=new AgentController(f.store,f.config,()=>f.provider,f.session.id);
 assert.equal(explicit.selectedId,f.session.id);assert.deepEqual(loads,[f.session.id]);await explicit.close();
 loads.length=0;
 const restored=new AgentController(f.store,f.config,()=>f.provider,archived.id);
 assert.equal(restored.selectedId,archived.id);assert.deepEqual(loads,[archived.id]);await restored.close();
 assert.throws(()=>new AgentController(f.store,f.config,()=>f.provider,foreign.id),{code:'PROVIDER_MISMATCH'});
 assert.throws(()=>new AgentController(f.store,f.config,()=>f.provider,'missing'),{code:'SESSION_NOT_FOUND'});
 const legacy=JSON.parse(f.store.db.prepare('SELECT data FROM sessions WHERE id=?').get(same.id)!.data as string);
 delete legacy.archived;f.store.db.prepare('UPDATE sessions SET data=? WHERE id=?').run(JSON.stringify(legacy),same.id);
 const normalized=new AgentController(f.store,f.config,()=>f.provider);assert.equal(normalized.selectedId,same.id);await normalized.close();
 const alternate={...f.provider,identity:'no-existing-match',kind:f.provider.kind,generate:f.provider.generate.bind(f.provider)};
 const fresh=new AgentController(f.store,f.config,()=>alternate);assert.equal(get(fresh.selectedId).providerIdentity,alternate.identity);await fresh.close();
});
