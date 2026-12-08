"""Integration test against an isolated cloud-enabled Bun server, never production."""
import os
import re
import sqlite3
import time
from urllib.request import Request, urlopen
from urllib.error import HTTPError
from playwright.sync_api import sync_playwright, expect
URL=os.environ.get("KEEP_CLOUD_TEST_URL","http://127.0.0.1:3011/keep/")

def settings(page, active=False):
    page.get_by_role("button",name="Settings",exact=True).click()
    group=page.locator("fieldset").filter(has=page.locator("legend",has_text="Cloud Sync"))
    expect(group.locator("form[data-cloud-activation]")).to_have_count(0 if active else 3)
    if active:
        expect(group.get_by_role("button",name="Disconnect",exact=True)).to_be_visible()
        expect(group.get_by_text("Disconnect before creating",exact=False)).to_be_visible()
        assert group.get_by_role("button",name="Disconnect",exact=True).evaluate("e => e.classList.contains('theme-danger')")
        assert not group.get_by_role("button",name="Reconnect",exact=True).evaluate("e => e.classList.contains('theme-danger')")
    return group

def activation(page,mode):
    details=page.locator(f'details[data-cloud-flow="{mode}"]')
    if not details.get_attribute("open") == "":
        details.locator("summary").click()
    return details.locator("form")

with sync_playwright() as p:
    browser=p.chromium.launch()
    # A blocked policy request should still show the build's published value, even on mobile.
    fallback=browser.new_page(viewport={"width":390,"height":844})
    fallback.route("**/api/v1/retention",lambda route:route.abort())
    fallback.goto(URL)
    if fallback.locator('meta[name="keep-published-retention-days"][content="90"]').count():
        expect(fallback.locator("#workspaceRetentionNotice")).to_contain_text("90 days without authenticated activity")
        settings(fallback)
        expect(fallback.locator("#cloudRetentionNotice")).to_contain_text("90 days without authenticated activity")
    fallback.close()
    # One browser profile may hold only one sync lock; the waiting tab takes over on close.
    lock_context=browser.new_context(viewport={"width":390,"height":844})
    primary=lock_context.new_page()
    primary.goto(URL)
    notice=primary.locator("#workspaceRetentionNotice")
    expected=("30 days without successful sync" if os.environ.get("KEEP_TEST_EXPIRY_CODE")
              else "90 days without authenticated activity")
    expect(notice).to_be_visible()
    expect(notice).to_contain_text(expected)
    expect(notice).to_contain_text("Local notes and exports stay.")
    expect(primary.locator("#quickNoteText")).to_be_visible()
    settings(primary)
    expect(primary.locator("#cloudRetentionNotice")).to_contain_text(expected)
    expect(primary.locator("#cloudTabNotice")).to_be_hidden()
    waiting=lock_context.new_page()
    waiting.goto(URL)
    settings(waiting)
    expect(waiting.locator("#cloudTabNotice")).to_contain_text("Close that tab")
    expect(waiting.locator("#cloudTabNotice")).to_be_visible()
    form=activation(waiting,"create")
    form.get_by_role("button",name="Create workspace",exact=True).click()
    error=waiting.locator(".toast-error")
    expect(error).to_contain_text("Another Keep tab is handling sync")
    assert error.bounding_box()["y"] < 64
    assert error.evaluate("""e => {
      const style=getComputedStyle(e);
      return style.getPropertyValue('--bs-toast-bg').trim()===style.getPropertyValue('--bs-danger-bg-subtle').trim();
    }""")
    assert not error.get_by_role('button',name='Dismiss message').evaluate("e => e.classList.contains('theme-danger')")
    primary.close()
    expect(waiting.locator("#cloudTabNotice")).to_be_hidden()
    form.get_by_label("Creation code",exact=True).fill("invalid-for-test")
    form.get_by_label("Creation code",exact=True).press("Enter")
    expect(error).to_contain_text("Enter a valid creation code.")
    expect(form.get_by_label("Creation code",exact=True)).to_have_value("invalid-for-test")
    lock_context.close()
    owner=browser.new_context()
    guest=browser.new_context()
    a=owner.new_page()
    b=guest.new_page()
    def accept_dialog(dialog):
        dialog.accept()
    for page in (a,b):
        page.on("dialog",accept_dialog)
        page.goto(URL)
        settings(page)
    bj=activation(b,"join")
    bj.get_by_label("Sync code",exact=True).fill("not-a-code")
    bj.get_by_role("button",name="Join workspace",exact=True).click()
    expect(b.locator(".toast-error")).to_contain_text("Enter a valid sync code.")
    ar=activation(a,"recover")
    ar.get_by_label("Recovery key",exact=True).fill("kp_"+"b"*43)
    ar.get_by_role("button",name="Recover access",exact=True).click()
    expect(a.locator(".toast-error")).to_contain_text("Enter a valid recovery key.")
    ac=activation(a,"create")
    create_button=ac.get_by_role("button",name="Create workspace",exact=True)
    assert create_button.evaluate("(e)=>e.classList.contains('btn-solid')")
    create_button.click()
    expect(a.locator(".toast-error")).to_contain_text("Enter a valid creation code.")
    ac.get_by_label("Creation code",exact=True).fill(os.environ.get("KEEP_TEST_CREATION_CODE","kc_"+"a"*43))
    create_button.click()
    expect(a.locator("#cloudSyncCode")).to_have_value(re.compile(r"^kp_"),timeout=15000)
    expect(a.locator("#cloudSecret")).to_have_value(re.compile(r"^kr_"),timeout=15000)
    recovery=a.locator("#cloudSecret").input_value()
    token=a.locator("#cloudSyncCode").input_value()
    expect(a.locator("#statusText")).to_have_text("Synced",timeout=15000)
    bj=activation(b,"join")
    bj.get_by_label("Sync code",exact=True).fill(token)
    bj.get_by_role("button",name="Join workspace",exact=True).click()
    expect(b.locator("#statusText")).to_have_text("Synced",timeout=15000)
    for page in (a,b):
        group=page.locator("fieldset").filter(has=page.locator("legend",has_text="Cloud Sync"))
        expect(group.locator("form[data-cloud-activation]")).to_have_count(0)
        expect(group.get_by_role("button",name="Reconnect",exact=True)).to_be_visible()
        expect(group.get_by_role("button",name="Disconnect",exact=True)).to_be_visible()
        expect(group.get_by_text("Disconnect before creating",exact=False)).to_be_visible()
        assert group.get_by_role("button",name="Disconnect",exact=True).evaluate("e => e.classList.contains('theme-danger')")
        assert not group.get_by_role("button",name="Reconnect",exact=True).evaluate("e => e.classList.contains('theme-danger')")
        page.get_by_role("button",name="OK",exact=True).click()
    a.locator("#quickNoteText").fill("Owner sync integration")
    a.locator("#quickActions").get_by_role("button",name="Save note",exact=True).click()
    expect(b.get_by_text("Owner sync integration",exact=True)).to_be_visible(timeout=10000)
    b.locator("#quickNoteText").fill("Guest sync integration")
    b.locator("#quickActions").get_by_role("button",name="Save note",exact=True).click()
    expect(a.get_by_text("Guest sync integration",exact=True)).to_be_visible(timeout=10000)
    card_a=a.locator(".note-window").filter(has_text="Owner sync integration")
    card_b=b.locator(".note-window").filter(has_text="Owner sync integration")
    original_id=card_a.get_attribute("data-note")
    card_a.get_by_role("button",name="Move to Recycle Bin",exact=True).click()
    expect(a.get_by_role("button",name="Undo",exact=True)).to_be_visible()
    expect(card_b).to_have_count(0,timeout=10000)
    # Device B edits another note after the deletion has propagated.
    other=b.locator(".note-window").filter(has_text="Guest sync integration")
    other.get_by_role("button",name="Edit note",exact=True).click()
    b.locator("#editBody").fill("Guest concurrent edit preserved")
    b.get_by_role("button",name="Save note",exact=True).click()
    expect(a.get_by_text("Guest concurrent edit preserved",exact=True)).to_be_visible(timeout=10000)
    a.get_by_role("button",name="Undo",exact=True).click()
    expect(a.locator("#toastRoot")).to_contain_text("Undone",timeout=10000)
    expect(card_b).to_have_count(1,timeout=10000)
    assert card_b.get_attribute("data-note")==original_id
    expect(a.get_by_text("Guest concurrent edit preserved",exact=True)).to_be_visible()
    expect(b.get_by_text("Guest concurrent edit preserved",exact=True)).to_be_visible()
    expect(card_a).to_have_count(1)
    # Exercise a real remote permanent deletion and the explicit rejection toast.
    card_a.get_by_role("button",name="Move to Recycle Bin",exact=True).click()
    expect(card_b).to_have_count(0,timeout=10000)
    b.locator('[data-view="trash"]').first.click()
    card_b.get_by_role("button",name="Delete permanently",exact=True).click()
    b.get_by_role("button",name="Continue",exact=True).click()
    expect(card_b).to_have_count(0,timeout=10000)
    a.get_by_role("button",name="Undo",exact=True).click()
    expect(a.locator("#toastRoot")).to_contain_text("Note no longer exists.",timeout=10000)
    a.locator('[data-view="trash"]').first.click()
    expect(card_a).to_have_count(0)
    a.locator('[data-view="notes"]').first.click()
    b.locator('[data-view="notes"]').first.click()
    b.get_by_role("button",name="Settings",exact=True).click()
    b.get_by_role("button",name="Disconnect",exact=True).click()
    expect(b.locator("#statusText")).to_have_text("Local only",timeout=15000)
    b.get_by_role("button",name="OK",exact=True).click()
    expect(b.get_by_text("Guest concurrent edit preserved",exact=True)).to_be_visible()
    expect(a.locator("#statusText")).to_have_text("Synced",timeout=10000)
    settings(b)
    bj=activation(b,"join")
    bj.get_by_label("Sync code",exact=True).fill(token)
    bj.get_by_role("button",name="Join workspace",exact=True).click()
    expect(b.locator("#statusText")).to_have_text("Synced",timeout=15000)
    settings(a,True)
    a.locator('details[data-cloud-flow="manage"] summary').click()
    a.get_by_role("button",name="Replace sync code",exact=True).click()
    expect(b.locator("#statusText")).to_contain_text("Access revoked",timeout=10000)
    b.get_by_role("button",name="OK",exact=True).click()
    b.get_by_role("button",name="Settings",exact=True).click()
    b.get_by_role("button",name="Keep a local copy",exact=True).click()
    expect(b.locator("#statusText")).to_have_text("Local only",timeout=10000)
    b.get_by_role("button",name="OK",exact=True).click()
    expect(b.get_by_text("Guest concurrent edit preserved",exact=True)).to_be_visible()
    a.get_by_role("button",name="OK",exact=True).click()
    a.reload()
    expect(a.get_by_text("Guest concurrent edit preserved",exact=True)).to_be_visible(timeout=10000)
    expect(a.locator("#statusText")).to_have_text("Synced",timeout=10000)
    settings(a,True)
    a.remove_listener("dialog",accept_dialog)
    a.on("dialog",lambda d:d.accept(recovery) if d.type=="prompt" else d.accept())
    a.locator('details[data-cloud-flow="manage"] summary').click()
    a.get_by_role("button",name="Delete cloud workspace",exact=True).click()
    expect(a.locator("#statusText")).to_have_text("Local only",timeout=15000)
    expect(a.locator("form[data-cloud-activation]")).to_have_count(3)
    assert a.evaluate("localStorage.getItem('keep-cloud-test-v1')") is None
    assert "Guest concurrent edit preserved" in a.evaluate("localStorage.getItem('keep-cloud-test-v1-disconnected')")
    # Only the isolated CI listener/database. Backdate one synthetic workspace and run
    # the ordinary server cleanup path; prove revoked sync does not delete browser notes.
    expiry_code = os.environ.get("KEEP_TEST_EXPIRY_CODE")
    if expiry_code:
        assert URL == "http://127.0.0.1:3011/keep/"
        assert os.environ.get("KEEP_DATABASE_PATH") == "/tmp/keep-cloud-ci.sqlite"
        assert os.environ.get("KEEP_RETENTION_DAYS") == "30"
        a.get_by_role("button",name="OK",exact=True).click()
        settings(a)
        expect(a.locator("#cloudRetentionNotice")).to_contain_text("30 days without successful sync")
        ac=activation(a,"create")
        ac.get_by_label("Creation code",exact=True).fill(expiry_code)
        ac.get_by_role("button",name="Create workspace",exact=True).click()
        expect(a.locator("#statusText")).to_have_text("Synced",timeout=15000)
        a.get_by_role("button",name="OK",exact=True).click()
        expect(a.get_by_text("Guest concurrent edit preserved",exact=True)).to_be_visible()
        workspace=a.evaluate("JSON.parse(localStorage.getItem('keep-cloud-test-v1')).identity.workspaceId")
        old=int(time.time()*1000)-31*86400000
        with sqlite3.connect("/tmp/keep-cloud-ci.sqlite") as db:
            assert db.execute("UPDATE workspaces SET created_at=?,last_synced_at=? WHERE id=?",(old,old,workspace)).rowcount==1
        request=Request("http://127.0.0.1:3010/api/v1/recover",data=b'{}',headers={
            "Origin":"http://127.0.0.1:3011","Content-Type":"application/json","X-Keep-Request":"1"})
        try:
            with urlopen(request,timeout=8):
                raise AssertionError("unexpected recovery success")
        except HTTPError as e:
            assert e.code==400
        with sqlite3.connect("/tmp/keep-cloud-ci.sqlite") as db:
            assert db.execute("SELECT 1 FROM workspaces WHERE id=?",(workspace,)).fetchone() is None
            assert db.execute("SELECT 1 FROM notes WHERE workspace_id=?",(workspace,)).fetchone() is None
        expect(a.locator("#statusText")).to_contain_text("Access revoked",timeout=15000)
        expect(a.get_by_text("Guest concurrent edit preserved",exact=True)).to_be_visible()
        settings(a,True)
        a.get_by_role("button",name="Keep a local copy",exact=True).click()
        expect(a.locator("#statusText")).to_have_text("Local only",timeout=10000)
        a.get_by_role("button",name="OK",exact=True).click()
        expect(a.get_by_text("Guest concurrent edit preserved",exact=True)).to_be_visible()
        print("Inactive server workspace expires; browser copy retained: PASS")
    browser.close()
    print("Cloud pairing, sync, Undo, revocation and local recovery: PASS")
