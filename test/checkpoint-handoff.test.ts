import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture, reply, call} from './helpers.js';

test('tool-only checkpoints retain evidence without inventing handoff or disabling initial plan', t => {
  for (const text of ['', '   ']) {
    const f = fixture(); t.after(() => f.close());
    f.session.state.focus = 'Implement policy with archived constraints';
    f.harness.context.append(f.session, {kind:'assistant', reply:reply(text, [call('read', 'file_read', {path:'policy.txt'})])});
    f.harness.context.append(f.session, {kind:'tool', callId:'read', text:JSON.stringify({ok:true, data:{content:'EARLY_RULE_94'}})});
    f.harness.checkpoint();
    assert.equal(f.session.state.handoff, '');
    assert.ok(f.store.search(f.session.id, 'EARLY_RULE_94').length);
    assert.ok(JSON.stringify(JSON.parse(f.session.frame.snapshot)).includes('file_read(policy.txt)'));
    const schema = f.harness.context.advertisedTools(f.session, f.harness.tools.definitions()).find(x => x.name === 'workspace_apply')!.parameters as any;
    assert.deepEqual(schema.properties.task_state.anyOf.find((x:any) => x.type === 'object').required, ['plan','open_questions']);
  }
});

test('checkpoints preserve actual response fallback and explicit handoff', t => {
  for (const explicit of ['', 'Keep the corrected rule and unresolved question']) {
    const f = fixture(); t.after(() => f.close());
    f.session.state.handoff = explicit;
    f.harness.context.append(f.session, {kind:'assistant', reply:reply('Verified policy; next review the correction')});
    f.harness.checkpoint();
    if (explicit) assert.equal(f.session.state.handoff, explicit);
    else {
      assert.ok(f.session.state.handoff.startsWith('Previous response (excerpt; full phase in '));
      assert.ok(f.session.state.handoff.endsWith('Verified policy; next review the correction'));
    }
  }
});
