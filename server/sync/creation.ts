import {createHmac,timingSafeEqual} from 'node:crypto';
import {digestSecret,validSecret} from './credentials';

export const CREATION_CODE_TTL = 600;
const DOMAIN = 'keep.workspace-creation.v1\0';

export function creationVerifier(signingKey:string){
  if(!/^[a-fA-F0-9]{64}$/.test(signingKey))throw Error('Invalid workspace creation signing key configuration');
  const key=Buffer.from(signingKey,'hex');
  return (code:unknown, now=Math.floor(Date.now()/1000))=>{
    if(!validSecret(code,'kc'))return null;
    const raw=Buffer.from(code.slice(3),'base64url');
    if(raw.length!==32||raw.toString('base64url')!==code.slice(3))return null;
    const created=raw.readUInt32BE(), expiresAt=created+CREATION_CODE_TTL;
    if(created>now||expiresAt<=now)return null;
    const expected=createHmac('sha256',key).update(DOMAIN).update(raw.subarray(0,16)).digest().subarray(0,16);
    if(!timingSafeEqual(raw.subarray(16),expected))return null;
    return {hash:digestSecret(code),expiresAt};
  };
}
