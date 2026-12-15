import { existsSync } from 'node:fs';
import { createTwoFilesPatch } from 'diff';
import { Store, newId, digest } from './store.js';
import { Workspace } from './workspace.js';
import { HarnessError, type ChangeSet } from './types.js';

export class ChangeJournal {
  constructor(readonly store: Store, readonly workspace: Workspace, readonly sessionId: string) {}
  private content(path: string): string | null {
    const target = this.workspace.path(path);
    return existsSync(target) ? this.workspace.read(path).text : null;
  }
  async perform<T>(operation: string, paths: string[], action: () => T | Promise<T>, undoOf: string | null = null): Promise<{ value: T; changeId: string | null }> {
    const unique = [...new Set(paths.map(path => this.workspace.relative(path)))];
    if (!unique.length) return { value: await action(), changeId: null };
    const before = unique.map(path => ({ path, text: this.content(path) }));
    const change: ChangeSet = { id: newId('change'), sessionId: this.sessionId, operation, createdAt: new Date().toISOString(), status: 'pending', undoOf,
      files: before.map(file => ({ path: file.path, beforeArtifact: file.text === null ? null : this.store.artifact(this.sessionId, `before ${file.path}`, file.text).id,
        beforeHash: file.text === null ? null : digest(file.text), afterArtifact: null, afterHash: null })) };
    this.store.saveChange(change);
    let succeeded = false;
    try { const value = await action(); succeeded = true; return { value, changeId: change.id }; }
    finally {
      let modified = false;
      for (const file of change.files) {
        const after = this.content(file.path);
        file.afterHash = after === null ? null : digest(after);
        file.afterArtifact = after === null ? null : this.store.artifact(this.sessionId, `after ${file.path}`, after).id;
        modified ||= file.beforeHash !== file.afterHash;
      }
      change.status = modified ? 'applied' : succeeded ? 'unchanged' : 'failed';
      this.store.saveChange(change);
      this.store.event(this.sessionId, 'file_change', { id: change.id, operation, status: change.status, paths: unique });
    }
  }
  diff(id: string): { change: ChangeSet; diff: string } {
    const change = this.store.getChange(this.sessionId, id);
    const diff = change.files.map(file => createTwoFilesPatch(`a/${file.path}`, `b/${file.path}`,
      file.beforeArtifact ? this.store.getArtifact(this.sessionId, file.beforeArtifact).text : '',
      file.afterArtifact ? this.store.getArtifact(this.sessionId, file.afterArtifact).text : '', '', '', { context: 3 })).join('\n');
    return { change, diff };
  }
  async undo(id: string): Promise<{ restored: string[]; changeId: string | null }> {
    const original = this.store.getChange(this.sessionId, id);
    if (original.status !== 'applied') throw new HarnessError('CHANGE_NOT_APPLIED', 'Only an applied change can be undone');
    const desired = original.files.map(file => {
      const current = this.content(file.path);
      const hash = current === null ? null : digest(current);
      if (hash !== file.afterHash) throw new HarnessError('VERSION_CONFLICT', `Cannot undo: ${file.path} changed after this operation`);
      return { path: file.path, current, before: file.beforeArtifact ? this.store.getArtifact(this.sessionId, file.beforeArtifact).text : null };
    });
    const result = await this.perform('change_undo', desired.map(file => file.path), () => {
      this.applyContents(desired.map(file => ({ path: file.path, before: file.current, after: file.before })));
      original.status = 'undone'; this.store.saveChange(original);
      return desired.map(file => file.path);
    }, original.id);
    return { restored: result.value, changeId: result.changeId };
  }
  /** Prevalidated batch; rollback touches only versions written by this batch. */
  applyContents(files: Array<{ path: string; before: string | null; after: string | null }>): void {
    for (const file of files) if (this.content(file.path) !== file.before) throw new HarnessError('VERSION_CONFLICT', `${file.path} changed before the batch could start`);
    const applied: typeof files = [];
    const apply = (path: string, from: string | null, to: string | null): void => {
      if (to === null) { if (from !== null) this.workspace.remove(path, digest(from), false, false); }
      else this.workspace.write(path, to, from === null ? null : digest(from));
    };
    try {
      for (const file of files) { apply(file.path, file.before, file.after); applied.push(file); }
    } catch (error) {
      const rollbackErrors: string[] = [];
      for (const file of applied.reverse()) {
        try {
          if (this.content(file.path) !== file.after) throw new Error('Changed externally');
          apply(file.path, file.after, file.before);
        } catch { rollbackErrors.push(file.path); }
      }
      if (rollbackErrors.length) throw new HarnessError('BATCH_ROLLBACK_INCOMPLETE', `Inspect these files before continuing: ${rollbackErrors.join(', ')}`);
      throw error;
    }
  }
}
