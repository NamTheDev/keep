import type {SyncDatabase} from '../sync/database';

type Overview=ReturnType<SyncDatabase['workspaceOverview']>;
const esc=(value:string|number)=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
const utc=(value:number|null)=>value===null?'Not recorded':new Date(value).toISOString().replace('T',' ').slice(0,16);
const cell=(value:string|number)=>'<td>'+esc(value)+'</td>';
const mono=(value:string|null)=>value===null?cell('Not recorded'):'<td><code>'+esc(value)+'</code></td>';
const row=(cells:string[])=>'<tr>'+cells.join('')+'</tr>';
const table=(labels:string[],rows:string[])=>'<div class="table-responsive"><table class="table table-sm align-middle text-nowrap mb-0"><thead><tr>'+labels.map(t=>'<th scope="col">'+esc(t)+'</th>').join('')+'</tr></thead><tbody>'+
  (rows.join('')||'<tr><td colspan="'+labels.length+'">None</td></tr>')+'</tbody></table></div>';

function render(data:Overview){
  const reason=data.policy.activity==='successful-sync'?'successful synchronization':'authenticated device activity, including heartbeat';
  const workspaces=data.workspaces.map(w=>row([
    mono(w.id),mono(w.creationRef),cell(utc(w.createdAt)),cell(utc(w.lastSyncedAt)),cell(utc(w.lastAuthenticatedAt)),
    cell(w.linkedDevices),cell(w.notes),cell(utc(w.expiresAt)),cell(w.expiresAt<=data.now?'Pending cleanup':'Retained'),
  ]));
  const sessions=data.sessions.map(s=>row([mono(s.ref),mono(s.workspaceId),cell(s.role),cell(utc(s.firstLinkedAt)),cell(utc(s.lastAuthenticatedAt)),cell(s.status)]));
  return '<!doctype html><html lang="en" data-bs-theme="dark"><head><meta charset="utf-8">'+
    '<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="dark"><meta name="darkreader-lock">'+
    '<title>Keep Sync Administration</title><link rel="stylesheet" href="/bootstrap.min.css"></head>'+
    '<body><main class="container-fluid px-3 px-md-5 py-4"><h1 class="h2">Keep Sync Administration</h1>'+
    '<p class="text-body-secondary">Private workspace and session metadata. All dates are UTC. No notes or credentials are shown.</p>'+
    '<div class="alert alert-secondary" role="note"><strong>'+esc(data.policy.days)+'-day inactivity policy.</strong> The server removes the synced workspace and stops cloud sync after this window without '+
    esc(reason)+'. Expiry is estimated until the next cleanup. Local copies and independent exports or backups are not erased.</div>'+
    '<section class="card mb-4"><div class="card-body"><h2 class="h5">Workspaces ('+esc(data.workspaces.length)+')</h2>'+
    table(['Workspace ID','Creation reference','Created','Last successful sync','Last authenticated','Linked devices','Notes','Estimated expiry','Status'],workspaces)+
    '<p class="form-text mb-0 mt-2">The creation reference is a nonsecret identifier, not a code. It is not available for workspaces created before tracking began.</p></div></section>'+
    '<section class="card"><div class="card-body"><h2 class="h5">Device sessions</h2>'+
    table(['Session reference','Workspace ID','Role','First linked','Last authenticated','Status'],sessions)+
    (data.sessionListTruncated?'<p class="form-text mt-2">Most recent 500 sessions shown.</p>':'')+
    '<p class="form-text mb-0 mt-2">Authorized means credentials are not revoked or past the device timeout; it does not imply a device is online.</p></div></section>'+
    '<p class="form-text mt-3">Read-only. Refresh the page to see current data.</p></main></body></html>';
}

const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',
  'Content-Security-Policy':"default-src 'none'; style-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"};
export function configureAdmin(ownerLogin:string,overview:()=>Overview,style:()=>BodyInit){
  // This handler is mounted ONLY on a separate loopback-published listener used by Tailscale Serve.
  // Serve strips untrusted identity headers and inserts the authenticated tailnet user's login.
  if(!/^[^\s,@]+@[^\s,@]+$/.test(ownerLogin))throw Error('Invalid Keep admin owner login');
  return (req:Request)=>{
    if(req.headers.get('tailscale-user-login')!==ownerLogin)return new Response('Forbidden',{status:403,headers});
    const path=new URL(req.url).pathname;
    if(req.method!=='GET'&&req.method!=='HEAD')return new Response(null,{status:405,headers:{...headers,Allow:'GET, HEAD'}});
    const head=req.method==='HEAD';
    if(path==='/bootstrap.min.css')return new Response(head?null:style(),{headers:{...headers,'Content-Type':'text/css; charset=utf-8'}});
    if(path!=='/')return new Response('Not found',{status:404,headers});
    return new Response(head?null:render(overview()),{headers:{...headers,'Content-Type':'text/html; charset=utf-8'}});
  };
}
