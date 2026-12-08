import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import type {SyncDatabase} from '../sync/database';

type Overview=ReturnType<SyncDatabase['workspaceOverview']>;
const esc=(value:string|number)=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
const utc=(value:number|null)=>value===null?'Not recorded':new Date(value).toISOString().replace('T',' ').slice(0,16);
const cell=(value:string|number)=>'<td>'+esc(value)+'</td>';
const mono=(value:string|null)=>value===null?cell('Not recorded'):'<td><code>'+esc(value)+'</code></td>';
const row=(cells:string[])=>'<tr>'+cells.join('')+'</tr>';
const table=(labels:string[],rows:string[])=>'<div class="table-responsive"><table class="table table-sm align-middle text-nowrap mb-0"><thead><tr>'+labels.map(t=>'<th scope="col">'+esc(t)+'</th>').join('')+'</tr></thead><tbody>'+
  (rows.join('')||'<tr><td colspan="'+labels.length+'">None</td></tr>')+'</tbody></table></div>';

function page(title:string,content:string){
  return '<!doctype html><html lang="en" data-bs-theme="dark"><head><meta charset="utf-8">'+
    '<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="dark"><meta name="darkreader-lock">'+
    '<title>'+esc(title)+'</title><link rel="stylesheet" href="/bootstrap.min.css"></head>'+
    '<body><main class="container-fluid px-3 px-md-5 py-4">'+content+'</main></body></html>';
}

function render(data:Overview){
  const workspaces=data.workspaces.map(w=>row([
    mono(w.id),mono(w.creationRef),cell(utc(w.createdAt)),cell(utc(w.lastSyncedAt)),cell(utc(w.lastAuthenticatedAt)),
    cell(w.linkedDevices),cell(w.notes),cell(utc(w.expiresAt)),cell(w.expiresAt<=data.now?'Pending cleanup':'Retained'),
    '<td><a class="btn btn-outline-danger btn-sm" href="/workspaces/delete?id='+encodeURIComponent(w.id)+'" aria-label="Review deletion for workspace '+esc(w.id)+'">Delete</a></td>',
  ]));
  const sessions=data.sessions.map(s=>row([mono(s.ref),mono(s.workspaceId),cell(s.role),cell(utc(s.firstLinkedAt)),cell(utc(s.lastAuthenticatedAt)),cell(s.status)]));
  return page('Keep Sync Administration','<h1 class="h2">Keep Sync Administration</h1>'+
    '<p class="text-body-secondary">Private workspace and session metadata. All dates are UTC. No notes or credentials are shown.</p>'+
    '<section class="card mb-4"><div class="card-body"><h2 class="h5">Workspaces ('+esc(data.workspaces.length)+')</h2>'+
    table(['Workspace ID','Creation reference','Created','Last successful sync','Last authenticated','Linked devices','Notes','Estimated expiry','Status','Actions'],workspaces)+
    '<p class="form-text mb-0 mt-2">The creation reference is a nonsecret identifier, not a code. It is not available for workspaces created before tracking began.</p></div></section>'+
    '<section class="card"><div class="card-body"><h2 class="h5">Device sessions</h2>'+
    table(['Session reference','Workspace ID','Role','First linked','Last authenticated','Status'],sessions)+
    (data.sessionListTruncated?'<p class="form-text mt-2">Most recent 500 sessions shown.</p>':'')+
    '<p class="form-text mb-0 mt-2">Authorized means credentials are not revoked or past the device timeout; it does not imply a device is online.</p></div></section>'+
    '<p class="form-text mt-3">Refresh the page to see current data.</p>');
}

function renderConfirmation(id:string,challenge:string){
  return page('Delete Keep workspace','<h1 class="h2">Delete workspace?</h1>'+
    '<p>Workspace ID: <code>'+esc(id)+'</code></p>'+
    '<p class="alert alert-danger">This permanently deletes this workspace’s server copy and stops sync for its devices. Local notes and separate backups are not deleted.</p>'+
    '<form method="POST" action="/workspaces/delete"><input type="hidden" name="id" value="'+esc(id)+'">'+
    '<input type="hidden" name="challenge" value="'+esc(challenge)+'">'+
    '<label class="form-label" for="confirmation">Type the exact workspace ID to confirm</label>'+
    '<input class="form-control mb-3 w-auto" id="confirmation" name="confirmation" required maxlength="36" spellcheck="false" autocomplete="off" autocapitalize="none">'+
    '<button type="submit" class="btn btn-danger me-2">Permanently delete workspace</button><a class="btn btn-secondary" href="/">Cancel</a></form>');
}

const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',
  'Content-Security-Policy':"default-src 'none'; style-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"};
const html=(content:string|null,status=200)=>new Response(content,{status,headers:{...headers,'Content-Type':'text/html; charset=utf-8'}});
const workspaceId=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const DELETE_PATH='/workspaces/delete';
export function configureAdmin(ownerLogin:string,origin:string,overview:()=>Overview,style:()=>BodyInit,remove:(id:string)=>boolean){
  // Separate loopback-published listener. Serve replaces incoming identity headers.
  if(!/^[^\s,@]+@[^\s,@]+$/.test(ownerLogin))throw Error('Invalid Keep admin owner login');
  if(!origin.startsWith('https://')||new URL(origin).origin!==origin)throw Error('Invalid Keep admin HTTPS origin');
  const csrfKey=randomBytes(32);
  const sign=(id:string,expires:number)=>createHmac('sha256',csrfKey).update(id+':'+expires).digest();
  const valid=(id:string,challenge:string)=>{
    const m=/^(\d{13})\.([0-9a-f]{64})$/.exec(challenge);
    return !!m&&Number(m[1])>Date.now()&&timingSafeEqual(sign(id,Number(m[1])),Buffer.from(m[2]!,'hex'));
  };
  const mistake=(message:string,status:number)=>html(page('Workspace not deleted',
    '<h1 class="h2">Workspace not deleted</h1><p role="alert">'+esc(message)+'</p><a href="/">Back to workspaces</a>'),status);
  return async (req:Request)=>{
    if(req.headers.get('tailscale-user-login')!==ownerLogin)return new Response('Forbidden',{status:403,headers});
    const url=new URL(req.url),path=url.pathname,head=req.method==='HEAD';
    if(path===DELETE_PATH&&req.method==='POST'){
      if(req.headers.get('origin')!==origin)return mistake('Open the private dashboard and try again.',403);
      if(req.headers.get('content-type')?.split(';')[0]!=='application/x-www-form-urlencoded')return mistake('Invalid form.',415);
      const form=new URLSearchParams(await req.text());
      const id=form.get('id')??'',confirmation=form.get('confirmation')??'',challenge=form.get('challenge')??'';
      if(!workspaceId.test(id)||!valid(id,challenge))return mistake('This confirmation is invalid or expired. Open a new one and retry.',403);
      if(confirmation!==id)return mistake('The typed ID did not match. Open a new confirmation and retry.',400);
      if(!remove(id))return mistake('That workspace no longer exists.',404);
      return html(page('Workspace deleted','<h1 class="h2">Workspace deleted</h1><p role="status">The server copy was deleted. Local copies were not changed.</p><a href="/">Back to workspaces</a>'));
    }
    if(req.method!=='GET'&&!head)return new Response(null,{status:405,headers:{...headers,Allow:path===DELETE_PATH?'GET, HEAD, POST':'GET, HEAD'}});
    if(path==='/bootstrap.min.css')return new Response(head?null:style(),{headers:{...headers,'Content-Type':'text/css; charset=utf-8'}});
    if(path===DELETE_PATH){
      const id=url.searchParams.get('id')??'';
      if(!workspaceId.test(id)||!overview().workspaces.some(w=>w.id===id))return mistake('That workspace was not found.',404);
      const expires=Date.now()+5*60_000;
      return html(head?null:renderConfirmation(id,expires+'.'+sign(id,expires).toString('hex')));
    }
    if(path!=='/')return new Response('Not found',{status:404,headers});
    return html(head?null:render(overview()));
  };
}
