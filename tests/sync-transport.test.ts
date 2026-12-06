import {expect,test} from 'bun:test';
import {createCloud} from '../server/sync/transport';
import {digestSecret,issueSecret} from '../server/sync/credentials';

test('public sync rejects other origins and requires a creation code',async()=>{
  const origin='https://keep.example.test',code=issueSecret('kc');
  const cloud=createCloud(':memory:',origin,1,'',digestSecret(code));
  const server=Bun.serve({hostname:'127.0.0.1',port:0,fetch:cloud.fetch,websocket:cloud.websocket});
  const base=server.url;
  const create=(body:object,requestOrigin=origin,credential?:string)=>fetch(new URL('/api/v1/workspaces',base),{
    method:'POST',headers:{Origin:requestOrigin,'Content-Type':'application/json','X-Keep-Request':'1',...(credential?{Authorization:"Bearer "+credential}:{})},body:JSON.stringify(body)
  });
  const session=(credential?:string)=>fetch(new URL('/api/v1/session',base),{
    headers:{Origin:origin,...(credential?{Authorization:'Bearer '+credential}:{})}
  });
  try{
    expect((await create({code},'https://other.example.test')).status).toBe(403);
    expect((await create({})).status).toBe(403);
    expect((await create({code:issueSecret('kc')})).status).toBe(403);
    const created=await create({code});
    expect(created.status).toBe(201);
    const workspace=await created.json() as {session:string};
    expect((await session()).status).toBe(401);
    expect((await session(workspace.session)).status).toBe(200);
    expect((await create({code},origin,workspace.session)).status).toBe(409);
    expect((await create({code})).status).toBe(503);
  }finally{server.stop(true);}
});
