import {test,expect} from 'bun:test';
import {SyncDatabase} from '../server/sync/database';
import {blankNote,type Note} from '../src/features/notes/data';
import type {Mutation,RevisionedNote} from '../src/features/sync/protocol';

function setup(){
  const db=new SyncDatabase(':memory:'),a=db.createWorkspace(),b=db.pair(db.issuePairing(a.secret).token);
  const commit=(secret:string,n:RevisionedNote,value:Note|null)=>{
    const m:Mutation={operationId:crypto.randomUUID(),noteId:n.noteId,baseRevision:n.revision,value};
    const r=db.apply(secret,m);if(r.type!=='ack')throw Error(JSON.stringify(r));return {note:r.note,operationId:m.operationId};
  };
  const make=(title:string)=>{const n={...blankNote(),title,body:'original',labels:['Work'],color:'#d7e8ff'};return commit(a.secret,{noteId:n.id,revision:0,value:null},n).note;};
  const x=make('X'),y=make('Y');
  const undo=(original:{note:RevisionedNote;operationId:string},secret=a.secret,operationId=crypto.randomUUID())=>db.apply(secret,{operationId,noteId:original.note.noteId,baseRevision:0,value:null,undoOf:original.operationId});
  const trash=()=>commit(a.secret,x,{...x.value!,trashed:true,archived:false});
  const archive=()=>commit(a.secret,x,{...x.value!,archived:true});
  const current=(n:RevisionedNote)=>db.snapshot(a.secret).notes.find(v=>v.noteId===n.noteId)!;
  return {db,a,b,x,y,commit,trash,archive,undo,current};
}
test('delete then undo restores only X; retry is idempotent',()=>{const f=setup();try{
  const d=f.trash(),id=crypto.randomUUID(),r=f.undo(d,f.a.secret,id);
  expect(r.type).toBe('ack');expect(f.undo(d,f.a.secret,id)).toEqual(r);
  expect(f.current(f.x).value).toMatchObject({trashed:false,body:'original'});
  expect(f.undo(d)).toMatchObject({type:'error',code:'undo-original-unavailable'});
}finally{f.db.close();}});
test('delete then remote body edit to X preserves all unrelated properties',()=>{const f=setup();try{
  const d=f.trash(),edited=f.commit(f.b.secret,d.note,{...d.note.value!,body:'remote edit',labels:['Remote'],pinned:true});
  expect(f.undo(d).type).toBe('ack');
  const after=f.current(f.x).value!;
  expect({...after,updatedAt:''}).toEqual({...edited.note.value!,trashed:false,updatedAt:''});
}finally{f.db.close();}});
test('delete X then remote edit to Y preserves Y',()=>{const f=setup();try{
  const d=f.trash(),y=f.commit(f.b.secret,f.y,{...f.y.value!,title:'Changed Y'});
  expect(f.undo(d).type).toBe('ack');expect(f.current(f.y)).toEqual(y.note);
}finally{f.db.close();}});
test('delete then remote permanent delete rejects without resurrection',()=>{const f=setup();try{
  const d=f.trash();f.commit(f.b.secret,d.note,null);
  expect(f.undo(d)).toMatchObject({type:'error',code:'undo-missing-note'});expect(f.current(f.x).value).toBeNull();
}finally{f.db.close();}});
test('archive then undo only reverses archive state',()=>{const f=setup();try{
  const d=f.archive(),edited=f.commit(f.b.secret,d.note,{...d.note.value!,title:'Remote title'});
  expect(f.undo(d).type).toBe('ack');
  expect({...f.current(f.x).value!,updatedAt:''}).toEqual({...edited.note.value!,archived:false,updatedAt:''});
}finally{f.db.close();}});
test('archive then remote permanent delete rejects without resurrection',()=>{const f=setup();try{
  const d=f.archive();f.commit(f.b.secret,d.note,null);
  expect(f.undo(d)).toMatchObject({type:'error',code:'undo-missing-note'});expect(f.current(f.x).value).toBeNull();
}finally{f.db.close();}});
test('affected state changed, including ABA, and foreign device are rejected',()=>{const f=setup();try{
  const d=f.trash();expect(f.undo(d,f.b.secret)).toMatchObject({type:'error',code:'undo-original-unavailable'});
  const r=f.commit(f.b.secret,d.note,{...d.note.value!,trashed:false});
  expect(f.undo(d)).toMatchObject({type:'error',code:'undo-changed'});
  const re=f.commit(f.b.secret,r.note,{...r.note.value!,trashed:true});
  expect(f.undo(d)).toMatchObject({type:'error',code:'undo-changed'});expect(f.current(f.x)).toEqual(re.note);
}finally{f.db.close();}});
test('rejected original operation cannot be undone',()=>{const f=setup();try{
  const changed=f.commit(f.b.secret,f.x,{...f.x.value!,body:'remote edit'});
  const m={operationId:crypto.randomUUID(),noteId:f.x.noteId,baseRevision:f.x.revision,value:{...f.x.value!,trashed:true}};
  expect(f.db.apply(f.a.secret,m).type).toBe('conflict');
  expect(f.undo({note:f.x,operationId:m.operationId})).toMatchObject({type:'error',code:'undo-original-unavailable'});
  expect(f.current(f.x)).toEqual(changed.note);
}finally{f.db.close();}});
