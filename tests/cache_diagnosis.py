"""Read-only production probe and isolated cache diagnosis. No deployment or production writes."""
import hashlib
import json
import os
import re
import shutil
import time
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

SITE=Path("/tmp/keep-rollback-site")
PRIOR=Path("/tmp/keep-rollback-prior/dist")
CANDIDATE=Path(os.environ.get("KEEP_MITIGATION_DIST","dist")).resolve()
LOCAL="http://127.0.0.1:8766/"
LIVE="https://namthedev.github.io/keep/"
KEYS=("cache-control","etag","last-modified","age","vary","x-cache","x-served-by","server","date")
def digest(data): return hashlib.sha256(data).hexdigest()
def emit(label,value): print(label,json.dumps(value,sort_keys=True),flush=True)
def headers(h): return {k:h.get(k,"(absent)") for k in KEYS}
def monitor(page):
    events=[]
    session=page.context.new_cdp_session(page)
    session.send("Network.enable")
    session.on("Network.responseReceived",lambda e: events.append({
        "url":e["response"]["url"],"type":e["type"],"status":e["response"]["status"],
        "fromDiskCache":e["response"].get("fromDiskCache",False),
        "fromServiceWorker":e["response"].get("fromServiceWorker",False),
        "headers":headers({k.lower():v for k,v in e["response"]["headers"].items()})
    }) if e["type"] in ("Document","Script") else None)
    session.on("Network.responseReceivedExtraInfo",lambda e: events.append({
        "wireStatus":e["statusCode"],"headers":headers({k.lower():v for k,v in e["headers"].items()})
    }))
    return events,session
def navigate(page,events,url,action):
    events.clear()
    captured=[]
    def receive(r):
        if r.request.resource_type in ("document","script") and (r.url.startswith(url) or "/app.js" in r.url):
            captured.append(r)
    page.on("response",receive)
    response=page.reload(wait_until="load") if action=="reload" else page.goto(url,wait_until="load")
    expect(page.locator("#quickNoteText")).to_be_visible(timeout=15000)
    page.remove_listener("response",receive)
    emit("NAVIGATION",{"action":action,"url":page.url,"status":response.status if response else None,
       "script_urls":page.locator('script[src*="app.js"]').evaluate_all("(nodes)=>nodes.map(n=>n.src)"),
       "sw":page.evaluate("""async()=>({controlled:!!navigator.serviceWorker?.controller,registrations:navigator.serviceWorker? (await navigator.serviceWorker.getRegistrations()).map(r=>({scope:r.scope,active:r.active?.scriptURL})):[]})""")})
    for rr in captured:
        try: emit("EXECUTED_RESOURCE",{"url":rr.url,"status":rr.status,"sha256":digest(rr.body()),"headers":headers(rr.all_headers())})
        except Exception as e: emit("RESOURCE_BODY_UNAVAILABLE",{"url":rr.url,"error":str(e)})
    for event in events:
        if event.get("type")=="Document" or "/app.js" in event.get("url","") or event.get("wireStatus")==304:
            emit("NETWORK",event)
def direct_probe(context,url):
    rr=context.request.get(url,timeout=30000)
    emit("DIRECT_GET",{"url":rr.url,"status":rr.status,"headers":headers(rr.headers),"sha256":digest(rr.body())})
    return rr
def stage(source,stamp=None):
    shutil.copytree(source,SITE,dirs_exist_ok=True)
    html=re.sub(r'<meta[^>]*name="keep-cloud"[^>]*>',"",(source/"index.html").read_text())
    (SITE/"index.html").write_text(html)
    if stamp is not None: os.utime(SITE/"index.html",(stamp,stamp))
    emit("STAGE",{"source":str(source),"mtime_ns":(SITE/"index.html").stat().st_mtime_ns,
         "html_hash":digest((SITE/"index.html").read_bytes()),"bundle_hash":digest((SITE/"app.js").read_bytes()),
         "script":re.search(r'src="([^"]*app\.js[^"]*)"',html).group(1)})
def delete_and_restore(page,expected_id):
    note=page.locator(".note-window").filter(has_text="Cache diagnostic fixture")
    expect(note).to_have_count(1)
    assert note.get_attribute("data-note")==expected_id
    note.get_by_role("button",name="Move to Recycle Bin",exact=True).click()
    toast=page.locator("#toastRoot")
    expect(toast).to_contain_text("Moved to Recycle Bin")
    result={"undo_present":page.locator('[data-action="undo"]').count()>0,"toast":toast.inner_text()}
    emit("OBSERVED_UI",result)
    page.locator('[data-view="trash"]').first.click()
    note.get_by_role("button",name="Restore",exact=True).click()
    page.locator('[data-view="notes"]').first.click()
    expect(note).to_have_count(1)
    assert note.get_attribute("data-note")==expected_id
    return result["undo_present"]
with sync_playwright() as p:
    browser=p.chromium.launch()
    # Production is probed read-only: no notes or cloud credentials are created.
    live=browser.new_context()
    lp=live.new_page()
    try:
        ev,cdp=monitor(lp)
        direct_probe(live,LIVE)
        navigate(lp,ev,LIVE,"goto (fresh production profile)")
        script=lp.locator('script[src*="app.js"]').first.evaluate("(e)=>e.src")
        direct_probe(live,script)
        navigate(lp,ev,LIVE,"reload")
    except Exception as e: emit("LIVE_PROBE_ERROR",str(e))
    finally: live.close()
    warm=browser.new_context()
    page=warm.new_page()
    events,cdp=monitor(page)
    stamp=int(time.time())-3
    stage(CANDIDATE,stamp)
    navigate(page,events,LOCAL,"goto (fresh local profile)")
    page.locator("#quickNoteText").fill("Cache diagnostic fixture")
    page.locator('[data-action="saveQuickNote"]').click()
    note_id=page.locator(".note-window").filter(has_text="Cache diagnostic fixture").get_attribute("data-note")
    assert not delete_and_restore(page,note_id)
    stage(PRIOR,stamp+1)
    navigate(page,events,LOCAL,"goto (warm rollback)")
    assert delete_and_restore(page,note_id)
    # Deliberately reproduce a same-second Last-Modified collision.
    stage(CANDIDATE,stamp+1)
    direct_probe(warm,LOCAL+"app.js?rollback-check="+digest((SITE/"app.js").read_bytes())[:12])
    navigate(page,events,LOCAL,"goto (warm re-deploy, same Last-Modified)")
    stale=delete_and_restore(page,note_id)
    emit("COLLISION_REPRODUCED",stale)
    # No storage clearing: alter only the test origin's deployment timestamp.
    stage(CANDIDATE,stamp+2)
    navigate(page,events,LOCAL,"reload")
    assert not delete_and_restore(page,note_id)
    fresh=browser.new_context()
    fp=fresh.new_page()
    fe,fc=monitor(fp)
    navigate(fp,fe,LOCAL,"goto (fresh local profile after re-deploy)")
    fp.locator("#quickNoteText").fill("Cache diagnostic fixture")
    fp.locator('[data-action="saveQuickNote"]').click()
    fid=fp.locator(".note-window").filter(has_text="Cache diagnostic fixture").get_attribute("data-note")
    assert not delete_and_restore(fp,fid)
    emit("DIAGNOSIS_SUMMARY",{"same_second_stale_reproduced":stale,"warm_reload_with_distinct_mtime":"mitigation","fresh_after_redeploy":"mitigation"})
    browser.close()
