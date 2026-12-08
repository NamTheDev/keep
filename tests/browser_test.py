"""Portable Playwright browser tests against a running keep development server.

Run `bun run build && NODE_ENV=production bun run start` separately, then execute
`python -m pip install playwright==1.56.0`,
`python -m playwright install chromium`, and `python tests/browser_test.py`.
"""
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
import os

root=Path(__file__).resolve().parent.parent
base_url=os.environ.get('KEEP_BASE_URL','http://127.0.0.1:3000')
results=root/'test-results'
results.mkdir(exist_ok=True)
with sync_playwright() as p:
    browser=p.chromium.launch(headless=True)
    page=browser.new_page(viewport={'width':1440,'height':900},device_scale_factor=1,accept_downloads=True)
    errors=[]
    page.on('pageerror',lambda e:errors.append(str(e)))
    page.goto(base_url + ('&' if '?' in base_url else '?') + 'utm_source=chatgpt.com',wait_until='load')
    assert page.title() == 'keep', 'The website title must be exactly keep'
    assert page.locator('link[rel="icon"]').get_attribute('href') == './favicon.svg'
    assert 'utm_source' not in page.url, 'Remove tracking parameters from the canonical address'
    assert page.locator(".header-description").inner_text() == "Local-first notes"
    assert page.locator(".marquee-track, .marquee-toggle, .header-links").count() == 0
    assert page.locator("#navRoot").is_visible()
    def assert_stock_theme(target):
        assert target.evaluate("""() => ({
          meta:document.querySelector('meta[name="color-scheme"]')?.content,
          root:document.documentElement.dataset.bsTheme,
          computed:getComputedStyle(document.documentElement).colorScheme,
          browser:document.querySelector('meta[name="theme-color"]')?.content,
          darkReaderLock:document.querySelectorAll('meta[name="darkreader-lock"]').length,
          brandAccent:getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()
        })""")=={
          'meta':'dark','root':'dark','computed':'dark',
          'browser':'#212529',
          'darkReaderLock':1,'brandAccent':''
        }
    assert_stock_theme(page)
    # A remembered Light value and a Light OS scheme cannot override the app.
    page.emulate_media(color_scheme='light')
    page.evaluate("localStorage.setItem('keep-appearance','light')")
    page.route('**/app.js*', lambda route: route.abort())
    page.reload(wait_until='load')
    assert_stock_theme(page)
    page.unroute('**/app.js*')
    page.reload(wait_until='load')
    assert_stock_theme(page)
    assert not page.locator('script[src*="theme.js"]').count()
    assert page.locator('link[href="./bootstrap.min.css"]').count() == 1
    assert page.locator('link[href^="./config.css"], script[src="./theme-signal.js"]').count() == 0
    expect(page.locator('.note-window')).to_have_count(0)
    expect(page.get_by_text('An empty and depressing workspace...',exact=True)).to_be_visible()
    assert page.locator('[data-action="reset"]').count()==0
    assert page.get_by_text('Restore samples',exact=True).count()==0
    # Create explicit test data; production no longer provides sample notes.
    page.locator('#quickNoteText').fill('Visual fixture')
    page.locator('[data-action="saveQuickNote"]').click()
    expect(page.locator('.note-window')).to_have_count(1)
    assert page.evaluate("JSON.parse(localStorage.getItem('notekeep98-v1')).labels.length")==0
    footer=page.locator('.note-window .note-foot')
    assert footer.locator('button').evaluate_all("(nodes)=>nodes.map(n=>n.getAttribute('aria-label'))")==[
        'Edit note','Change color','Add reminder','Edit labels','Archive','Duplicate note','Move to Recycle Bin']
    def assert_danger_outline(target):
        assert target.evaluate("""button => {
          const theme=getComputedStyle(button);
          const danger=theme.getPropertyValue('--bs-danger-fg').trim();
          return danger && theme.getPropertyValue('--bs-btn-color').trim()===danger;
        }""")
    assert_danger_outline(footer.get_by_role('button',name='Move to Recycle Bin',exact=True))
    assert not footer.get_by_role('button',name='Archive',exact=True).evaluate("e => e.classList.contains('theme-danger')")
    assert page.locator('[data-kind="more"]').count()==0
    assert page.locator('.material-symbols-rounded').count() > 12
    assert page.locator('#navRoot .ui-icon').first.evaluate('(e)=>e.textContent.trim().length>0')
    assert page.locator('.toolbar, .menu-bar').count() == 0
    # Keep the note board geometry after the palette change.
    spacing=page.evaluate("""() => {
      const root=getComputedStyle(document.documentElement);
      const style=(s)=>getComputedStyle(document.querySelector(s));
      return {
        gutter:root.getPropertyValue('--content-gutter').trim(),
        gap:root.getPropertyValue('--content-gap').trim(),
        cardInset:root.getPropertyValue('--card-inset').trim(),
        headingLeft:style('.content-heading').paddingLeft,
        noteInset:style('.note-window .note-paper').paddingLeft,
        gridGap:style('.note-grid').columnGap
      };
    }""")
    assert spacing=={
      'gutter':'20px','gap':'12px','cardInset':'14px',
      'headingLeft':'20px','noteInset':'14px','gridGap':'12px'
    }, spacing
    assert page.locator('.page-kicker, .page-desc').count() == 0
    assert page.locator('#navRoot [data-action="settings"]').is_visible()
    visual=page.evaluate("""() => {
      const style=s=>getComputedStyle(document.querySelector(s));
      return {
        bg:style('.desktop').backgroundColor,
        surface:style('.note-window').backgroundColor,
        font:style('body').fontFamily,
        primary:style('[data-action="newNote"]').backgroundColor,
        primaryClass:document.querySelector('[data-action="newNote"]').classList.contains('theme-primary')
      };
    }""")
    assert visual['bg'] == visual['surface'] and visual['bg'] != 'rgb(255, 255, 255)', visual
    assert 'BlinkMacSystemFont' in visual['font'] and 'Source Sans 3' not in visual['font'], visual
    assert visual['primaryClass'] and visual['primary'] != 'rgba(0, 0, 0, 0)', visual
    page.screenshot(path=str(results/'desktop-bootstrap.png'),full_page=True)
    page.locator('[data-action="settings"]').first.click()
    expect(page.get_by_role('dialog',name='Settings')).to_be_visible()
    expect(page.get_by_label('Theme',exact=True)).to_have_count(0)
    assert_stock_theme(page)
    page.emulate_media(color_scheme='dark')
    page.reload(wait_until='load')
    assert_stock_theme(page)
    expect(page.locator('.note-window')).to_have_count(1)
    # Quick note is a genuine textarea, directly editable without a modal.
    quick=page.locator('#quickNoteText')
    assert quick.evaluate('(e)=>e.tagName')=='TEXTAREA'
    quick.fill('A fast note from the composer')
    assert page.locator('#quickNoteTitle').is_visible()
    assert page.locator('#quickActions').is_visible()
    page.locator('#quickNoteTitle').fill('Quick capture')
    quick.press('Control+Enter')
    assert page.locator('.note-window').filter(has_text='Quick capture').count()==1
    assert page.locator('.note-window').filter(has_text='A fast note from the composer').count()==1
    assert quick.input_value()==''
    assert page.locator('#quickNoteTitle').is_hidden()
    assert page.locator('#quickActions').is_hidden()
    # Multiline body and action button; saved after reload.
    quick.fill('First line' + chr(10) + 'Second line')
    page.locator('[data-action="saveQuickNote"]').click()
    assert page.locator('.note-window').filter(has_text='First line').count()==1
    assert page.evaluate("""() => JSON.parse(localStorage.getItem('notekeep98-v1')).notes.some(n=>n.body.split(String.fromCharCode(10)).join('|')==='First line|Second line')""")
    quick.fill('Unsaved text')
    quick.press('Escape')
    assert quick.input_value()==''
    assert page.locator('.note-window').filter(has_text='Unsaved text').count()==0
    page.reload(wait_until='load')
    assert page.locator('.note-window').filter(has_text='Quick capture').count()==1
    # open and save note
    page.locator('#navRoot [data-action="newNote"]').click()
    assert page.locator('#editTitle').count()==1
    page.locator('#editTitle').fill('QA Note 98')
    page.locator('#editBody').fill('Testing notes')
    page.locator('[data-action="saveEditor"]').click()
    assert page.locator('.note-window').filter(has_text='QA Note 98').count()==1
    # search
    # Search is a standalone rounded control, not a connected input group.
    search = page.locator('#searchInput')
    assert 'rounded-5' in search.get_attribute('class').split()
    assert 'rounded-6' in page.locator('.note-window').first.get_attribute('class').split()
    def assert_search_radius():
        radii = search.evaluate("""(el) => {
          const css = getComputedStyle(el);
          return [css.borderTopLeftRadius, css.borderTopRightRadius,
                  css.borderBottomLeftRadius, css.borderBottomRightRadius];
        }""")
        expected = '8px' # Stock Bootstrap rounded-5
        assert radii == [expected] * 4, radii
    assert_search_radius()
    page.locator('#searchInput').fill('QA Note 98')
    assert_search_radius()
    assert page.locator('.note-window').count()==1
    page.locator('#clearSearch').click()
    # checklist
    page.locator('#navRoot [data-action="newChecklist"]').click()
    page.locator('#editTitle').fill('QA List 98')
    page.locator('.editor-check-row .item-text').first.fill('one')
    assert page.locator('.editor-check-row .item-text').first.input_value()=='one'
    page.locator('[data-action="addItem"]').click()
    assert page.locator('.editor-check-row .item-text').first.input_value()=='one', 'Adding a checklist item must not discard existing text'
    page.locator('.editor-check-row .item-text').last.fill('two')
    page.locator('.editor-check-row .item-check').last.check()
    editor_rows=page.locator('.editor-check-row')
    assert editor_rows.count()==2, f'Expected two editor checklist rows, got {editor_rows.count()}'
    editor_values=page.locator('.editor-check-row .item-text').evaluate_all('(nodes) => nodes.map(node => node.value)')
    assert editor_values==['one','two'], f'Checklist input values changed before save: {editor_values}'
    page.locator('[data-action="saveEditor"]').click()
    saved_checks=page.locator('.note-window').filter(has_text='QA List 98').locator('input[data-action="checkItem"]')
    try:
        expect(saved_checks).to_have_count(2)
    except AssertionError:
        print('Checklist persistence diagnostic:',
              page.evaluate("""() => {
                const saved = JSON.parse(localStorage.getItem('notekeep98-v1') || '{}');
                const list = saved.notes?.find(note => note.title === 'QA List 98');
                return { items: list?.items, checklist: list?.checklist };
              }"""))
        raise
    # pin
    card=page.locator('.note-window').filter(has_text='QA Note 98')
    card.locator('[data-action="pin"]').click()
    assert card.locator('.pinned').count()==1
    # color
    card.locator('[data-kind="color"]').click()
    page.locator('.swatch[title="Sky"]').click()
    assert 'd7e8ff' in card.get_attribute('style')
    # labels
    page.locator('summary',has_text='Labels').click()
    page.locator('[data-action="manageLabels"]').first.click()
    page.locator('#newLabelInput').fill('QA Label')
    page.locator('[data-action="addLabel"]').click()
    page.locator('[data-action="closeDialog"]').last.click()
    card=page.locator('.note-window').filter(has_text='QA Note 98')
    card.locator('[data-kind="labels"]').click()
    page.locator('input[data-value="QA Label"]').check()
    page.locator('summary',has_text='Labels').click()
    page.locator('[data-view="label:QA Label"]').click()
    assert page.locator('.note-window').count()==1
    # archive + restore
    page.locator('[data-view="notes"]').first.click()
    card=page.locator('.note-window').filter(has_text='QA Note 98')
    card.locator('[data-action="archive"]').click()
    page.locator('[data-view="archive"]').first.click()
    assert page.locator('.note-window').filter(has_text='QA Note 98').count()==1
    page.locator('.note-window').filter(has_text='QA Note 98').locator('[data-action="archive"]').click()
    page.locator('[data-view="notes"]').first.click()
    # delete and restore
    card=page.locator('.note-window').filter(has_text='QA Note 98')
    original_id=card.get_attribute('data-note')
    card.get_by_role('button',name='Move to Recycle Bin',exact=True).click()
    expect(card).to_have_count(0)
    expect(page.locator('#toastRoot')).to_contain_text('Moved to Recycle Bin')
    expect(page.locator('#toastRoot')).to_contain_text('You can restore it from the Recycle Bin.')
    page.get_by_role('button',name='Undo',exact=True).click()
    expect(card).to_have_count(1)
    expect(page.locator('#toastRoot')).to_contain_text('Undone')
    assert card.get_attribute('data-note')==original_id
    page.get_by_role('button',name='Dismiss message',exact=True).focus()
    page.keyboard.press('Enter')
    expect(page.locator('#searchInput')).to_be_focused()
    card.get_by_role('button',name='Move to Recycle Bin',exact=True).click()
    page.locator('[data-view="trash"]').first.click()
    expect(card).to_have_count(1)
    assert card.locator('.note-foot button').evaluate_all("(nodes)=>nodes.map(n=>n.getAttribute('aria-label'))")==['Restore','Delete permanently']
    permanent=card.get_by_role('button',name='Delete permanently',exact=True)
    assert_danger_outline(permanent)
    for key in ('Enter','Escape'):
        permanent.click()
        expect(page.get_by_role('button',name='Cancel',exact=True)).to_be_focused()
        assert page.get_by_role('button',name='Continue',exact=True).evaluate("e => e.classList.contains('theme-danger')")
        assert not page.get_by_role('button',name='Cancel',exact=True).evaluate("e => e.classList.contains('theme-danger')")
        page.keyboard.press(key)
        expect(card).to_have_count(1)
        expect(permanent).to_be_focused()
    permanent.click()
    page.keyboard.press('Tab')
    expect(page.get_by_role('button',name='Continue',exact=True)).to_be_focused()
    page.keyboard.press('Tab')
    expect(page.get_by_role('button',name='Cancel',exact=True)).to_be_focused()
    page.keyboard.press('Shift+Tab')
    expect(page.get_by_role('button',name='Continue',exact=True)).to_be_focused()
    page.locator('#dialogRoot .dialog-backdrop').click(position={'x':2,'y':2})
    expect(card).to_have_count(1)
    expect(permanent).to_be_focused()
    card.locator('[data-action="restore"]').click()
    expect(card).to_have_count(0)
    page.locator('[data-view="notes"]').first.click()
    expect(card).to_have_count(1)
    assert card.get_attribute('data-note')==original_id
    page.reload()
    expect(card).to_have_count(1)
    assert card.get_attribute('data-note')==original_id
    # Archive Undo is scoped, and permanent deletion needs explicit confirmation.
    card.get_by_role('button',name='Archive',exact=True).click()
    page.get_by_role('button',name='Undo',exact=True).click()
    expect(card).to_have_count(1)
    page.locator('#quickNoteText').fill('Permanent deletion fixture')
    page.locator('[data-action="saveQuickNote"]').click()
    gone=page.locator('.note-window').filter(has_text='Permanent deletion fixture')
    gone.get_by_role('button',name='Move to Recycle Bin',exact=True).click()
    page.locator('[data-view="trash"]').first.click()
    gone.get_by_role('button',name='Delete permanently',exact=True).click()
    page.get_by_role('button',name='Continue',exact=True).click()
    expect(gone).to_have_count(0)
    page.locator('[data-view="notes"]').first.click()
    # Export is a sidebar action, not a toolbar or settings-dialog duplicate.
    with page.expect_download() as d:
        page.locator('summary',has_text='Data & help').click()
        page.locator('#navRoot [data-action="export"]').click()
    assert d.value.suggested_filename.endswith('.json')
    # reminders and reminder filtering
    page.locator('[data-view="notes"]').first.click()
    checklist=page.locator('.note-window').filter(has_text='QA List 98')
    checklist.locator('[data-action="reminder"]').click()
    page.locator('#reminderDate').fill('2026-12-01')
    page.locator('#reminderTime').fill('10:30')
    page.locator('[data-action="saveReminder"]').click()
    page.locator('[data-view="reminders"]').first.click()
    assert page.locator('.note-window').filter(has_text='QA List 98').count()==1
    page.locator('[data-view="notes"]').first.click()
    # duplicate, then remove duplicate
    checklist=page.locator('.note-window').filter(has_text='QA List 98')
    checklist_id=checklist.get_attribute('data-note')
    checklist.get_by_role('button',name='Duplicate note',exact=True).click()
    expect(page.locator('.note-window').filter(has_text='QA List 98')).to_have_count(2)
    copied=page.evaluate("""(id)=>{
      const notes=JSON.parse(localStorage.getItem('notekeep98-v1')).notes;
      const original=notes.find(n=>n.id===id),copy=notes.find(n=>n.title===original.title&&n.id!==id);
      return !!copy&&copy.checklist===original.checklist&&!copy.pinned&&
        copy.reminder===original.reminder&&copy.items.length===original.items.length&&
        copy.items.every((item,i)=>item.id!==original.items[i].id&&item.text===original.items[i].text&&item.checked===original.items[i].checked);
    }""",checklist_id)
    assert copied, 'Copy must preserve checklist content and create independent IDs'
    assert page.locator('[data-kind="more"]').count()==0
    # editor pin and change note type
    checklist=page.locator('.note-window').filter(has_text='QA List 98').first
    checklist.locator('[data-action="editNote"]').first.click()
    page.locator('[data-action="toggleDraftPin"]').click()
    assert page.locator('[data-action="toggleDraftPin"]').get_attribute('aria-pressed')=='true'
    page.locator('[data-action="saveEditor"]').click()
    # view menu and layout toggle
    page.locator('#viewToggle').click()
    assert page.locator('.note-grid.is-list').count()>0
    page.locator('#viewToggle').click()
    # The application fills the viewport without a simulated OS window manager.
    assert page.locator('[data-action="minimize"]').count()==0
    assert page.locator('[data-action="maximize"]').count()==0
    assert page.locator('.taskbar').count()==0
    assert page.locator('#mainWindow').evaluate('(e)=>Math.round(e.getBoundingClientRect().height)==innerHeight')
    # Ctrl+K focuses search
    page.keyboard.press('Control+k')
    assert page.locator('#searchInput').evaluate('(e) => document.activeElement === e')
    page.locator('#searchInput').blur()
    print('additional reminder, duplicate, editor, menu and fullscreen app tests: PASS')
    # mobile
    mobile=browser.new_page(viewport={'width':390,'height':844})
    mobile.on('pageerror',lambda e:errors.append('mobile: '+str(e)))
    mobile.goto(base_url,wait_until='load')
    mobile.wait_for_timeout(200)
    mobile_gutter=mobile.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--content-gutter').trim()")
    assert mobile_gutter=='12px',mobile_gutter
    main_window=mobile.locator('#mainWindow')
    assert mobile.locator('#mainWindow .window-controls').count()==0
    assert mobile.locator('.taskbar').count()==0
    assert mobile.locator('#sidebar').count()==0
    assert mobile.locator('.brand-name').inner_text()=='namchill235 / keep'
    assert_stock_theme(mobile)
    icon_filter=mobile.locator('#navRoot .ui-icon').first.evaluate('(e)=>getComputedStyle(e).filter')
    assert icon_filter == 'none', icon_filter
    mobile.locator('#navRoot [data-action="settings"]').click()
    backdrop=mobile.locator('.dialog-backdrop').evaluate('(e)=>getComputedStyle(e).backgroundColor')
    assert backdrop=='rgba(0, 0, 0, 0.65)',backdrop
    mobile.locator('.dialog-window [data-action="closeDialog"]').last.click()
    mobile.screenshot(path=str(results/'mobile-bootstrap.png'),full_page=True)
    mobile.reload(wait_until='load')
    mobile.locator('#navRoot [data-action="settings"]').click()
    expect(mobile.get_by_label("Theme",exact=True)).to_have_count(0)
    mobile.locator('[data-action="closeDialog"]').last.click()
    # Mobile quick composer expands without horizontal overflow and allows cancel.
    mobile_quick=mobile.locator('#quickNoteText')
    mobile_quick.fill('Mobile quick draft')
    assert mobile.locator('#quickActions').is_visible()
    assert mobile.locator('#quickNoteTitle').is_visible()
    assert mobile.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
    mobile.locator('[data-action="cancelQuickNote"]').click()
    assert mobile_quick.input_value()==''
    assert mobile.locator('#quickActions').is_hidden()
    mobile_quick.fill('Mobile card fixture')
    mobile.locator('[data-action="saveQuickNote"]').click()
    for width in (390,320):
        mobile.set_viewport_size({'width':width,'height':844})
        mobile_card=mobile.locator('.note-window').filter(has_text='Mobile card fixture')
        expect(mobile_card.get_by_role('button',name='Duplicate note',exact=True)).to_be_visible()
        expect(mobile_card.get_by_role('button',name='Move to Recycle Bin',exact=True)).to_be_visible()
        assert_danger_outline(mobile_card.get_by_role('button',name='Move to Recycle Bin',exact=True))
        assert mobile_card.evaluate("""(card)=>{
          const bounds=card.getBoundingClientRect();
          return [...card.querySelectorAll('.note-foot button')].every(b=>{
            const r=b.getBoundingClientRect();return r.width>=32&&r.height>=32&&r.left>=bounds.left-1&&r.right<=bounds.right+1;
          });
        }""")
        assert mobile.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
        tools=mobile_card.locator('.note-foot button')
        assert tools.count()==7
        # Enter the toolbar using a real keyboard transition (not pointer-mode programmatic focus).
        mobile_card.locator('[data-action="pin"]').focus()
        mobile.keyboard.press('Tab')
        for index in range(7):
            expect(tools.nth(index)).to_be_focused()
            assert tools.nth(index).evaluate("(e)=>getComputedStyle(e).outlineStyle !== 'none'")
            if index<6: mobile.keyboard.press('Tab')
        mobile.screenshot(path=str(results/f'toolbar-{width}.png'),full_page=True)
    # CSS zoom approximates layout reflow; actual browser zoom is not claimed.
    mobile.set_viewport_size({'width':640,'height':844})
    mobile.evaluate("document.documentElement.style.zoom='2'")
    mobile.screenshot(path=str(results/'toolbar-200pct-css-zoom.png'),full_page=True)
    print('CSS 200% zoom horizontal overflow:',mobile.evaluate('document.documentElement.scrollWidth > window.innerWidth'))
    mobile.evaluate("document.documentElement.style.zoom=''")
    mobile.set_viewport_size({'width':390,'height':844})
    mobile.screenshot(path=str(results/'mobile.png'),full_page=True)
    print('mobile horizontal overflow:',mobile.evaluate('document.documentElement.scrollWidth > window.innerWidth'))
    print('errors',errors)
    assert not errors, errors
    assert mobile.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
    # Storage failure specifically during Undo: original trash state must survive.
    undo_blocked=browser.new_page()
    undo_blocked.goto(base_url)
    undo_blocked.locator('#quickNoteText').fill('Undo failure fixture')
    undo_blocked.locator('[data-action="saveQuickNote"]').click()
    target=undo_blocked.locator('.note-window').filter(has_text='Undo failure fixture')
    target.get_by_role('button',name='Move to Recycle Bin',exact=True).click()
    undo_blocked.evaluate("""()=>{const original=Storage.prototype.setItem;
      Storage.prototype.setItem=function(k,v){if(k==='notekeep98-v1')throw new DOMException('quota','QuotaExceededError');return original.call(this,k,v);}}""")
    undo_blocked.get_by_role('button',name='Undo',exact=True).click()
    expect(undo_blocked.locator('#toastRoot')).to_contain_text('Could not save to browser storage')
    expect(target).to_have_count(0)
    undo_blocked.locator('[data-view="trash"]').first.click()
    expect(target).to_have_count(1)
    undo_blocked.close()
    # Valid existing sample-origin notes, edited samples, labels and mixed states survive launch.
    preserved=browser.new_page()
    preserved.add_init_script("""(()=>{if(localStorage.getItem('notekeep98-v1'))return;
      const stamp='2026-01-01T00:00:00.000Z',base={body:'Original content',checklist:false,items:[],color:'#ffffff',pinned:false,archived:false,trashed:false,labels:['Work'],reminder:null,createdAt:stamp,updatedAt:stamp};
      const data={notes:[{...base,id:'sample-1',title:'Welcome to keep!',pinned:true},{...base,id:'sample-2',title:'Edited sample',body:'User changed this',archived:true},{...base,id:'custom-1',title:'Custom note',labels:['Personal']}],labels:['Work','Personal'],list:false,collapsed:false};
      localStorage.setItem('notekeep98-v1',JSON.stringify(data));window.__fixture=JSON.stringify(data);
    })();""")
    preserved.goto(base_url)
    assert preserved.evaluate("JSON.parse(localStorage.getItem('notekeep98-v1'))")==preserved.evaluate("JSON.parse(window.__fixture)")
    original_data=preserved.evaluate("JSON.parse(window.__fixture)")
    preserved.reload()
    assert preserved.evaluate("JSON.parse(localStorage.getItem('notekeep98-v1'))")==original_data
    expect(preserved.get_by_text('Welcome to keep!',exact=True)).to_be_visible()
    preserved.locator('[data-view="archive"]').first.click()
    expect(preserved.get_by_text('Edited sample',exact=True)).to_be_visible()
    assert preserved.get_by_text('Restore samples',exact=True).count()==0
    preserved.close()
    # Storage quota/denial regression: no false "Note saved" and editor stays open.
    blocked=browser.new_page(viewport={'width':1280,'height':800})
    blocked.add_init_script("""(() => {
      const original = Storage.prototype.setItem;
      if (!localStorage.getItem('notekeep98-v1')) {
        original.call(localStorage,'notekeep98-v1',JSON.stringify({notes:[{
          id:'existing-note-fixture',title:'Existing pinned note',body:'Stored before quota failure',
          pinned:true,createdAt:'2026-11-30T00:00:00Z',updatedAt:'2026-11-30T00:00:00Z'
        }],labels:[],list:false,collapsed:false}));
      }
      Storage.prototype.setItem = function(key, value) {
        if (key === 'notekeep98-v1') throw new DOMException('Storage quota exceeded', 'QuotaExceededError');
        return original.call(this, key, value);
      };
    })();""")
    blocked.goto(base_url, wait_until='load')
    existing_card=blocked.locator('.note-window').filter(has_text='Existing pinned note')
    assert existing_card.locator('.pinned').count()==1
    existing_card.locator('[data-action="pin"]').click()
    assert existing_card.locator('.pinned').count()==1, "Failed storage write modified an existing note"
    blocked.locator('#navRoot [data-action="newNote"]').click()
    blocked.locator('#editTitle').fill('Must Not Claim Saved')
    blocked.locator('#editBody').fill('Keep the draft visible')
    blocked.locator('[data-action="saveEditor"]').click()
    assert blocked.locator('#editTitle').is_visible(), "Editor closed after storage failure"
    assert blocked.locator('#editTitle').input_value()=='Must Not Claim Saved'
    assert blocked.locator('#editBody').input_value()=='Keep the draft visible'
    assert 'Could not save to browser storage' in blocked.locator('#toastRoot').inner_text()
    assert 'Note saved' not in blocked.locator('#toastRoot').inner_text()
    blocked.reload(wait_until='load')
    assert blocked.locator('.note-window').filter(has_text='Must Not Claim Saved').count()==0
    # Quick composer also keeps unsaved text when localStorage rejects writes.
    blocked.locator('#quickNoteText').fill('Preserve blocked quick draft')
    blocked.locator('[data-action="saveQuickNote"]').click()
    assert blocked.locator('#quickNoteText').input_value()=='Preserve blocked quick draft'
    assert blocked.locator('#quickActions').is_visible()
    assert blocked.locator('.note-window').filter(has_text='Preserve blocked quick draft').count()==0
    assert 'Could not save to browser storage' in blocked.locator('#toastRoot').inner_text()
    blocked.close()
    print('ALL BROWSER TESTS PASSED')
    browser.close()
