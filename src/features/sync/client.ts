import {blankNote,load,STORAGE_KEY,type AppData,type Note} from '../notes/data';
import {html} from '../../utils/format';
import {mergeNote} from './merge';
import {readSession,writeSession} from './session';
import {SYNC_PROTOCOL_VERSION,type ClientMessage,type Conflict,type Mutation,type PendingMutation,type RevisionedNote,type ServerMessage} from './protocol';

const KEY='keep-cloud-test-v1',META='__keep_labels__',MAX=256*1024;
const SYNC_TAB_NOTICE='Another Keep tab is handling sync. Close that tab, then try again here.';
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
type Queue=PendingMutation & {wire?:Mutation};
type Identity={workspaceId:string;deviceId:string;owner:boolean;recoveryKey?:string;session?:string};
type UndoPending={operationId:string;noteId:string;undoOf:string};
type State={undoPending?:UndoPending;identity:Identity;cursor:number;confirmed:RevisionedNote[];pending:Queue[];conflicts:Conflict[];list:boolean;collapsed:boolean};
type Snapshot={workspaceRevision:number;notes:RevisionedNote[]};
type Frame=ServerMessage|{type:'ready';targetedUndo?:boolean}|{type:'resumed'|'resync'|'pong'};
const metadata=(labels:string[]):Note=>({...blankNote(),id:META,labels,createdAt:'1970-01-01T00:00:00.000Z',updatedAt:'1970-01-01T00:00:00.000Z'});
const button=(action:string,label:string)=>`<button class="chrome-btn ${action==='sync'?'primary btn-solid theme-primary' :action==='takedown'?'btn-outline theme-secondary fg-danger':'btn-outline theme-secondary'} btn rounded-5" data-action="cloud:${action}">${html(label)}</button>`;
export class CloudSync{
  private state:State|null=null;
  private socket:WebSocket|null=null;
  private writer=false;
  private ready=false;
  private targetedUndo=false;
  private status='Local only';
  private inFlight:string|null=null;
  private timer:number|undefined;
  private heartbeat:number|undefined;
  private backoff=1000;
  private recoveryKey='';
  private syncCode='';
  private busy=false;
  private epoch=0;
  private session='';
  constructor(private changed:()=>void,private notice:(message:string,error?:boolean)=>void,private apiBase:string){
    this.reload();
  }
  get active(){return !!this.state;}
  get tabNotice(){return navigator.locks&&!this.writer?SYNC_TAB_NOTICE:'';}
  get workspaceId(){return this.state?.identity.workspaceId;}
  get canUndo(){return this.writer&&this.ready&&this.targetedUndo&&!this.state?.undoPending;}
  lastOperation(noteId:string){return this.state?.pending.filter(p=>p.noteId===noteId).at(-1)?.operationId;}
  requestUndo(noteId:string,undoOf:string,workspaceId:string):boolean{
    if(!this.state||this.state.identity.workspaceId!==workspaceId||!this.canUndo){this.notice('Undo unavailable; use Restore or archive controls.',true);return false;}
    const s=structuredClone(this.state);s.undoPending={operationId:crypto.randomUUID(),noteId,undoOf};
    if(!this.save(s))return false;
    this.notice('Undo pending…');this.flush();return true;
  }
  get statusText(){return this.active?this.status:'Local only';}
  private reload(){
    try{const raw=localStorage.getItem(KEY);this.state=raw?JSON.parse(raw) as State:null;}
    catch{this.state=null;}
  }
  start(){
    if(!navigator.locks){this.status='Cloud requires browser lock support';return;}
    window.addEventListener('storage',e=>{if(e.key===KEY&&!this.writer){this.reload();this.status='Read-only: another tab is syncing';this.changed();}});
    void navigator.locks.request('keep-cloud-sync-writer',async()=>{
      this.reload();
      try{this.session=await readSession();}catch{this.notice('Cannot access device credential storage.',true);}
      this.writer=true;this.changed();if(this.active)void this.connect();
      await new Promise<void>(()=>{});
    });
    window.addEventListener('online',()=>{if(this.writer&&this.active&&!this.socket)void this.connect();});
    window.addEventListener('offline',()=>{if(this.active){this.status='Offline — edits queued';this.changed();}});
  }
  private save(next:State|null):boolean{
    try{if(next)localStorage.setItem(KEY,JSON.stringify(next));else localStorage.removeItem(KEY);this.state=next;return true;}
    catch{this.notice('Cloud cache is full; the change was not applied. Export a backup.',true);return false;}
  }
  private optimistic(s:State):Map<string,Note|null>{
    const map=new Map(s.confirmed.map(n=>[n.noteId,n.value]));
    for(const p of s.pending)map.set(p.noteId,p.value);
    return map;
  }
  project(local:AppData):AppData{
    const s=this.state;if(!s)return local;
    const all=this.optimistic(s),labels=all.get(META)?.labels??[];
    const notes=[...all].filter(([id,n])=>id!==META&&n!==null).map(([,n])=>n!);
    return {notes,labels:[...new Set([...labels,...notes.flatMap(n=>n.labels)])],list:s.list,collapsed:s.collapsed};
  }
  capture(previous:AppData,next:AppData):boolean{
    if(!this.state||!this.writer){this.notice(SYNC_TAB_NOTICE,true);return false;}
    const s=structuredClone(this.state),before=new Map(previous.notes.map(n=>[n.id,n])),after=new Map(next.notes.map(n=>[n.id,n]));
    if(before.has(META)||after.has(META)){this.notice('Reserved note identifier.',true);return false;}
    if(!equal(previous.labels,next.labels)){
      before.set(META,this.optimistic(s).get(META)??metadata(previous.labels));
      after.set(META,metadata(next.labels));
    }
    for(const id of new Set([...before.keys(),...after.keys()])){
      const prior=before.get(id)??null,value=after.get(id)??null;
      if(equal(prior,value))continue;
      const confirmed=s.confirmed.find(n=>n.noteId===id);
      const m:Queue={operationId:crypto.randomUUID(),noteId:id,baseRevision:confirmed?.revision??0,base:id===META&&!confirmed&&!s.pending.some(p=>p.noteId===id)?null:prior,value,queuedAt:Date.now()};
      if(new TextEncoder().encode(JSON.stringify({type:'mutate',mutation:{operationId:m.operationId,noteId:id,baseRevision:m.baseRevision,value}})).length>MAX){this.notice('Note exceeds the 256 KiB sync message limit.',true);return false;}
      s.pending.push(m);
    }
    s.list=next.list;s.collapsed=next.collapsed;
    if(!this.save(s))return false;
    this.status=s.pending.length?(this.ready?'Syncing…':'Offline — edits queued'):(this.ready?'Synced':this.status);this.flush();return true;
  }
  private async api<T>(path:string,method='GET',body?:unknown):Promise<T>{
    const response=await fetch(this.apiBase+'/api/v1/'+path,{method,credentials:'omit',cache:'no-store',headers:{'X-Keep-Request':'1','Content-Type':'application/json',...(this.session?{Authorization:'Bearer '+this.session}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
    const result=await response.json();
    if(!response.ok)throw Error(result.error||'Request failed');
    return result as T;
  }
  private stop(){
    this.epoch++;this.ready=false;this.targetedUndo=false;this.inFlight=null;clearTimeout(this.timer);this.timer=undefined;clearInterval(this.heartbeat);
    const socket=this.socket;this.socket=null;if(socket)socket.close();
  }
  private schedule(){
    if(!this.writer||!this.active||this.timer!==undefined)return;
    const delay=this.backoff*(.8+Math.random()*.4);this.backoff=Math.min(30000,this.backoff*2);
    this.timer=window.setTimeout(()=>{this.timer=undefined;void this.connect();},delay);
  }
  private async connect(){
    if(!this.writer||!this.state||this.socket)return;
    clearTimeout(this.timer);this.timer=undefined;
    const epoch=++this.epoch;this.status='Connecting…';this.changed();
    try{
      const identity=await this.api<Identity>('session');
      if(epoch!==this.epoch)return;
      if(identity.workspaceId!==this.state.identity.workspaceId){this.status='Session belongs to another workspace';this.changed();return;}
      const ws=new WebSocket(this.apiBase.replace(/^http/,'ws')+'/api/v1/sync');this.socket=ws;
      ws.onopen=()=>{ws.send(JSON.stringify({type:'auth',session:this.session}));this.heartbeat=window.setInterval(()=>{if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type:'ping'}));},25000);};
      ws.onmessage=e=>{if(this.socket!==ws)return;try{void this.receive(JSON.parse(String(e.data)) as Frame,ws).catch(()=>{this.status='Sync recovery required';ws.close();this.changed();});}catch{ws.close();}};
      ws.onclose=e=>{if(this.socket!==ws)return;this.socket=null;this.ready=false;this.inFlight=null;clearInterval(this.heartbeat);
        this.status=e.code===4001?'Access revoked — local edits retained':'Offline — edits queued';this.changed();
        if(e.code!==4001)this.schedule();};
      ws.onerror=()=>ws.close();
    }catch(e){
      if(epoch!==this.epoch)return;
      this.status=e instanceof Error&&e.message==='unauthorized'?'Access revoked or expired — local edits retained':'Offline — edits queued';
      this.changed();if(!this.status.startsWith('Access revoked'))this.schedule();
    }
  }
  private async receive(frame:Frame,ws:WebSocket){
    if(!this.state)return;
    if(frame.type==='ready'){this.targetedUndo=frame.targetedUndo===true;ws.send(JSON.stringify({type:'resume',version:SYNC_PROTOCOL_VERSION,since:this.state.cursor} satisfies ClientMessage));return;}
    if(frame.type==='resync'){
      this.ready=false;const snap=await this.api<Snapshot>('snapshot');
      if(this.socket!==ws||!this.state)return;
      const s=structuredClone(this.state);s.confirmed=snap.notes;s.cursor=snap.workspaceRevision;
      if(!this.save(s)){ws.close();return;}
      ws.send(JSON.stringify({type:'resume',version:SYNC_PROTOCOL_VERSION,since:s.cursor} satisfies ClientMessage));this.changed();return;
    }
    if(frame.type==='resumed'){this.ready=true;this.backoff=1000;this.status=this.state.pending.length?'Syncing…':this.state.conflicts.length?'Conflicts preserved':'Synced';this.changed();this.flush();return;}
    if(frame.type==='pong')return;
    const s=structuredClone(this.state);
    let undoNotice:string|undefined,undoError=false;
    if(frame.type==='ack'&&s.undoPending?.operationId===frame.operationId){delete s.undoPending;undoNotice='Undone';}
    if(frame.type==='change'||frame.type==='ack'){
      if(frame.workspaceRevision>s.cursor+1){this.ready=false;ws.close();return;}
      const prior=s.confirmed.find(n=>n.noteId===frame.note.noteId);
      if(!prior||prior.revision<frame.note.revision)s.confirmed=[...s.confirmed.filter(n=>n.noteId!==frame.note.noteId),frame.note];
      s.cursor=Math.max(s.cursor,frame.workspaceRevision);
      if(frame.type==='ack'){s.pending=s.pending.filter(p=>p.operationId!==frame.operationId);if(this.inFlight===frame.operationId)this.inFlight=null;}
    }else if(frame.type==='conflict'){
      if(!s.conflicts.some(c=>c.operationId===frame.conflict.operationId))s.conflicts.push(frame.conflict);
      s.pending=s.pending.filter(p=>p.operationId!==frame.conflict.operationId);this.inFlight=null;
      this.notice('A conflicting edit was preserved in Cloud Sync settings.');
    }else if(frame.type==='error'&&s.undoPending?.operationId===frame.operationId){
      delete s.undoPending;this.inFlight=null;undoError=true;
      undoNotice=frame.code==='undo-missing-note'?'Note no longer exists.':frame.code==='undo-changed'?'Note changed elsewhere; cannot undo.':frame.code==='undo-original-unavailable'?'Original change was not applied or was already undone.':'Undo could not be applied.';
    }else if(frame.type==='error'){
      this.ready=false;this.inFlight=null;this.status='Sync blocked: '+frame.code;this.changed();return;
    }else return;
    if(!this.save(s)){ws.close();return;}
    this.status=s.pending.length||s.undoPending?'Syncing…':s.conflicts.length?'Conflicts preserved':'Synced';this.changed();if(undoNotice)this.notice(undoNotice,undoError);this.flush();
  }
  private flush(){
    if(!this.writer||!this.ready||!this.socket||this.socket.readyState!==WebSocket.OPEN||!this.state||this.inFlight)return;
    const s=structuredClone(this.state),p=s.pending[0];
    if(!p){
      const u=s.undoPending;if(!u)return;
      if(!this.targetedUndo){delete s.undoPending;if(this.save(s))this.notice('Undo unavailable; use Restore or archive controls.',true);return;}
      const mutation:Mutation={operationId:u.operationId,noteId:u.noteId,baseRevision:0,value:null,undoOf:u.undoOf};
      this.inFlight=u.operationId;this.socket.send(JSON.stringify({type:'mutate',mutation}));return;
    }
    if(!p.wire){
      const confirmed=s.confirmed.find(n=>n.noteId===p.noteId),remote=confirmed?.value??null;
      if(Date.now()-p.queuedAt>90*86400000||(confirmed&&confirmed.value===null&&p.value!==null)){
        s.conflicts.push({operationId:p.operationId,noteId:p.noteId,base:p.base,local:p.value,remote,fields:['stale or deleted']});
        s.pending.shift();if(this.save(s)){this.status='Conflicts preserved';this.changed();this.flush();}return;
      }
      const merged=mergeNote(p.base,p.value,remote);
      if(!merged.ok){
        s.conflicts.push({operationId:p.operationId,noteId:p.noteId,base:p.base,local:p.value,remote,fields:merged.fields});
        s.pending.shift();if(this.save(s)){this.status='Conflicts preserved';this.notice('Conflicting edit preserved');this.changed();this.flush();}return;
      }
      p.wire={operationId:p.operationId,noteId:p.noteId,baseRevision:confirmed?.revision??0,value:merged.value};
      if(!this.save(s))return;
    }
    const message=JSON.stringify({type:'mutate',mutation:p.wire});
    if(new TextEncoder().encode(message).length>MAX){this.status='Sync blocked: message too large';this.changed();return;}
    this.inFlight=p.operationId;this.socket.send(message);
  }
  private async adopt(identity:Identity,local:AppData,upload:boolean){
    if(!identity.session)throw Error('Missing device credential');
    await writeSession(identity.session);this.session=identity.session;
    const snapshot=await this.api<Snapshot>('snapshot');
    const recovery=identity.recoveryKey;
    const safeIdentity={workspaceId:identity.workspaceId,deviceId:identity.deviceId,owner:identity.owner};
    const next:State={identity:safeIdentity,cursor:snapshot.workspaceRevision,confirmed:snapshot.notes,pending:[],conflicts:[],list:local.list,collapsed:local.collapsed};
    if(!this.save(next))throw Error('Cannot save workspace locally');
    this.recoveryKey=recovery??'';this.syncCode='';
    if(upload&&!this.capture({notes:[],labels:[],list:local.list,collapsed:local.collapsed},local))this.notice('Workspace created; original local notes remain available. Import a backup to upload.');
    this.changed();void this.connect();
  }
  settings():string{
    const s=this.state;
    if(!navigator.locks)return '<p>Cloud Sync is unavailable in this browser. Local notes still work.</p>';
    const tabNotice=`<p id="cloudTabNotice" class="form-text fg-danger mb-0" role="status" ${this.tabNotice?'':'hidden'}>${html(this.tabNotice)}</p>`;
    if(!s)return `<fieldset class="settings-group d-grid gap-3 mt-3"><legend>Cloud Sync</legend>${tabNotice}<label for="cloudCredential">Workspace code</label><input id="cloudCredential" class="form-control rounded-5" type="password" autocomplete="off" placeholder="Creation, sync, or recovery code"><p class="form-text mb-0">Creation code starts a workspace. Sync code connects another device. Recovery key restores owner access.</p><div>${button('sync','Sync')}</div></fieldset>`;
    return `<fieldset class="settings-group d-grid gap-3 mt-3"><legend>Cloud Sync</legend>${tabNotice}<p>${html(this.status)} · ${s.pending.length} pending · ${s.conflicts.length} conflicts</p>
      ${this.syncCode?`<label for="cloudSyncCode">Sync code — share only with trusted devices.</label><input id="cloudSyncCode" class="form-control rounded-5" readonly value="${html(this.syncCode)}">`:''}
      ${this.recoveryKey?`<label for="cloudSecret">Owner recovery key — save privately; never share it.</label><input id="cloudSecret" class="form-control rounded-5" readonly value="${html(this.recoveryKey)}">`:''}
      ${s.conflicts.length?`<p class="form-text mb-0">Conflicting edits are preserved. Select Sync to review them.</p>`:''}
      <div class="d-flex flex-wrap gap-2">${button('sync','Sync')}${button('disconnect','Disconnect')}${this.status.startsWith('Access revoked')||this.status.startsWith('Offline')?button('detach','Keep a local copy'):''}${s.identity.owner?button('takedown','Takedown'):''}</div>
      <p class="form-text mb-0">Disconnect keeps notes on this device and leaves the cloud workspace intact. ${s.identity.owner?'Takedown permanently deletes the cloud workspace for all devices. ':''}Unused workspaces expire after 90 days of inactivity.</p></fieldset>`;
  }
  private async generateCode(){
    const result=await this.api<{token:string}>('tokens','POST',{});
    this.syncCode=result.token;
  }
  private resolveConflicts(local:AppData){
    for(const conflict of this.state?.conflicts.slice()??[]){
      const canCopy=!!conflict.local&&conflict.noteId!==META;
      const choice=window.prompt('Conflict: '+(conflict.local?.title||conflict.remote?.title||'Untitled note')+' ('+conflict.fields.join(', ')+'). '+(canCopy?'Enter copy to preserve a separate note, ':'')+'discard to remove this conflicting edit, or Cancel to leave it preserved.');
      if(choice==='copy'&&canCopy&&conflict.local){
        const current=this.project(local);
        const note={...conflict.local,id:crypto.randomUUID(),title:(conflict.local.title+' (conflict copy)').slice(0,10000)};
        if(!this.capture(current,{...current,notes:[note,...current.notes]}))continue;
      }else if(choice==='discard'){
        if(!window.confirm('Discard this preserved conflicting edit?'))continue;
      }else continue;
      if(!this.state)return;
      const updated=structuredClone(this.state);
      updated.conflicts=updated.conflicts.filter(c=>c.operationId!==conflict.operationId);
      this.save(updated);
    }
  }
  async action(action:string,local:AppData):Promise<void>{
    if(!this.writer){this.notice(SYNC_TAB_NOTICE,true);return;}
    if(this.busy)return;this.busy=true;
    try{
      if(action==='sync'){
        if(!this.active){
          const credential=(document.getElementById('cloudCredential') as HTMLInputElement|null)?.value.trim()||'';
          const route=!credential||/^kc_[A-Za-z0-9_-]{43}$/.test(credential)?'workspaces':/^kp_[A-Za-z0-9_-]{43}$/.test(credential)?'pair':/^kr_[A-Za-z0-9_-]{43}$/.test(credential)?'recover':null;
          if(!route)throw Error('Enter a valid creation, sync, or recovery code.');
          if(route!=='workspaces'&&!window.confirm(route==='recover'?'Recover owner access? Previous owner sessions will be revoked. Existing local-only notes remain separate.':'Open this cloud workspace? Existing local-only notes remain separate.'))return;
          const body=route==='workspaces'?(credential?{code:credential}:{}):route==='pair'?{token:credential}:{key:credential};
          await this.adopt(await this.api<Identity>(route,'POST',body),local,route==='workspaces');
          if(route==='workspaces')await this.generateCode();
        }else{
          this.resolveConflicts(local);
          this.stop();void this.connect();
          if(this.state?.identity.owner&&window.confirm('Generate a new sync code for another device? This revokes existing paired devices. Cancel keeps the existing code and only reconnects.'))await this.generateCode();
        }
      }else if(action==='disconnect'||action==='takedown'||action==='detach'){
        const s=this.state;if(!s)return;
        const deleting=action==='takedown',localOnly=action==='detach';
        if(deleting&&!s.identity.owner)throw Error('Only the owner can take down a workspace.');
        if(!window.confirm(deleting?'Permanently delete the cloud workspace for all devices? Notes on this device will be kept.':localOnly?'Keep a local copy and disconnect without contacting the old server? Its cloud workspace and device permissions will not change.':'Disconnect this device? Local notes will be kept and the cloud workspace will remain available.'))return;
        const key=deleting?window.prompt('Enter the owner recovery key to confirm permanent takedown.'):null;
        if(deleting&&!key)return;
        // Keep the full journal, including conflicts and pending edits, before leaving.
        const original=load(),visible=this.project(original);
        const syncedIds=new Set([...s.confirmed.map(n=>n.noteId),...s.pending.map(n=>n.noteId)]);
        const localCopy={...visible,notes:[...original.notes.filter(n=>!syncedIds.has(n.id)),...visible.notes],labels:[...new Set([...original.labels,...visible.labels])]};
        localStorage.setItem(KEY+'-disconnected',JSON.stringify(s));
        localStorage.setItem(STORAGE_KEY,JSON.stringify(localCopy));
        if(deleting)await this.api('workspace','DELETE',{confirm:'DELETE',key});
        else if(!localOnly)await this.api('session/logout','POST',{});
        this.stop();this.recoveryKey='';this.syncCode='';
        if(!this.save(null))throw Error('Could not disconnect local cache');
        await writeSession('');this.session='';
      }
    }catch(e){this.notice(e instanceof Error?e.message:'Cloud operation failed',true);}
    finally{this.busy=false;this.changed();}
  }
}
