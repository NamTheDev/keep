"""Production verification of Phase 1. Disposable local notes only; no cloud workspace."""
import hashlib,json,os,time,traceback
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
URL="https://namthedev.github.io/keep/"
OLD="10d49dc3b614"
NEW="49d67ad050bb"
WINDOW=610
OUT=Path(os.environ.get("KEEP_VERIFY_DIR","/tmp/keep-phase1"))
OUT.mkdir(parents=True,exist_ok=True)
KEYS=("cache-control","etag","last-modified","age","vary","x-cache","x-served-by","date")
def log(label,**fields):
    line=json.dumps({"event":label,"utc":time.strftime("%Y-%m-%dT%H:%M:%SZ",time.gmtime()),**fields},sort_keys=True)
    print(line,flush=True)
    with (OUT/"trace.jsonl").open("a") as f:f.write(line+"\n")
def fingerprint(page):
    return page.locator('script[src*="app.js"]').first.evaluate("(e)=>new URL(e.src).searchParams.get('v')")
def visit(page,action,label):
    received=[]
    def capture(r):
        if r.request.resource_type in ("document","script") and r.url.startswith(URL):
            received.append(r)
    page.on("response",capture)
    r=page.reload(wait_until="load",timeout=45000) if action=="reload" else page.goto(URL,wait_until="load",timeout=45000)
    expect(page.locator("#quickNoteText")).to_be_visible(timeout=15000)
    page.remove_listener("response",capture)
    assets=[]
    for rr in received:
        try:assets.append({"url":rr.url,"status":rr.status,"sha256":hashlib.sha256(rr.body()).hexdigest(),"headers":{k:rr.headers.get(k,"(absent)") for k in KEYS}})
        except Exception as e:assets.append({"url":rr.url,"error":str(e)})
    sw=page.evaluate("""async()=>({controlled:!!navigator.serviceWorker?.controller,registrations:navigator.serviceWorker?(await navigator.serviceWorker.getRegistrations()).map(r=>r.scope):[]})""")
    fp=fingerprint(page)
    log(label,action=action,fingerprint=fp,assets=assets,service_worker=sw)
    return fp
def fixture(page):
    expect(page.locator("#statusText")).to_have_text("Local only")
    page.locator("#quickNoteText").fill("Phase 1 verification fixture")
    page.locator('[data-action="saveQuickNote"]').click()
    card=page.locator(".note-window").filter(has_text="Phase 1 verification fixture")
    expect(card).to_have_count(1)
    return card.get_attribute("data-note")
def exercise(page,nid,label,require_mitigation=True):
    expect(page.locator("#statusText")).to_have_text("Local only")
    card=page.locator(".note-window").filter(has_text="Phase 1 verification fixture")
    expect(card).to_have_count(1)
    assert card.get_attribute("data-note")==nid
    card.get_by_role("button",name="Move to Recycle Bin",exact=True).click()
    toast=page.locator("#toastRoot")
    expect(toast).to_contain_text("Moved to Recycle Bin")
    undo=page.locator('[data-action="undo"]').count()>0
    message=toast.inner_text()
    if require_mitigation:
        assert not undo,"Unsafe Undo still present"
        assert "Restore it there if needed." in message
    dismiss=page.get_by_role("button",name="Dismiss message",exact=True)
    expect(dismiss).to_be_visible()
    page.screenshot(path=str(OUT/(label+"-toast.png")))
    dismiss.focus()
    dismiss.press("Enter")
    expect(toast).to_be_empty()
    focus=page.evaluate("()=>({tag:document.activeElement?.tagName,id:document.activeElement?.id,role:document.activeElement?.getAttribute('role')})")
    page.locator('[data-view="trash"]').first.click()
    expect(card).to_have_count(1)
    card.get_by_role("button",name="Restore",exact=True).click()
    page.locator('[data-view="notes"]').first.click()
    expect(card).to_have_count(1)
    assert card.get_attribute("data-note")==nid
    log(label,undo_present=undo,toast=message,dismiss_role="button",focus_after_dismiss=focus,note_identity_preserved=True,manual_restore=True)
    page.screenshot(path=str(OUT/(label+"-restored.png")))
    return undo

def run():
    with sync_playwright() as p:
        browser=p.chromium.launch()
        warm=browser.new_context()
        page=warm.new_page()
        assert visit(page,"goto","predeploy_returning_profile")==OLD,"Unexpected starting production version"
        nid=fixture(page)
        # Separate open tab in the same profile, never reloaded until post-window.
        open_tab=warm.new_page()
        assert visit(open_tab,"goto","predeploy_open_tab")==OLD
        expect(open_tab.locator(".note-window").filter(has_text="Phase 1 verification fixture")).to_have_count(1)
        log("PREDEPLOY_READY",note_id=nid)
        (OUT/"ready").touch()
        # Probe public origin only. No credentials, workspace, or cloud writes.
        probe=browser.new_context()
        deadline=time.monotonic()+900
        while time.monotonic()<deadline:
            rr=probe.request.get(URL,headers={"Cache-Control":"no-cache"},timeout=30000)
            if rr.ok and ("app.js?v="+NEW) in rr.text():break
            time.sleep(5)
        else:raise AssertionError("Mitigation was not observed at production within polling deadline")
        seen=time.monotonic()
        log("DEPLOYMENT_OBSERVED",status=rr.status,headers={k:rr.headers.get(k,"(absent)") for k in KEYS})
        fresh=browser.new_context()
        fp=fresh.new_page()
        fresh_fp=visit(fp,"goto","immediate_fresh")
        fresh_id=fixture(fp)
        fresh_undo=exercise(fp,fresh_id,"immediate_fresh_behavior",fresh_fp==NEW)
        assert fresh_fp in (OLD,NEW)
        assert fresh_undo==(fresh_fp==OLD)
        immediate=visit(page,"reload","immediate_returning_reload")
        assert immediate in (OLD,NEW)
        assert exercise(page,nid,"immediate_returning_behavior",immediate==NEW)==(immediate==OLD)
        assert fingerprint(open_tab)==OLD
        log("already_open_tab",fingerprint=fingerprint(open_tab),note="Unreloaded document still references prior bundle; no unsafe Undo executed.")
        log("CACHE_WINDOW_WAIT",seconds=WINDOW)
        time.sleep(max(0,WINDOW-(time.monotonic()-seen)))
        post=visit(page,"goto","post_window_returning_navigation")
        assert post==NEW,"Returning profile still references old build after cache window"
        exercise(page,nid,"post_window_returning_behavior")
        assert visit(open_tab,"reload","post_window_open_tab_reload")==NEW
        exercise(open_tab,nid,"post_window_open_tab_behavior")
        after=browser.new_context()
        ap=after.new_page()
        assert visit(ap,"goto","post_window_fresh")==NEW
        exercise(ap,fixture(ap),"post_window_fresh_behavior")
        log("VERIFICATION_PASSED",elapsed_since_observed_seconds=round(time.monotonic()-seen,1),immediate_fresh=fresh_fp,immediate_returning=immediate,returning_identity_preserved=True)
        browser.close()
try:run()
except Exception as exc:
    log("VERIFICATION_FAILED",error=str(exc))
    traceback.print_exc()
    (OUT/"failed").touch()
    raise
finally:(OUT/"finished").touch()
