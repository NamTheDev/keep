"""Controlled rollback: verify actual HTML, referenced bundle, UI and retained data."""
from pathlib import Path
import hashlib
import json
import os
import re
import shutil
import time
from playwright.sync_api import sync_playwright, expect

site=Path("/tmp/keep-rollback-site")
prior=Path("/tmp/keep-rollback-prior/dist")
candidate=Path(os.environ.get("KEEP_MITIGATION_DIST","dist")).resolve()
url=os.environ.get("KEEP_ROLLBACK_URL","http://127.0.0.1:8766/")
mode=os.environ.get("KEEP_ROLLBACK_MODE","simple-http")
stamp=int(time.time())-10
def digest(data): return hashlib.sha256(data).hexdigest()
def log(label,values): print(label,json.dumps(values,sort_keys=True),flush=True)
def deploy(source):
    global stamp
    shutil.copytree(source,site,dirs_exist_ok=True)
    html=re.sub(r'<meta[^>]*name="keep-cloud"[^>]*>',"",(source/"index.html").read_text())
    target=site/"index.html"
    target.write_text(html)
    stamp+=2
    os.utime(target,(stamp,stamp))
    log("DEPLOY",{"mode":mode,"source":str(source),"last_modified_epoch":stamp,"html_sha256":digest(target.read_bytes()),"app_sha256":digest((site/"app.js").read_bytes())})
def verify_build(page,source,action):
    expected=digest((source/"app.js").read_bytes())
    seen=[]
    cdp=page.context.new_cdp_session(page)
    cdp.send("Network.enable")
    cdp.on("Network.responseReceived",lambda e:seen.append({"url":e["response"]["url"],"status":e["response"]["status"],"disk_cache":e["response"].get("fromDiskCache",False),"service_worker":e["response"].get("fromServiceWorker",False)}) if e["type"] in ("Document","Script") else None)
    rr=page.goto(url,wait_until="load") if action=="goto" else page.reload(wait_until="load")
    expect(page.locator("#quickNoteText")).to_be_visible()
    assert rr and rr.ok
    assert digest(rr.body())==digest((site/"index.html").read_bytes()),"Browser used stale HTML"
    script=page.locator('script[src*="app.js"]').first.evaluate("(e)=>e.src")
    assert script==url+"app.js?v="+expected[:12],(script,expected)
    # Read the exact referenced resource through the page, not an independent cache-busting URL.
    browser_hash=page.evaluate("""async url=>{
      const response=await fetch(url);
      if(!response.ok)throw Error('Bundle request failed');
      const bytes=await response.arrayBuffer();
      return [...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(x=>x.toString(16).padStart(2,'0')).join('');
    }""",script)
    assert browser_hash==expected,"Browser referenced wrong bundle bytes"
    log("NAVIGATION",{"mode":mode,"action":action,"document_headers":{k:rr.headers.get(k,"(absent)") for k in ("cache-control","etag","last-modified","age","vary")},"script":script,"browser_bundle_sha256":browser_hash,"resource_events":seen})
    cdp.detach()
def exercise(page,note_id,unsafe):
    note=page.locator(".note-window").filter(has_text="Rollback fixture")
    expect(note).to_have_count(1)
    assert note.get_attribute("data-note")==note_id
    note.get_by_role("button",name="Move to Recycle Bin",exact=True).click()
    expect(page.locator("#toastRoot")).to_contain_text("Moved to Recycle Bin")
    if unsafe:
        expect(page.locator('[data-action="undo"]')).to_be_visible()
    else:
        expect(page.locator("#toastRoot")).to_contain_text("Restore it there if needed.")
        expect(page.locator('[data-action="undo"]')).to_have_count(0)
        expect(page.get_by_role("button",name="Dismiss message",exact=True)).to_be_visible()
    log("UI",{"mode":mode,"undo_present":unsafe,"toast":page.locator("#toastRoot").inner_text(),"note_id":note_id})
    page.locator('[data-view="trash"]').first.click()
    expect(note).to_have_count(1)
    note.get_by_role("button",name="Restore",exact=True).click()
    page.locator('[data-view="notes"]').first.click()
    expect(note).to_have_count(1)
    assert note.get_attribute("data-note")==note_id
def fixture(page):
    page.locator("#quickNoteText").fill("Rollback fixture")
    page.locator('[data-action="saveQuickNote"]').click()
    return page.locator(".note-window").filter(has_text="Rollback fixture").get_attribute("data-note")

with sync_playwright() as p:
    browser=p.chromium.launch()
    context=browser.new_context()
    page=context.new_page()
    deploy(candidate)
    verify_build(page,candidate,"goto")
    note_id=fixture(page)
    exercise(page,note_id,False)
    deploy(prior)
    verify_build(page,prior,"reload")
    exercise(page,note_id,True)
    deploy(candidate)
    verify_build(page,candidate,"reload")
    exercise(page,note_id,False)
    page.screenshot(path=f"test-results/rollback-{mode}-warm.png")
    # Fresh browser context: same deployed build, independent storage.
    fresh=browser.new_context()
    fp=fresh.new_page()
    verify_build(fp,candidate,"goto")
    exercise(fp,fixture(fp),False)
    fp.screenshot(path=f"test-results/rollback-{mode}-fresh.png")
    log("ROLLBACK_PASSED",{"mode":mode,"same_context_storage_preserved":True,"fresh_context_verified":True})
    browser.close()
