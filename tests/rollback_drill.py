"""Controlled rollback drill: isolated localhost, no production data or deployment."""
from pathlib import Path
import hashlib
import shutil
from playwright.sync_api import sync_playwright, expect

site=Path("/tmp/keep-rollback-site")
prior=Path("/tmp/keep-rollback-prior/dist")
candidate=Path("dist").resolve()
url="http://127.0.0.1:8766/"
def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()
def deploy(source):
    shutil.copytree(source,site,dirs_exist_ok=True)
def verify_build(page,source):
    page.goto(url,wait_until="load")
    response=page.request.get(url+"app.js?rollback-check="+digest(source/"app.js")[:12])
    assert response.ok
    assert hashlib.sha256(response.body()).hexdigest()==digest(source/"app.js")
    print("Verified served app.js SHA256:",digest(source/"app.js"))

with sync_playwright() as p:
    browser=p.chromium.launch()
    page=browser.new_page()
    # The cloud-enabled CI build is copied only for its assets; remove its cloud meta
    # from both staged HTML files so the drill is strictly local-only.
    def local_html(source):
        import re
        html=(source/"index.html").read_text()
        (site/"index.html").write_text(re.sub(r'<meta[^>]*name="keep-cloud"[^>]*>',"",html))
    deploy(candidate)
    local_html(candidate)
    verify_build(page,candidate)
    page.locator("#quickNoteText").fill("Rollback fixture")
    page.locator('[data-action="saveQuickNote"]').click()
    note=page.locator(".note-window").filter(has_text="Rollback fixture")
    expect(note).to_have_count(1)
    note_id=note.get_attribute("data-note")
    note.get_by_role("button",name="Move to Recycle Bin",exact=True).click()
    expect(page.locator("#toastRoot")).to_contain_text("Restore it there if needed.")
    assert page.locator('[data-action="undo"]').count()==0
    page.locator('[data-view="trash"]').first.click()
    note.get_by_role("button",name="Restore",exact=True).click()
    page.locator('[data-view="notes"]').first.click()
    expect(note).to_have_count(1)
    # Redeploy prior build at same local origin. Verify bytes and existing data.
    deploy(prior)
    local_html(prior)
    verify_build(page,prior)
    expect(note).to_have_count(1)
    assert note.get_attribute("data-note")==note_id
    note.get_by_role("button",name="Move to Recycle Bin",exact=True).click()
    expect(page.locator('[data-action="undo"]')).to_be_visible()
    page.locator('[data-view="trash"]').first.click()
    note.get_by_role("button",name="Restore",exact=True).click()
    page.locator('[data-view="notes"]').first.click()
    expect(note).to_have_count(1)
    # Restore safe candidate, not the unsafe prior build, as the end state.
    deploy(candidate)
    local_html(candidate)
    verify_build(page,candidate)
    expect(note).to_have_count(1)
    assert note.get_attribute("data-note")==note_id
    note.get_by_role("button",name="Move to Recycle Bin",exact=True).click()
    expect(page.locator("#toastRoot")).to_contain_text("Restore it there if needed.")
    assert page.locator('[data-action="undo"]').count()==0
    page.locator('[data-view="trash"]').first.click()
    note.get_by_role("button",name="Restore",exact=True).click()
    page.locator('[data-view="notes"]').first.click()
    expect(note).to_have_count(1)
    page.screenshot(path="test-results/rollback-mitigation-restored.png")
    print("CONTROLLED ROLLBACK AND MITIGATION REDEPLOY PASSED")
    browser.close()
