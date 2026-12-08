import {createHmac,randomBytes} from 'node:crypto';

// Test issuer matching NamBot's wire format. Never used by the production API.
export function fixtureCreationCode(key:string,now=Math.floor(Date.now()/1000)){
  const raw=randomBytes(32);
  raw.writeUInt32BE(now);
  createHmac('sha256',Buffer.from(key,'hex')).update('keep.workspace-creation.v1\0')
    .update(raw.subarray(0,16)).digest().copy(raw,16,0,16);
  return 'kc_'+raw.toString('base64url');
}

if(import.meta.main){
  const key=process.env.KEEP_CREATE_SIGNING_KEY;
  if(!key||!/^[a-f0-9]{64}$/.test(key))throw Error('Test signing key required');
  console.log(fixtureCreationCode(key));
}
