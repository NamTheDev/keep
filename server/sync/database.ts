import {Database} from 'bun:sqlite';
import {createHash,randomUUID} from 'node:crypto';
import {digestSecret,issueSecret,validSecret} from './credentials';
import {mergeNote} from '../../src/features/sync/merge';
import type {Note} from '../../src/features/notes/data';
import type {Mutation,ServerMessage} from '../../src/features/sync/protocol';

const DAY=86400000;
export type RetentionDays=30|90;
const DEVICE_IDLE_MS=90*DAY;
type WorkspaceRow={id:string;creation_ref:string|null;created_at:number;last_synced_at:number|null;retention_floor_at:number|null;last_seen:number|null;notes:number;devices:number};
type OverviewDevice={workspace_id:string;family_id:string;owner:number;created_at:number|null;last_seen:number;revoked:number};
export interface Principal {deviceId:string;workspaceId:string;owner:boolean;familyId:string}
type SessionRow={device_id:string;workspace_id:string;owner:number;family_id:string};
type StoredNote={revision:number;value:string|null};
type Outcome=Extract<ServerMessage,{type:'ack'|'conflict'|'error'}>;
type UndoFields=Pick<Note,'archived'|'trashed'|'createdAt'>;
const flags=(n:Note):UndoFields=>({archived:n.archived,trashed:n.trashed,createdAt:n.createdAt});
const sameFlags=(a:UndoFields,b:UndoFields)=>a.archived===b.archived&&a.trashed===b.trashed&&a.createdAt===b.createdAt;
const sameContent=(a:Note,b:Note)=>JSON.stringify([a.id,a.title,a.body,a.checklist,a.items,a.color,a.pinned,a.labels,a.reminder,a.createdAt])===JSON.stringify([b.id,b.title,b.body,b.checklist,b.items,b.color,b.pinned,b.labels,b.reminder,b.createdAt]);
export class SyncDatabase {
  readonly db:Database;
  constructor(path:string,private readonly maxDevices=10,private readonly maxNotes=5000,private readonly maxBytes=50*1024*1024,readonly retentionDays:RetentionDays=90){
    this.db=new Database(path,{create:true,strict:true});
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS workspaces(id TEXT PRIMARY KEY, revision INTEGER NOT NULL DEFAULT 0, recovery_hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS pairing_tokens(id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, revoked_at INTEGER);
      CREATE TABLE IF NOT EXISTS devices(id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, pairing_id TEXT REFERENCES pairing_tokens(id), owner INTEGER NOT NULL CHECK(owner IN(0,1)), revoked_at INTEGER);
      CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY, device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE, family_id TEXT NOT NULL, last_seen INTEGER NOT NULL, revoked_at INTEGER);
      CREATE TABLE IF NOT EXISTS notes(workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, note_id TEXT NOT NULL, revision INTEGER NOT NULL, value TEXT, PRIMARY KEY(workspace_id,note_id));
      CREATE TABLE IF NOT EXISTS note_revisions(workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, note_id TEXT NOT NULL, revision INTEGER NOT NULL, value TEXT, created_at INTEGER NOT NULL, PRIMARY KEY(workspace_id,note_id,revision));
      CREATE TABLE IF NOT EXISTS mutations(workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, operation_id TEXT NOT NULL, digest TEXT NOT NULL, outcome TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(workspace_id,operation_id));
      CREATE TABLE IF NOT EXISTS undo_actions(workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, operation_id TEXT NOT NULL, device_id TEXT NOT NULL, note_id TEXT NOT NULL, revision INTEGER NOT NULL, previous TEXT NOT NULL, expected TEXT NOT NULL, consumed INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(workspace_id,operation_id));
      CREATE TABLE IF NOT EXISTS sync_events(workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, revision INTEGER NOT NULL, payload TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(workspace_id,revision));
      CREATE TABLE IF NOT EXISTS conflicts(workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, operation_id TEXT NOT NULL, payload TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(workspace_id,operation_id));
      CREATE TABLE IF NOT EXISTS used_creation_codes(hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS used_creation_codes_expiry ON used_creation_codes(expires_at);
      CREATE TABLE IF NOT EXISTS maintenance_resets(id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS retention_rollouts(policy TEXT PRIMARY KEY, started_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS devices_workspace ON devices(workspace_id);
      CREATE INDEX IF NOT EXISTS sessions_device ON sessions(device_id);
    `);
    this.db.transaction(()=>{
      const add=(table:'workspaces'|'devices',column:string,type:'TEXT'|'INTEGER')=>{
        if(!this.db.query<{name:string},[]>('PRAGMA table_info('+table+')').all().some(c=>c.name===column))
          this.db.exec('ALTER TABLE '+table+' ADD COLUMN '+column+' '+type);
      };
      add('workspaces','creation_ref','TEXT');
      add('workspaces','last_synced_at','INTEGER');
      add('workspaces','retention_floor_at','INTEGER');
      add('devices','created_at','INTEGER');
      if(this.retentionDays===30){
        const now=Date.now();
        const version=this.db.run("INSERT OR IGNORE INTO retention_rollouts(policy,started_at) VALUES('sync-30-days-v1',?)",[now]);
        if(version.changes)this.db.run('UPDATE workspaces SET retention_floor_at=?',[now]);
      }
    }).immediate();
  }
  close(){this.db.close();}
  get retention(){return {days:this.retentionDays, activity:this.retentionDays===30?'successful-sync':'authenticated-device'} as const;}
  private recordSync(workspaceId:string, now=Date.now()){
    this.db.run('UPDATE workspaces SET last_synced_at=? WHERE id=? AND (last_synced_at IS NULL OR last_synced_at<?)',[now,workspaceId,now]);
  }
  /** The old policy counts authentication; the opt-in policy counts only successful sync. */
  expireInactive(now=Date.now(),onExpired?:(workspaceIds:string[])=>void):number{
    const cutoff=now-this.retentionDays*DAY;
    const rows=this.retentionDays===30
      ? this.db.query<{id:string},[number]>(`DELETE FROM workspaces
          WHERE MAX(created_at,COALESCE(last_synced_at,0),COALESCE(retention_floor_at,0))<=? RETURNING id`).all(cutoff)
      : this.db.query<{id:string},[number,number]>(`DELETE FROM workspaces WHERE created_at<=? AND NOT EXISTS (
          SELECT 1 FROM devices d JOIN sessions s ON s.device_id=d.id
          WHERE d.workspace_id=workspaces.id AND s.last_seen>?
        ) RETURNING id`).all(cutoff,cutoff);
    if(rows.length)onExpired?.(rows.map(r=>r.id));
    return rows.length;
  }
  /** Projection deliberately excludes note content, raw device IDs, secrets and credential digests. */
  workspaceOverview(now=Date.now()){
    return this.db.transaction(()=>{
      const workspaces=this.db.query<WorkspaceRow,[]>(`SELECT w.id,w.creation_ref,w.created_at,w.last_synced_at,w.retention_floor_at,
        (SELECT MAX(s.last_seen) FROM sessions s JOIN devices d ON d.id=s.device_id WHERE d.workspace_id=w.id) AS last_seen,
        (SELECT COUNT(*) FROM notes n WHERE n.workspace_id=w.id AND n.value IS NOT NULL AND n.note_id<>'__keep_labels__') AS notes,
        (SELECT COUNT(*) FROM devices d WHERE d.workspace_id=w.id AND d.revoked_at IS NULL) AS devices
        FROM workspaces w ORDER BY created_at DESC,id`).all().map(w=>({
        id:w.id,creationRef:w.creation_ref,createdAt:w.created_at,lastSyncedAt:w.last_synced_at,lastAuthenticatedAt:w.last_seen,
        notes:w.notes,linkedDevices:w.devices,expiresAt:(this.retentionDays===30
          ? Math.max(w.created_at,w.last_synced_at??0,w.retention_floor_at??0)
          : Math.max(w.created_at,w.last_seen??0))+this.retentionDays*DAY,
      }));
      const sessions=this.db.query<OverviewDevice,[]>(`SELECT d.workspace_id,s.family_id,d.owner,d.created_at,s.last_seen,
        CASE WHEN d.revoked_at IS NOT NULL OR s.revoked_at IS NOT NULL
          OR (d.owner=0 AND (t.id IS NULL OR t.revoked_at IS NOT NULL)) THEN 1 ELSE 0 END AS revoked
        FROM sessions s JOIN devices d ON s.device_id=d.id LEFT JOIN pairing_tokens t ON t.id=d.pairing_id
        ORDER BY s.last_seen DESC LIMIT 501`).all();
      return {now,workspaces,sessionListTruncated:sessions.length>500,sessions:sessions.slice(0,500).map(s=>({
        workspaceId:s.workspace_id,ref:createHash('sha256').update('keep-admin-session-v1:'+s.family_id).digest('hex').slice(0,24),
        role:s.owner?'Owner':'Paired',firstLinkedAt:s.created_at,lastAuthenticatedAt:s.last_seen,
        status:s.revoked?'Revoked':s.last_seen<now-DEVICE_IDLE_MS?'Expired':'Authorized',
      }))};
    })();
  }
  /** Deployment-only maintenance. Each reset ID is applied once, transactionally. */
  resetOnce(id:string):number|null{
    if(!/^[A-Za-z0-9_-]{1,100}$/.test(id))throw Error('Invalid database reset ID');
    return this.db.transaction(()=>{
      if(this.db.query('SELECT id FROM maintenance_resets WHERE id=?').get(id))return null;
      const removed=this.db.query<{id:string},[]>('DELETE FROM workspaces RETURNING id').all().length;
      this.db.run('INSERT INTO maintenance_resets(id,applied_at) VALUES(?,?)',[id,Date.now()]);
      return removed;
    })();
  }
  private session(workspaceId:string,owner:boolean,pairingId:string|null){
    const deviceId=randomUUID(),familyId=randomUUID(),secret=issueSecret('ks');
    this.db.run('INSERT INTO devices(id,workspace_id,pairing_id,owner,created_at) VALUES(?,?,?,?,?)',[deviceId,workspaceId,pairingId,owner?1:0,Date.now()]);
    this.db.run('INSERT INTO sessions(hash,device_id,family_id,last_seen) VALUES(?,?,?,?)',[digestSecret(secret),deviceId,familyId,Date.now()]);
    return {deviceId,workspaceId,secret};
  }
  /** The public creation path consumes a verified code in the same transaction as allocation. */
  createWorkspace():{deviceId:string;workspaceId:string;secret:string;recoveryKey:string};
  createWorkspace(code:{hash:string;expiresAt:number},limit:number):{deviceId:string;workspaceId:string;secret:string;recoveryKey:string}|'used'|'expired'|'capacity';
  createWorkspace(code?:{hash:string;expiresAt:number},limit=Infinity){
    return this.db.transaction(()=>{
      if(code){
        const now=Math.floor(Date.now()/1000);
        if(code.expiresAt<=now)return 'expired' as const;
        this.db.run('DELETE FROM used_creation_codes WHERE expires_at<=?',[now]);
        if(this.db.query('SELECT hash FROM used_creation_codes WHERE hash=?').get(code.hash))return 'used' as const;
        const count=this.db.query<{n:number},[]>('SELECT COUNT(*) AS n FROM workspaces').get()!.n;
        if(count>=limit)return 'capacity' as const;
        this.db.run('INSERT INTO used_creation_codes(hash,expires_at) VALUES(?,?)',[code.hash,code.expiresAt]);
      }
      const workspaceId=randomUUID(),recoveryKey=issueSecret('kr');
      this.db.run('INSERT INTO workspaces(id,recovery_hash,created_at,creation_ref) VALUES(?,?,?,?)',[workspaceId,digestSecret(recoveryKey),Date.now(),code?randomUUID():null]);
      return {...this.session(workspaceId,true,null),recoveryKey};
    }).immediate();
  }
  authenticate(secret:unknown):Principal|null {
    if(!validSecret(secret,'ks'))return null;
    const hash=digestSecret(secret),now=Date.now();
    const row=this.db.query<SessionRow,[string,number]>(`SELECT d.id AS device_id,d.workspace_id,d.owner,s.family_id FROM sessions s
      JOIN devices d ON d.id=s.device_id LEFT JOIN pairing_tokens t ON t.id=d.pairing_id
      WHERE s.hash=? AND s.last_seen>=? AND s.revoked_at IS NULL AND d.revoked_at IS NULL
      AND (d.owner=1 OR (t.id IS NOT NULL AND t.revoked_at IS NULL))`).get(hash,now-DEVICE_IDLE_MS);
    if(!row)return null;
    if(this.retentionDays===30&&!this.db.query(`SELECT 1 FROM workspaces WHERE id=? AND MAX(created_at,
      COALESCE(last_synced_at,0),COALESCE(retention_floor_at,0))>?`).get(row.workspace_id,now-30*DAY))return null;
    this.db.run('UPDATE sessions SET last_seen=? WHERE hash=?',[now,hash]);
    return {deviceId:row.device_id,workspaceId:row.workspace_id,owner:!!row.owner,familyId:row.family_id};
  }
  issuePairing(ownerSecret:string){
    return this.db.transaction(()=>{
      const p=this.authenticate(ownerSecret);if(!p?.owner)throw Error('forbidden');
      const token=issueSecret('kp'),id=randomUUID();
      this.db.run('INSERT INTO pairing_tokens(id,workspace_id,hash,created_at) VALUES(?,?,?,?)',[id,p.workspaceId,digestSecret(token),Date.now()]);
      return {id,token};
    })();
  }
  pair(token:unknown){
    if(!validSecret(token,'kp'))throw Error('invalid pairing token');
    return this.db.transaction(()=>{
      const row=this.db.query<{id:string;workspace_id:string},[string]>('SELECT id,workspace_id FROM pairing_tokens WHERE hash=? AND revoked_at IS NULL').get(digestSecret(token));
      if(!row)throw Error('invalid pairing token');
      const count=this.db.query<{n:number},[string]>('SELECT COUNT(*) AS n FROM devices WHERE workspace_id=? AND revoked_at IS NULL').get(row.workspace_id)!.n;
      if(count>=this.maxDevices)throw Error('device quota');
      return this.session(row.workspace_id,false,row.id);
    })();
  }
  revokePairing(ownerSecret:string,tokenId:string){
    return this.db.transaction(()=>{
      const p=this.authenticate(ownerSecret);if(!p?.owner)throw Error('forbidden');
      const now=Date.now();
      const result=this.db.run('UPDATE pairing_tokens SET revoked_at=? WHERE id=? AND workspace_id=? AND revoked_at IS NULL',[now,tokenId,p.workspaceId]);
      if(!result.changes)return [];
      const devices=this.db.query<{id:string},[string,string]>('SELECT id FROM devices WHERE pairing_id=? AND workspace_id=?').all(tokenId,p.workspaceId).map(d=>d.id);
      this.db.run('UPDATE devices SET revoked_at=? WHERE pairing_id=? AND workspace_id=?',[now,tokenId,p.workspaceId]);
      this.db.run('UPDATE sessions SET revoked_at=? WHERE device_id IN (SELECT id FROM devices WHERE pairing_id=? AND workspace_id=?)',[now,tokenId,p.workspaceId]);
      return devices; // The transport must also close these active sockets.
    })();
  }
  /** Internal transaction: callers must validate wire schemas and size, and throttle. */
  apply(secret:string,mutation:Mutation):Outcome {
    return this.db.transaction(()=>{
      const p=this.authenticate(secret);if(!p)throw Error('unauthorized');
      const w=p.workspaceId, m=mutation, hash=digestSecret(JSON.stringify(m)), now=Date.now();
      if(m.value!==null && m.value.id!==m.noteId) return {type:'error',code:'note-id-mismatch',operationId:m.operationId};
      if(!Number.isSafeInteger(m.baseRevision)||m.baseRevision<0)return {type:'error',code:'invalid-base',operationId:m.operationId};
      const prior=this.db.query<{digest:string;outcome:string},[string,string]>('SELECT digest,outcome FROM mutations WHERE workspace_id=? AND operation_id=?').get(w,m.operationId);
      if(prior){
        if(prior.digest!==hash)return {type:'error',code:'operation-id-reused',operationId:m.operationId};
        const outcome=JSON.parse(prior.outcome) as Outcome;
        if(outcome.type==='ack')this.recordSync(w,now);
        return outcome;
      }
      const current=this.db.query<StoredNote,[string,string]>('SELECT revision,value FROM notes WHERE workspace_id=? AND note_id=?').get(w,m.noteId);
      const unpack=(v:string|null|undefined):Note|null=>v==null?null:JSON.parse(v);
      const remote=unpack(current?.value);
      const historical=m.baseRevision===0?null:this.db.query<StoredNote,[string,string,number]>('SELECT revision,value FROM note_revisions WHERE workspace_id=? AND note_id=? AND revision=?').get(w,m.noteId,m.baseRevision);
      const ancestor=unpack(historical?.value);
      const record=(outcome:Outcome)=>{this.db.run('INSERT INTO mutations(workspace_id,operation_id,digest,outcome,created_at) VALUES(?,?,?,?,?)',[w,m.operationId,hash,JSON.stringify(outcome),now]);return outcome;};
      const conflict=(fields:string[])=>{
        const c={operationId:m.operationId,noteId:m.noteId,base:ancestor,local:m.value,remote,fields};
        this.db.run('INSERT INTO conflicts(workspace_id,operation_id,payload,created_at) VALUES(?,?,?,?)',[w,m.operationId,JSON.stringify(c),now]);
        return record({type:'conflict',conflict:c});
      };
      let value:Note|null;
      let undoReceipt:{previous:UndoFields;expected:UndoFields}|null=null;
      const reject=(code:string)=>record({type:'error',code,operationId:m.operationId});
      if(m.undoOf!==undefined){
        if(m.value!==null||m.baseRevision!==0||m.noteId==='__keep_labels__')return reject('undo-invalid');
        const receipt=this.db.query<{device_id:string;note_id:string;revision:number;previous:string;expected:string;consumed:number},[string,string]>('SELECT device_id,note_id,revision,previous,expected,consumed FROM undo_actions WHERE workspace_id=? AND operation_id=?').get(w,m.undoOf);
        if(!receipt||receipt.device_id!==p.deviceId||receipt.note_id!==m.noteId||receipt.consumed)return reject('undo-original-unavailable');
        if(!remote)return reject('undo-missing-note');
        const previous=JSON.parse(receipt.previous) as UndoFields,expected=JSON.parse(receipt.expected) as UndoFields;
        // Include the whole post-action flag history, not just the latest value (ABA protection).
        const history=this.db.query<{value:string|null},[string,string,number]>('SELECT value FROM note_revisions WHERE workspace_id=? AND note_id=? AND revision>? ORDER BY revision').all(w,m.noteId,receipt.revision);
        if(!sameFlags(flags(remote),expected)||history.some(row=>{const n=unpack(row.value);return !n||!sameFlags(flags(n),expected);}))return reject('undo-changed');
        value={...remote,archived:previous.archived,trashed:previous.trashed};
      }else{
        if(m.baseRevision!==0&&!historical)return conflict(['missing-base']);
        if(current&&current.value===null&&m.value!==null)return conflict(['deleted-note']);
        if(!current&&m.baseRevision!==0)return conflict(['missing-note']);
        if(current&&m.baseRevision===0)return conflict(['existing-id']);
        const merged=mergeNote(ancestor,m.value,remote);
        if(!merged.ok)return conflict(merged.fields);
        value=merged.value;
        // Only record an actual state-only mutation; never use a rejected or content-changing action.
        if(m.noteId!=='__keep_labels__'&&ancestor&&m.value&&remote&&value&&sameContent(ancestor,m.value)&&sameContent(remote,value)&&!sameFlags(flags(remote),flags(value)))
          undoReceipt={previous:flags(remote),expected:flags(value)};
      }
      const next=value===null?null:JSON.stringify({...value,updatedAt:new Date(now).toISOString()});
      const usage=this.db.query<{n:number;bytes:number},[string,string]>('SELECT COUNT(value) AS n, COALESCE(SUM(length(CAST(value AS BLOB))),0) AS bytes FROM notes WHERE workspace_id=? AND note_id<>?').get(w,m.noteId)!;
      if(next!==null&&(usage.n>=this.maxNotes||usage.bytes+Buffer.byteLength(next)>this.maxBytes))return {type:'error',code:'workspace-quota',operationId:m.operationId};
      const revision=this.db.query<{revision:number},[string]>('UPDATE workspaces SET revision=revision+1 WHERE id=? RETURNING revision').get(w)!.revision;
      this.db.run('INSERT INTO notes(workspace_id,note_id,revision,value) VALUES(?,?,?,?) ON CONFLICT(workspace_id,note_id) DO UPDATE SET revision=excluded.revision,value=excluded.value',[w,m.noteId,revision,next]);
      this.db.run('INSERT INTO note_revisions(workspace_id,note_id,revision,value,created_at) VALUES(?,?,?,?,?)',[w,m.noteId,revision,next,now]);
      const note={noteId:m.noteId,revision,value:unpack(next)};
      this.db.run('INSERT INTO sync_events(workspace_id,revision,payload,created_at) VALUES(?,?,?,?)',[w,revision,JSON.stringify({type:'change',workspaceRevision:revision,note}),now]);
      if(undoReceipt)this.db.run('INSERT INTO undo_actions(workspace_id,operation_id,device_id,note_id,revision,previous,expected) VALUES(?,?,?,?,?,?,?)',[w,m.operationId,p.deviceId,m.noteId,revision,JSON.stringify(undoReceipt.previous),JSON.stringify(undoReceipt.expected)]);
      if(m.undoOf!==undefined)this.db.run('UPDATE undo_actions SET consumed=1 WHERE workspace_id=? AND operation_id=?',[w,m.undoOf]);
      this.recordSync(w,now);
      return record({type:'ack',operationId:m.operationId,workspaceRevision:revision,note});
    })();
  }

  snapshot(secret:string){
    const p=this.authenticate(secret);if(!p)throw Error('unauthorized');
    const revision=this.db.query<{revision:number},[string]>('SELECT revision FROM workspaces WHERE id=?').get(p.workspaceId)!.revision;
    const notes=this.db.query<{note_id:string;revision:number;value:string|null},[string]>('SELECT note_id,revision,value FROM notes WHERE workspace_id=?').all(p.workspaceId).map(n=>({noteId:n.note_id,revision:n.revision,value:n.value===null?null:JSON.parse(n.value)}));
    this.recordSync(p.workspaceId);
    return {workspaceRevision:revision,notes};
  }
  events(secret:string,since:number){
    const p=this.authenticate(secret);if(!p)throw Error('unauthorized');
    const revision=this.db.query<{revision:number},[string]>('SELECT revision FROM workspaces WHERE id=?').get(p.workspaceId)!.revision;
    if(since>revision||revision-since>200)return null;
    const rows=this.db.query<{payload:string},[string,number]>('SELECT payload FROM sync_events WHERE workspace_id=? AND revision>? ORDER BY revision LIMIT 201').all(p.workspaceId,since);
    if(rows.length!==revision-since)return null;
    const events=rows.map(r=>JSON.parse(r.payload));this.recordSync(p.workspaceId);return events;
  }
  devices(secret:string){
    const p=this.authenticate(secret);if(!p?.owner)throw Error('forbidden');
    return this.db.query<{id:string;owner:number;pairing_id:string|null;last_seen:number|null},[string]>(`SELECT d.id,d.owner,d.pairing_id,MAX(s.last_seen) AS last_seen FROM devices d LEFT JOIN sessions s ON s.device_id=d.id WHERE d.workspace_id=? AND d.revoked_at IS NULL GROUP BY d.id ORDER BY d.owner DESC,d.id`).all(p.workspaceId);
  }
  grants(secret:string){
    const p=this.authenticate(secret);if(!p?.owner)throw Error('forbidden');
    return this.db.query<{id:string;created_at:number},[string]>('SELECT id,created_at FROM pairing_tokens WHERE workspace_id=? AND revoked_at IS NULL ORDER BY created_at DESC').all(p.workspaceId);
  }
  revokeDevice(secret:string,id:string){
    const p=this.authenticate(secret);if(!p?.owner||p.deviceId===id)throw Error('forbidden');
    const now=Date.now();
    return this.db.transaction(()=>{
      const result=this.db.run('UPDATE devices SET revoked_at=? WHERE id=? AND workspace_id=? AND owner=0 AND revoked_at IS NULL',[now,id,p.workspaceId]);
      if(!result.changes)return [];
      this.db.run('UPDATE sessions SET revoked_at=? WHERE device_id=?',[now,id]);return [id];
    })();
  }
  rotatePairing(secret:string){
    return this.db.transaction(()=>{
      const revoked=this.grants(secret).flatMap(t=>this.revokePairing(secret,t.id));
      return {...this.issuePairing(secret),revoked};
    })();
  }
  recover(key:unknown){
    if(!validSecret(key,'kr'))throw Error('invalid recovery key');
    return this.db.transaction(()=>{
      const w=this.db.query<{id:string},[string]>('SELECT id FROM workspaces WHERE recovery_hash=?').get(digestSecret(key));
      if(!w)throw Error('invalid recovery key');
      const revoked=this.db.query<{id:string},[string]>('SELECT id FROM devices WHERE workspace_id=? AND owner=1 AND revoked_at IS NULL').all(w.id).map(x=>x.id);
      const now=Date.now(), recoveryKey=issueSecret('kr');
      this.db.run('UPDATE devices SET revoked_at=? WHERE workspace_id=? AND owner=1',[now,w.id]);
      this.db.run('UPDATE sessions SET revoked_at=? WHERE device_id IN (SELECT id FROM devices WHERE workspace_id=? AND owner=1)',[now,w.id]);
      this.db.run('UPDATE workspaces SET recovery_hash=? WHERE id=?',[digestSecret(recoveryKey),w.id]);
      return {...this.session(w.id,true,null),recoveryKey,revoked};
    })();
  }
  logout(secret:string){
    const p=this.authenticate(secret);if(!p)return [];
    return this.db.transaction(()=>{
      const now=Date.now();
      this.db.run('UPDATE sessions SET revoked_at=? WHERE family_id=?',[now,p.familyId]);
      this.db.run('UPDATE devices SET revoked_at=? WHERE id=?',[now,p.deviceId]);
      return [p.deviceId];
    })();
  }
  deleteWorkspace(secret:string){
    const p=this.authenticate(secret);if(!p?.owner)throw Error('forbidden');
    return this.deleteWorkspaceById(p.workspaceId)??[];
  }
  deleteWorkspaceById(workspaceId:string){
    return this.db.transaction(()=>{
      const ids=this.db.query<{id:string},[string]>('SELECT id FROM devices WHERE workspace_id=?').all(workspaceId).map(d=>d.id);
      const result=this.db.query('DELETE FROM workspaces WHERE id=? RETURNING id').get(workspaceId);
      return result?ids:null;
    })();
  }
}
