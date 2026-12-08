import {expect,test} from 'bun:test';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {SyncDatabase} from '../server/sync/database';
import {configureAdmin} from '../server/admin/dashboard';
import {blankNote} from '../src/features/notes/data';

const DAY=86_400_000;
const create=(path:string,days:30|90)=>new SyncDatabase(path,10,5000,50*1024*1024,days);

test('opt-in grants existing workspaces 30 full days, persists across reopen and preserves data during rollout',()=>{
  const dir=mkdtempSync(join(tmpdir(),'keep-retention-')),path=join(dir,'keep.sqlite');
  let db=create(path,90);
  try{
    const a=db.createWorkspace();
    const note=blankNote();
    db.apply(a.secret,{operationId:'fixture',noteId:note.id,baseRevision:0,value:note});
    const past=Date.now()-45*DAY;
    db.db.run('UPDATE workspaces SET created_at=?,last_synced_at=?',[past,past]);
    db.db.run('UPDATE sessions SET last_seen=?',[past]);
    expect(db.expireInactive()).toBe(0);
    db.close();
    db=create(path,30);
    const first=db.workspaceOverview().workspaces[0]!.expiresAt;
    expect(first).toBeGreaterThan(Date.now()+29*DAY);
    expect(db.db.query('SELECT id FROM workspaces').all()).toHaveLength(1);
    expect(db.expireInactive(first-1)).toBe(0);
    db.close();
    db=create(path,30);
    expect(db.workspaceOverview().workspaces[0]!.expiresAt).toBe(first);
    const expired:string[]=[];
    expect(db.expireInactive(first,ids=>expired.push(...ids))).toBe(1);
    expect(expired).toEqual([a.workspaceId]);
    for(const table of ['workspaces','notes','note_revisions','mutations','sync_events','sessions','devices'])
      expect(db.db.query('SELECT 1 FROM '+table).all()).toHaveLength(0);
    expect(db.authenticate(a.secret)).toBeNull();
  }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});

test('30-day tracking uses successful sync or creation, not authentication or stale heartbeats',()=>{
  const db=create(':memory:',30);
  try{
    const never=db.createWorkspace(),reader=db.createWorkspace(),stale=db.createWorkspace();
    const ago=Date.now()-29*DAY;
    db.db.run('UPDATE workspaces SET created_at=?',[ago]);
    expect(db.authenticate(never.secret)).not.toBeNull();
    db.snapshot(reader.secret);
    db.db.run('UPDATE workspaces SET created_at=? WHERE id=?',[Date.now()-31*DAY,stale.workspaceId]);
    expect(db.authenticate(stale.secret)).toBeNull();
    const items=db.workspaceOverview().workspaces;
    expect(items.find(w=>w.id===never.workspaceId)!.lastSyncedAt).toBeNull();
    expect(items.find(w=>w.id===reader.workspaceId)!.lastSyncedAt).toBeGreaterThan(ago);
    expect(db.expireInactive(ago+30*DAY)).toBe(2);
    expect(db.authenticate(reader.secret)).not.toBeNull();
  }finally{db.close();}
});

test('owner-only dashboard lists safe metadata, never credentials or note contents',async()=>{
  const db=create(':memory:',90);
  try{
    const digest='synthetic private digest';
    const w=db.createWorkspace({hash:digest,expiresAt:Math.floor(Date.now()/1000)+300},5);
    if(typeof w==='string')throw Error(w);
    const pairing=db.issuePairing(w.secret), guest=db.pair(pairing.token);
    const n={...blankNote(),title:'Private note contents'};
    db.apply(w.secret,{operationId:'fixture',noteId:n.id,baseRevision:0,value:n});
    db.revokeDevice(w.secret,guest.deviceId);
    const snapshot=db.workspaceOverview();
    expect(snapshot.workspaces[0]).toMatchObject({id:w.workspaceId,notes:1,linkedDevices:1});
    expect(snapshot.workspaces[0]!.creationRef).toMatch(/^[a-f0-9-]{36}$/);
    expect(snapshot.sessions.map(s=>s.status).sort()).toEqual(['Authorized','Revoked']);
    const f=configureAdmin('owner@example.test','https://admin.example.test',()=>db.workspaceOverview(),()=>'body{}',()=>false);
    const req=(path='/',options?:RequestInit)=>new Request('http://127.0.0.1:3001'+path,options);
    expect((await f(req())).status).toBe(403);
    expect((await f(req('/',{headers:{'Tailscale-User-Login':'member@example.test'}}))).status).toBe(403);
    expect((await f(req('/',{headers:{'Tailscale-User-Login':'owner@example.test, member@example.test'}}))).status).toBe(403);
    const owner={'Tailscale-User-Login':'owner@example.test'};
    expect((await f(req('/',{headers:owner,method:'DELETE'}))).status).toBe(405);
    expect((await f(req('/api/v1/session',{headers:owner}))).status).toBe(404);
    expect((await f(req('/bootstrap.min.css',{headers:owner}))).status).toBe(200);
    const result=await f(req('/',{headers:owner}));
    expect(result.headers.get('cache-control')).toBe('no-store');
    const body=await result.text();
    expect(body).toContain(w.workspaceId);
    expect(body).toContain('Estimated expiry');
    expect(body).not.toContain('inactivity policy');
    expect(body).toContain('Last successful sync');
    expect(body).toContain('Session reference');
    for(const secret of [w.secret,w.recoveryKey,w.deviceId,guest.deviceId,guest.secret,pairing.token,digest,n.title])
      expect(body).not.toContain(secret);
  }finally{db.close();}
});

test('owner must review and type the exact workspace ID before scoped deletion',async()=>{
  const db=create(':memory:',90);
  try{
    const a=db.createWorkspace(),b=db.createWorkspace();
    const pair=db.issuePairing(a.secret),guest=db.pair(pair.token);
    const n=blankNote();
    for(const workspace of [a,b])db.apply(workspace.secret,{operationId:'fixture',noteId:n.id,baseRevision:0,value:n});
    const origin='https://admin.example.test';
    const owner={'Tailscale-User-Login':'owner@example.test'};
    const handler=configureAdmin('owner@example.test',origin,()=>db.workspaceOverview(),()=>'body{}',id=>db.deleteWorkspaceById(id)!==null);
    const path='/workspaces/delete';
    const request=(route:string,init?:RequestInit)=>handler(new Request('http://127.0.0.1:3001'+route,init));
    const review=async(id:string)=>request(path+'?id='+id,{headers:owner});
    const form=await review(a.workspaceId);
    expect(form.status).toBe(200);
    const body=await form.text();
    expect(body).toContain('Local notes and separate backups are not deleted');
    const challenge=/name="challenge" value="([^"]+)"/.exec(body)![1]!;
    const post=(id=a.workspaceId,confirmation=id,token=challenge,site=origin,login=owner['Tailscale-User-Login'])=>
      request(path,{method:'POST',headers:{'Tailscale-User-Login':login,Origin:site},body:new URLSearchParams({id,confirmation,challenge:token})});
    expect((await post(a.workspaceId,a.workspaceId,challenge,origin,'member@example.test')).status).toBe(403);
    expect((await post(a.workspaceId,a.workspaceId,challenge,'https://other.example.test')).status).toBe(403);
    expect((await post(b.workspaceId)).status).toBe(403);
    expect((await post(a.workspaceId,a.workspaceId,'invalid')).status).toBe(403);
    expect((await post(a.workspaceId,b.workspaceId)).status).toBe(400);
    expect(db.workspaceOverview().workspaces).toHaveLength(2);
    expect((await post()).status).toBe(200);
    expect((await post()).status).toBe(404);
    expect((await review(a.workspaceId)).status).toBe(404);
    expect(db.authenticate(a.secret)).toBeNull();
    expect(db.authenticate(guest.secret)).toBeNull();
    expect(()=>db.pair(pair.token)).toThrow();
    expect(()=>db.recover(a.recoveryKey)).toThrow();
    expect(db.workspaceOverview().workspaces).toMatchObject([{id:b.workspaceId,notes:1}]);
    for(const table of ['notes','note_revisions','mutations','sync_events','devices','pairing_tokens','undo_actions'])
      expect(db.db.query('SELECT 1 FROM '+table+' WHERE workspace_id=?').all(a.workspaceId)).toHaveLength(0);
  }finally{db.close();}
});
