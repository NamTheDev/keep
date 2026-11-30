"""Live Pages spot-check using disposable local-only browser notes, not cloud data."""
import hashlib,os,time
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
URL="https://namthedev.github.io/keep/"
EXPECTED=os.environ["KEEP_EXPECTED_FINGERPRINT"]
out=Path("test-results/production");out.mkdir(parents=True,exist_ok=True)
with sync_playwright() as p:
    browser=p.chromium.launch()
    # A fresh profile must receive the actual deployed build, not an older CDN representation.
    deadline=time.monotonic()+660
    while True:
        ctx=browser.new_context(viewport={"width":1280,"height":800})
        page=ctx.new_page()
        responses=[]
        page.on("response",lambda r:responses.append(r) if "/app.js?v=" in r.url else None)
        response=page.goto(URL,wait_until="load",timeout=45000)
        expect(page.locator("#quickNoteText")).to_be_visible(timeout=15000)
        ref=page.locator('script[src*="app.js"]').first.get_attribute("src")
        print("Live document",response.status,response.headers.get("age"),response.headers.get("x-cache"),ref,flush=True)
        if ref and ref.endswith("?v="+EXPECTED):
            actual=next((r for r in responses if r.url.endswith("?v="+EXPECTED)),None)
            if actual and hashlib.sha256(actual.body()).hexdigest().startswith(EXPECTED):break
        ctx.close()
        if time.monotonic()>=deadline:raise AssertionError("Expected deployed bundle not observed")
        time.sleep(10)
    expect(page.locator("#statusText")).to_have_text("Local only")
    page.locator("#quickNoteText").fill("Production spot-check fixture")
    page.locator('[data-action="saveQuickNote"]').click()
    card=page.locator(".note-window").filter(has_text="Production spot-check fixture")
    expect(card).to_have_count(1)
    note_id=card.get_attribute("data-note")
    card.get_by_role("button",name="Move to Recycle Bin",exact=True).click()
    page.get_by_role("button",name="Undo",exact=True).click()
    expect(card).to_have_count(1)
    assert card.get_attribute("data-note")==note_id
    expect(page.locator("#toastRoot")).to_contain_text("Undone")
    page.screenshot(path=str(out/"undo.png"))
    card.get_by_role("button",name="Duplicate note",exact=True).click()
    expect(card).to_have_count(2)
    ids=card.evaluate_all("(nodes)=>nodes.map(n=>n.dataset.note)")
    assert len(set(ids))==2 and note_id in ids
    page.screenshot(path=str(out/"duplicate.png"))
    duplicate=page.locator('.note-window[data-note="'+next(i for i in ids if i!=note_id)+'"]')
    duplicate.get_by_role("button",name="Move to Recycle Bin",exact=True).click()
    page.locator('[data-view="trash"]').first.click()
    duplicate.get_by_role("button",name="Delete permanently",exact=True).click()
    expect(page.get_by_role("button",name="Cancel",exact=True)).to_be_focused()
    page.screenshot(path=str(out/"confirmation.png"))
    page.keyboard.press("Enter")
    expect(duplicate).to_have_count(1)
    duplicate.get_by_role("button",name="Delete permanently",exact=True).click()
    page.get_by_role("button",name="Continue",exact=True).click()
    expect(duplicate).to_have_count(0)
    page.locator('[data-view="notes"]').first.click()
    expect(card).to_have_count(1)
    assert card.get_attribute("data-note")==note_id
    print("PRODUCTION NOTE ACTIONS PASSED",EXPECTED,"Undo, duplicate, cancel and confirmed delete; original ID preserved.",flush=True)
    browser.close()
