"""Integration test against an isolated cloud-enabled Bun server, never production."""
import os
import re
from playwright.sync_api import sync_playwright, expect
URL=os.environ.get("KEEP_CLOUD_TEST_URL","http://127.0.0.1:3011/keep/")

def settings(page, active=False):
    page.get_by_role("button",name="Settings",exact=True).click()
    group=page.locator("fieldset").filter(has=page.locator("legend",has_text="Cloud Sync"))
    expect(group.get_by_role("button")).to_have_text(["Sync","Takedown"] if active else ["Sync"])
    return group

with sync_playwright() as p:
    browser=p.chromium.launch()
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
        expect(page.locator("#cloudCredential")).to_be_visible()
    b.locator("#cloudCredential").fill("not-a-code")
    b.get_by_role("button",name="Sync",exact=True).click()
    expect(b.locator(".toast-error")).to_contain_text("Enter a valid sync code or recovery key.")
    assert a.get_by_role("button",name="Sync",exact=True).evaluate("(e)=>e.classList.contains('btn-solid')")
    assert a.locator("#cloudCredential").input_value()==""
    a.get_by_role("button",name="Sync",exact=True).click()
    expect(a.locator("#cloudSyncCode")).to_have_value(re.compile(r"^kp_"),timeout=15000)
    expect(a.locator("#cloudSecret")).to_have_value(re.compile(r"^kr_"),timeout=15000)
    recovery=a.locator("#cloudSecret").input_value()
    token=a.locator("#cloudSyncCode").input_value()
    expect(a.locator("#statusText")).to_have_text("Synced",timeout=15000)
    b.locator("#cloudCredential").fill(token)
    b.get_by_role("button",name="Sync",exact=True).click()
    expect(b.locator("#statusText")).to_have_text("Synced",timeout=15000)
    for page in (a,b):
        group=page.locator("fieldset").filter(has=page.locator("legend",has_text="Cloud Sync"))
        expect(group.get_by_role("button")).to_have_text(["Sync","Takedown"])
        page.get_by_role("button",name="OK",exact=True).click()
    a.locator("#quickNoteText").fill("Owner sync integration")
    a.locator("#quickActions").get_by_role("button",name="Save note",exact=True).click()
    expect(b.get_by_text("Owner sync integration",exact=True)).to_be_visible(timeout=10000)
    b.locator("#quickNoteText").fill("Guest sync integration")
    b.locator("#quickActions").get_by_role("button",name="Save note",exact=True).click()
    expect(a.get_by_text("Guest sync integration",exact=True)).to_be_visible(timeout=10000)
    settings(a,True)
    a.get_by_role("button",name="Sync",exact=True).click()
    expect(b.locator("#statusText")).to_contain_text("Access revoked",timeout=10000)
    a.get_by_role("button",name="OK",exact=True).click()
    a.reload()
    expect(a.get_by_text("Guest sync integration",exact=True)).to_be_visible(timeout=10000)
    expect(a.locator("#statusText")).to_have_text("Synced",timeout=10000)
    settings(a,True)
    a.remove_listener("dialog",accept_dialog)
    a.on("dialog",lambda d:d.accept(recovery) if d.type=="prompt" else d.accept())
    a.get_by_role("button",name="Takedown",exact=True).click()
    expect(a.locator("#statusText")).to_have_text("Local only",timeout=15000)
    expect(a.locator("#cloudCredential")).to_be_visible()
    assert a.evaluate("localStorage.getItem('keep-cloud-test-v1')") is None
    assert "Guest sync integration" in a.evaluate("localStorage.getItem('keep-cloud-test-v1-disconnected')")
    browser.close()
