import {expect,test} from 'bun:test';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createCloud} from '../server/sync/transport';
import {creationVerifier,CREATION_CODE_TTL} from '../server/sync/creation';
import {issueSecret} from '../server/sync/credentials';
import {SyncDatabase} from '../server/sync/database';
import {fixtureCreationCode} from './fixture-creation-code';

const signingKey='1'.repeat(64),origin='https://keep.example.test';

test('verifier rejects forged, expired, future and noncanonical codes',()=>{
  const verify=creationVerifier(signingKey),now=1_000_000;
  const code=fixtureCreationCode(signingKey,now);
  expect(verify(code,now)?.expiresAt).toBe(now+CREATION_CODE_TTL);
  expect(verify(code,now+CREATION_CODE_TTL)).toBeNull();
  expect(verify(code,now-1)).toBeNull();
  expect(verify(fixtureCreationCode('2'.repeat(64),now),now)).toBeNull();
  const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const alias=code.slice(0,-1)+alphabet[alphabet.indexOf(code.at(-1)!)+1];
  expect(verify(alias,now)).toBeNull();
  expect(()=>creationVerifier('')).toThrow();
});

test('public sync requires a fresh creation code and preserves other credentials',async()=>{
  const code=fixtureCreationCode(signingKey);
  const cloud=createCloud(':memory:',origin,2,'',signingKey);
  const server=Bun.serve({hostname:'127.0.0.1',port:0,fetch:cloud.fetch,websocket:cloud.websocket});
  const request=(path:string,body?:object,requestOrigin=origin,credential?:string)=>fetch(new URL('/api/v1/'+path,server.url),{
    method:body?'POST':'GET',headers:{Origin:requestOrigin,'Content-Type':'application/json','X-Keep-Request':'1',...(credential?{Authorization:'Bearer '+credential}:{})},body:body?JSON.stringify(body):undefined
  });
  try{
    expect((await request('workspaces',{code},'https://other.example.test')).status).toBe(403);
    expect((await request('workspaces',{})).status).toBe(403);
    expect((await request('workspaces',{code:issueSecret('kc')})).status).toBe(403);
    expect((await request('workspaces',{code:fixtureCreationCode(signingKey,Math.floor(Date.now()/1000)-600)})).status).toBe(403);
    const responses=await Promise.all([request('workspaces',{code}),request('workspaces',{code})]);
    expect(responses.map(r=>r.status).sort()).toEqual([201,409]);
    const workspace=await responses.find(r=>r.status===201)!.json() as {session:string;recoveryKey:string};
    expect((await request('session')).status).toBe(401);
    expect((await request('session',undefined,origin,workspace.session)).status).toBe(200);
    const grant=await (await request('tokens',{},origin,workspace.session)).json() as {token:string};
    expect((await request('pair',{token:grant.token})).status).toBe(200);
    expect((await request('recover',{key:workspace.recoveryKey})).status).toBe(200);
    expect((await request('creation-codes',{})).status).toBe(401);
  }finally{server.stop(true);}
});

test('consumption persists across SQLite reopen and failed capacity does not burn a code',()=>{
  const dir=mkdtempSync(join(tmpdir(),'keep-codes-')),path=join(dir,'keep.sqlite');
  const verify=creationVerifier(signingKey);
  const first=verify(fixtureCreationCode(signingKey))!, second=verify(fixtureCreationCode(signingKey))!;
  try{
    let db=new SyncDatabase(path);
    const workspace=db.createWorkspace(first,1);
    expect(db.createWorkspace(second,1)).toBe('capacity');
    db.close();
    db=new SyncDatabase(path);
    expect(db.createWorkspace(first,1)).toBe('used');
    if(typeof workspace==='string')throw Error('Missing workspace');
    db.deleteWorkspace(workspace.secret);
    expect(db.createWorkspace(first,1)).toBe('used');
    expect(typeof db.createWorkspace(second,1)).toBe('object');
    db.close();
  }finally{rmSync(dir,{recursive:true,force:true});}
});
