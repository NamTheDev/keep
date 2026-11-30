import {test,expect} from 'bun:test';
import {SyncDatabase} from '../server/sync/database';
import {blankNote} from '../src/features/notes/data';
import {issueSecret,digestSecret,validSecret,matchesSecret} from '../server/sync/credentials';

test('credentials are random, correctly shaped and verified by digest',()=>{
  const a=issueSecret('kp'),b=issueSecret('kp');expect(a).not.toBe(b);
  expect(validSecret(a,'kp')).toBe(true);expect(matchesSecret(a,digestSecret(a))).toBe(true);
  expect(matchesSecret(b,digestSecret(a))).toBe(false);
});
test('pairing revocation invalidates children, not owner or another workspace',()=>{
  const db=new SyncDatabase(':memory:');
  try{
    const a=db.createWorkspace(),b=db.createWorkspace(),grant=db.issuePairing(a.secret);
    const phone=db.pair(grant.token),tablet=db.pair(grant.token);
    expect(db.authenticate(phone.secret)?.workspaceId).toBe(a.workspaceId);
    expect(db.revokePairing(b.secret,grant.id)).toEqual([]);
    expect(db.revokePairing(a.secret,grant.id)).toContain(phone.deviceId);
    expect(db.authenticate(phone.secret)).toBeNull();expect(db.authenticate(tablet.secret)).toBeNull();
    expect(db.authenticate(a.secret)?.owner).toBe(true);
    expect(()=>db.pair(grant.token)).toThrow();
  }finally{db.close();}
});
test('atomic mutation, repeat acknowledgement, and disjoint changes',()=>{
  const db=new SyncDatabase(':memory:');
  try{
    const a=db.createWorkspace(),b=db.pair(db.issuePairing(a.secret).token),n=blankNote();
    const op={operationId:crypto.randomUUID(),noteId:n.id,baseRevision:0,value:n};
    const first=db.apply(a.secret,op);
    expect(first.type).toBe('ack');expect(db.apply(a.secret,op)).toEqual(first);
    expect(db.apply(a.secret,{...op,value:{...n,title:'different'}}).type).toBe('error');
    if(first.type!=='ack')throw Error('missing ack');
    const base=first.note.value!;
    const left=db.apply(a.secret,{...op,operationId:crypto.randomUUID(),baseRevision:first.note.revision,value:{...base,title:'Left'}});
    expect(left.type).toBe('ack');
    const right=db.apply(b.secret,{...op,operationId:crypto.randomUUID(),baseRevision:first.note.revision,value:{...base,body:'Right'}});
    expect(right.type).toBe('ack');
    if(right.type==='ack'){expect(right.note.value?.title).toBe('Left');expect(right.note.value?.body).toBe('Right');}
    const outsider=db.createWorkspace();
    expect(db.apply(outsider.secret,{...op,operationId:crypto.randomUUID(),baseRevision:first.note.revision}).type).toBe('conflict');
  }finally{db.close();}
});
test('permanent deletion cannot be resurrected by stale edits',()=>{
  const db=new SyncDatabase(':memory:');
  try{
    const a=db.createWorkspace(),n=blankNote();
    const op={operationId:crypto.randomUUID(),noteId:n.id,baseRevision:0,value:n};
    const first=db.apply(a.secret,op);if(first.type!=='ack')throw Error('missing ack');
    const del=db.apply(a.secret,{...op,operationId:crypto.randomUUID(),baseRevision:first.note.revision,value:null});
    expect(del.type).toBe('ack');
    const stale=db.apply(a.secret,{...op,operationId:crypto.randomUUID(),baseRevision:first.note.revision,value:{...n,title:'stale edit'}});
    expect(stale.type).toBe('conflict');
  }finally{db.close();}
});

test('inactive workspaces expire with their notes and credentials; recent device activity protects a workspace',()=>{
  const db=new SyncDatabase(':memory:');
  try{
    const old=db.createWorkspace(),active=db.createWorkspace(),recent=db.pair(db.issuePairing(active.secret).token);
    const note=blankNote();
    db.apply(old.secret,{operationId:crypto.randomUUID(),noteId:note.id,baseRevision:0,value:note});
    const now=Date.now(),past=now-91*86400000;
    db.db.run('UPDATE workspaces SET created_at=?',[past]);
    db.db.run('UPDATE sessions SET last_seen=? WHERE device_id<>?',[past,recent.deviceId]);
    expect(db.expireInactive(now)).toBe(1);
    expect(db.authenticate(old.secret)).toBeNull();
    expect(db.db.query('SELECT * FROM notes WHERE workspace_id=?').all(old.workspaceId)).toHaveLength(0);
    expect(db.authenticate(recent.secret)?.workspaceId).toBe(active.workspaceId);
    expect(db.expireInactive(now)).toBe(0);
  }finally{db.close();}
});
test('database reset cascades and does not repeat with the same deployment ID',()=>{
  const db=new SyncDatabase(':memory:');
  try{
    const a=db.createWorkspace(),n=blankNote();
    db.apply(a.secret,{operationId:crypto.randomUUID(),noteId:n.id,baseRevision:0,value:n});
    expect(db.resetOnce('test-reset')).toBe(1);
    expect(db.authenticate(a.secret)).toBeNull();
    expect(db.db.query('SELECT * FROM notes').all()).toHaveLength(0);
    const b=db.createWorkspace();
    expect(db.resetOnce('test-reset')).toBeNull();
    expect(db.authenticate(b.secret)?.workspaceId).toBe(b.workspaceId);
  }finally{db.close();}
});

test('disconnect releases the device slot and permits joining again with the same code',()=>{
  const db=new SyncDatabase(':memory:',2);
  try{
    const owner=db.createWorkspace(),token=db.issuePairing(owner.secret).token;
    const guest=db.pair(token);
    expect(()=>db.pair(token)).toThrow();
    expect(db.logout(guest.secret)).toEqual([guest.deviceId]);
    expect(db.authenticate(guest.secret)).toBeNull();
    const again=db.pair(token);
    expect(db.authenticate(again.secret)?.workspaceId).toBe(owner.workspaceId);
    expect(db.authenticate(owner.secret)?.owner).toBe(true);
  }finally{db.close();}
});
