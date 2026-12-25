"""Tests with real browser pages and real WebRTC connections."""
import re
import runpy
import shutil

import pytest
from playwright.sync_api import expect

from conftest import ROOT, QuietHandler, run_server

# Lose the first data message, like it can happen in real life.
LOSE_FIRST_MESSAGE = """
  const send = RTCDataChannel.prototype.send;
  let lost = false;
  RTCDataChannel.prototype.send = function (data) {
    if (!lost && typeof data === 'string' && data.includes('"t"')) { lost = true; return; }
    send.call(this, data);
  };
"""

# The first connection opens, but all its messages get lost.
DEAD_FIRST_CONNECTION = """
  const send = RTCDataChannel.prototype.send;
  let dead = null;
  RTCDataChannel.prototype.send = function (data) {
    dead = dead || this;
    if (this !== dead) send.call(this, data);
  };
"""

# Closing a connection does nothing, like in browsers that notice it late.
IGNORE_CLOSE = """
  RTCPeerConnection.prototype.close = function () {};
  RTCDataChannel.prototype.close = function () {};
"""

# A camera that films the picture in window.name.
FAKE_CAMERA = """
  navigator.mediaDevices.getUserMedia = async () => {
    const image = new Image();
    image.src = window.name;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 480;
    const context = canvas.getContext('2d');
    setInterval(() => {
      context.fillStyle = '#fff';
      context.fillRect(0, 0, 640, 480);
      context.drawImage(image, 150, 70);
    }, 50);
    return canvas.captureStream();
  };
"""


def show_code(page):
    page.locator("#link:visible, #link-first:visible").click()
    expect(page.locator("#ready")).to_contain_text("Ready", timeout=10000)
    return page.locator("#code-shown").inner_text()


def expect_connected(page, count=1):
    expect(page.locator(".state[data-state=on]")).to_have_count(count, timeout=25000)


def pair(host, open_page, base="", **options):
    """Link a new device to the host. Returns its page."""
    before = host.locator(".device").count()
    code = show_code(host).replace("-", "")
    guest = open_page(f"{base}/#{code}", **options)
    expect_connected(guest)
    expect(host.locator("#modal")).to_be_hidden()
    expect(host.locator(".device")).to_have_count(before + 1)
    return guest


def row(page, name, part="received"):
    return page.locator(f".{part} .list li").filter(has=page.get_by_text(name, exact=True))


def names(page, part="received"):
    return page.locator(f".{part} .list .name")


def download(page, name):
    with page.expect_download() as info:
        row(page, name).get_by_role("button").click()
    assert info.value.suggested_filename == name
    return info.value.path().read_bytes()


def share(page, *files):
    page.locator(".file-input").set_input_files(list(files))


@pytest.fixture
def host(open_page):
    return open_page("/")


# --- Linking ---

def test_link_by_typed_code(host, open_page):
    code = show_code(host)
    assert re.fullmatch(r"[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}", code)
    guest = open_page("/")
    guest.locator("#join-first").click()
    guest.locator("#code").press_sequentially(code.lower().replace("-", ""))
    guest.locator("#join-button").click()
    expect_connected(guest)
    expect_connected(host)
    expect(guest.locator("#join")).to_be_hidden()


def test_link_by_camera(host, open_page):
    show_code(host)
    phone = open_page("/", init_script=FAKE_CAMERA)
    phone.evaluate("picture => { window.name = picture; }", host.locator("#qr").get_attribute("src"))
    show_code(phone)
    phone.locator("#scan").click()
    expect_connected(phone)
    expect_connected(host)


def test_old_send_page_still_works(host, open_page):
    code = show_code(host).replace("-", "")
    expect_connected(open_page(f"/send.html#{code}"))


def test_enter_code_button_opens_code_field(host):
    show_code(host)
    host.locator("#enter").click()
    expect(host.locator("#code")).to_be_focused()
    expect(host.locator("#modal")).to_be_hidden()
    host.locator("#back").click()
    expect(host.locator("#link-first")).to_be_visible()


@pytest.mark.parametrize("script", [LOSE_FIRST_MESSAGE, DEAD_FIRST_CONNECTION])
def test_linking_survives_problems_on_the_guest(host, open_page, script):
    pair(host, open_page, init_script=script)
    expect_connected(host)


@pytest.mark.parametrize("script", [LOSE_FIRST_MESSAGE, DEAD_FIRST_CONNECTION])
def test_linking_survives_problems_on_the_host(open_page, books, script):
    host = open_page("/", init_script=script)
    guest = pair(host, open_page)
    share(guest, books / "note.txt")
    assert download(host, "note.txt") == b"hello"


def test_refused_when_code_is_not_on_screen(host, open_page):
    code = show_code(host).replace("-", "")
    host.locator("#close").click()
    guest = open_page(f"/#{code}")
    expect(guest.locator("#message")).to_contain_text("on the other device first", timeout=15000)
    expect(host.locator(".device")).to_have_count(0)


@pytest.mark.parametrize("code, message", [
    ("ABC", "8 characters"),
    ("ABCD-EFGH", "Code not found"),
])
def test_wrong_code(open_page, code, message):
    page = open_page("/")
    page.locator("#join-first").click()
    page.locator("#code").fill(code)
    page.locator("#join-button").click()
    expect(page.locator("#message")).to_contain_text(message, timeout=25000)
    expect(page.locator("#join-button")).to_be_enabled()


def test_code_field_adds_the_dash(open_page):
    page = open_page("/")
    page.locator("#join-first").click()
    field = page.locator("#code")
    field.press_sequentially("abc")
    expect(field).to_have_value("ABC")
    field.press_sequentially("d")
    expect(field).to_have_value("ABCD-")
    field.press_sequentially("efgh")
    expect(field).to_have_value("ABCD-EFGH")

    # Typing the dash by hand is fine too.
    field.fill("")
    field.press_sequentially("abcd-ef")
    expect(field).to_have_value("ABCD-EF")

    # Deleting works over the dash.
    for value in ("ABCD-E", "ABCD", "ABC"):
        field.press("Backspace")
        expect(field).to_have_value(value)

    # Fix a character in the middle. The cursor stays there.
    field.fill("ABCD-EFGH")
    field.evaluate("field => field.setSelectionRange(2, 2)")
    field.press("Backspace")
    field.press_sequentially("x")
    expect(field).to_have_value("AXCD-EFGH")


def test_busy_server_shows_message_and_recovers(host, peer_server):
    peer_server.blocked = peer_server.relays_blocked = True
    host.locator("#link-first").click()
    expect(host.locator("#ready")).to_contain_text("busy")
    peer_server.blocked = False
    expect(host.locator("#ready")).to_contain_text("Ready", timeout=15000)


def test_code_shows_at_once_and_works_a_bit_later(host, open_page, peer_server):
    peer_server.blocked = peer_server.relays_blocked = True
    host.locator("#link-first").click()
    expect(host.locator("#qr")).to_be_visible(timeout=1000)
    code = host.locator("#code-shown").inner_text().replace("-", "")
    peer_server.blocked = False
    guest = open_page(f"/#{code}")  # The host is not ready yet.
    expect_connected(guest)


# --- Links stay ---

@pytest.mark.parametrize("who", ["host", "guest", "both"])
def test_reload_keeps_the_link(host, open_page, books, who):
    guest = pair(host, open_page)
    share(guest, books / "note.txt")
    expect(row(host, "note.txt")).to_be_visible()
    if who != "guest":
        host.reload()
    if who != "host":
        guest.reload()
    expect_connected(host)
    expect_connected(guest)
    expect(host.locator(".device")).to_have_count(1)
    if who == "host":
        # The guest still shares its files.
        assert download(host, "note.txt") == b"hello"
    share(guest, books / "empty.txt")
    assert download(host, "empty.txt") == b""


@pytest.mark.parametrize("first", ["host", "guest"])
def test_link_works_after_both_pages_were_closed(host, open_page, first):
    guest = pair(host, open_page)
    contexts = {"host": host.context, "guest": guest.context}
    second = "guest" if first == "host" else "host"
    host.close()
    guest.close()
    pages = {}
    for name in (first, second):
        pages[name] = contexts[name].new_page()
        pages[name].goto("/")
        if name == first:
            expect(pages[name].locator(".state")).to_contain_text("Not connected")
            expect(pages[name].locator(".shared")).to_be_hidden()
            pages[name].wait_for_timeout(1500)
    expect_connected(pages["host"])
    expect_connected(pages["guest"])


@pytest.mark.parametrize("who", ["host", "guest"])
@pytest.mark.parametrize("script", [None, IGNORE_CLOSE])
def test_disconnect_and_connect_again(open_page, who, script):
    host = open_page("/", init_script=script)
    guest = pair(host, open_page, init_script=script)
    page, other = (host, guest) if who == "host" else (guest, host)
    page.locator(".toggle").click()
    for one in (page, other):
        expect(one.locator(".state")).to_contain_text("Not connected")
        expect(one.locator(".received")).to_be_hidden()
    # It stays disconnected, also after a reload of the other side.
    other.reload()
    other.wait_for_timeout(2500)
    expect(page.locator(".state[data-state=on]")).to_have_count(0)

    page.locator(".toggle").click()
    expect_connected(page)
    expect_connected(other)


@pytest.mark.parametrize("who", ["host", "guest"])
def test_unlink_removes_the_device_on_both_sides(host, open_page, who):
    guest = pair(host, open_page)
    page, other = (host, guest) if who == "host" else (guest, host)
    page.once("dialog", lambda dialog: dialog.accept())
    page.locator(".unlink").click()
    for one in (page, other):
        expect(one.locator(".device")).to_have_count(0)
        expect(one.locator("#empty")).to_be_visible()
    expect(other.locator("#message")).to_contain_text("was unlinked")
    other.reload()
    expect(other.locator("#empty")).to_be_visible()


def test_unlink_while_the_other_device_is_away(host, open_page):
    guest = pair(host, open_page)
    context = guest.context
    guest.close()
    expect(host.locator(".state")).to_contain_text("Not connected")
    host.once("dialog", lambda dialog: dialog.accept())
    host.locator(".unlink").click()
    expect(host.locator(".device")).to_have_count(0)
    guest = context.new_page()
    guest.goto("/")
    expect(guest.locator("#message")).to_contain_text("was unlinked", timeout=15000)
    expect(guest.locator(".device")).to_have_count(0)


def test_newest_tab_takes_over(host, open_page):
    guest = pair(host, open_page)
    second = host.context.new_page()
    second.goto("/")
    expect_connected(second)
    expect(host.locator("#message")).to_contain_text("another tab")
    expect_connected(host, 0)
    expect_connected(guest)


# --- Problems when connecting ---

@pytest.mark.parametrize("who", ["host", "guest"])
@pytest.mark.parametrize("relays_blocked", [True, False])
def test_connect_tells_to_open_the_other_page(host, open_page, peer_server, who, relays_blocked):
    peer_server.relays_blocked = relays_blocked
    guest = pair(host, open_page)
    page, other = (host, guest) if who == "host" else (guest, host)
    device = page.locator(".device h2").inner_text()
    context = other.context
    other.close()
    expect(page.locator(".state")).to_contain_text("Not connected")
    expect(page.locator(".problem")).to_be_hidden()
    page.locator(".toggle").click()
    expect(page.locator(".problem")).to_have_text(
        f"Please open the website in the browser of the device {device}.", timeout=15000)
    expect(page.locator(".toggle")).to_be_enabled()

    # It connects as soon as the page is open. Then the message goes away.
    other = context.new_page()
    other.goto("/")
    expect_connected(page)
    expect(page.locator(".problem")).to_be_hidden()


@pytest.mark.parametrize("who", ["host", "guest"])
def test_connect_shows_when_the_servers_are_not_reachable(host, open_page, peer_server, who):
    guest = pair(host, open_page)
    page, other = (host, guest) if who == "host" else (guest, host)
    other.close()
    expect(page.locator(".state")).to_contain_text("Not connected")
    peer_server.blocked = peer_server.relays_blocked = True
    page.reload()
    page.locator(".toggle").click()
    expect(page.locator(".state")).to_have_text("Connecting...")
    expect(page.locator(".toggle")).to_be_disabled()
    expect(page.locator(".problem")).to_contain_text("servers are not reachable", timeout=15000)


# --- Names ---

def rename(page, name):
    page.once("dialog", lambda dialog: dialog.accept(name))
    page.locator(".edit").click()


def set_own_name(page, name):
    page.locator("#settings").click()
    page.locator("#device-name").fill(name)
    page.get_by_role("button", name="Close").click()


@pytest.mark.parametrize("who", ["host", "guest"])
def test_names_of_devices(host, open_page, who):
    guest = pair(host, open_page)
    page, other = (host, guest) if who == "host" else (guest, host)
    title = page.locator(".device h2")

    # The own name shows up on the other device, also after a reload.
    set_own_name(other, "Kitchen tablet")
    expect(title).to_have_text("Kitchen tablet")
    page.reload()
    expect_connected(page)
    expect(title).to_have_text("Kitchen tablet")

    # A name chosen here wins and stays.
    rename(page, "My tablet")
    expect(title).to_have_text("My tablet")
    expect(page.locator(".received h3")).to_have_text("Shared files from My tablet")
    set_own_name(other, "Old tablet")
    page.reload()
    expect_connected(page)
    expect(title).to_have_text("My tablet")

    # An empty name brings back the own name.
    rename(page, "")
    expect(title).to_have_text("Old tablet")


def test_own_name_is_used_when_linking(host, open_page):
    set_own_name(host, "Big PC")
    host.reload()
    guest = pair(host, open_page)
    expect(guest.locator(".device h2")).to_have_text("Big PC")


def test_own_name_can_change_while_not_connected(host, open_page):
    guest = pair(host, open_page)
    host.locator(".toggle").click()
    expect(guest.locator(".state")).to_contain_text("Not connected")
    set_own_name(guest, "Phone")
    host.locator(".toggle").click()
    expect(host.locator(".device h2")).to_have_text("Phone")


# --- Files ---

def test_transfer_in_both_directions(host, open_page, books):
    guest = pair(host, open_page)
    share(guest, books / "note.txt")
    share(host, books / "Fantasy" / "dragon.epub")
    big = (books / "Fantasy" / "dragon.epub").read_bytes()
    assert download(host, "note.txt") == b"hello"
    assert download(guest, "dragon.epub") == big
    expect(names(host, "shared")).to_have_text(["dragon.epub"])
    expect(names(guest, "shared")).to_have_text(["note.txt"])
    device = host.locator(".device h2").inner_text()
    expect(host.locator(".device h3")).to_have_text([f"Shared files from {device}", "Shared files from this device"])

    # Both at the same time.
    share(guest, books / "Fantasy" / "dragon.epub")
    expect(row(host, "dragon.epub")).to_be_visible()
    with host.expect_download() as at_host, guest.expect_download() as at_guest:
        row(host, "dragon.epub").get_by_role("button").click()
        row(guest, "dragon.epub").get_by_role("button").click()
    assert at_host.value.path().read_bytes() == big
    assert at_guest.value.path().read_bytes() == big


def test_files_are_shared_with_one_device_only(host, open_page, books):
    first = pair(host, open_page)
    second = pair(host, open_page)
    expect_connected(host, 2)
    host.locator(".device").first.locator(".file-input").set_input_files(books / "note.txt")
    expect(row(first, "note.txt")).to_be_visible()
    second.wait_for_timeout(500)
    expect(names(second)).to_have_count(0)


def test_browse_and_download_folder(host, open_page, books):
    guest = pair(host, open_page)
    guest.locator(".folder-input").set_input_files(books)
    expect(row(guest, "Books", "shared")).to_contain_text("3 files")
    expect(row(host, "Books")).to_contain_text("3 files")

    row(host, "Books").get_by_role("button").click()
    expect(names(host)).to_have_text(["Fantasy", "empty.txt", "note.txt"])
    assert download(host, "note.txt") == b"hello"
    assert download(host, "empty.txt") == b""

    row(host, "Fantasy").get_by_role("button").click()
    expect(host.locator(".received .path")).to_contain_text("Books / Fantasy")
    assert download(host, "dragon.epub") == (books / "Fantasy" / "dragon.epub").read_bytes()
    expect(row(host, "dragon.epub").get_by_role("button")).to_have_text("Save again")

    host.get_by_role("button", name="Back").click()
    expect(row(host, "note.txt")).to_be_visible()

    # The own files can be browsed too.
    row(guest, "Books", "shared").locator(".folder").click()
    expect(names(guest, "shared")).to_have_text(["Fantasy", "empty.txt", "note.txt"])


def test_drop_files_and_folders(host, open_page, books):
    guest = pair(host, open_page)
    box = guest.locator(".drop").bounding_box()
    chrome = guest.context.new_cdp_session(guest)
    for step in ("dragEnter", "dragOver", "drop"):
        chrome.send("Input.dispatchDragEvent", {
            "type": step, "x": box["x"] + 20, "y": box["y"] + 20,
            "data": {"items": [], "files": [str(books), str(books / "note.txt")], "dragOperationsMask": 1},
        })
    expect(names(host)).to_have_text(["Books", "note.txt"])

    # The dropped folder stays in sync.
    expect(row(guest, "Books", "shared")).to_contain_text("auto-sync")
    (books / "later.txt").write_text("new")
    row(host, "Books").get_by_role("button").click()
    assert download(host, "later.txt") == b"new"


def test_chosen_folder_stays_in_sync(host, open_page):
    # A real folder in the browser's own storage. Tests can't use the system window.
    guest = pair(host, open_page, init_script="""
      window.testFolder = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('Books', { create: true });
      window.showDirectoryPicker = window.testFolder;
      window.writeBook = async (name, text) => {
        const file = await (await (await testFolder()).getFileHandle(name, { create: true })).createWritable();
        await file.write(text);
        await file.close();
      };
    """)
    guest.evaluate("writeBook('one.txt', 'first')")
    guest.locator(".pick-folder").click()
    row(host, "Books").get_by_role("button").click()
    listed = names(host)
    expect(listed).to_have_text(["one.txt"])
    assert download(host, "one.txt") == b"first"

    guest.evaluate("writeBook('two.txt', 'second')")
    expect(listed).to_have_text(["one.txt", "two.txt"], timeout=10000)
    # Files that did not change keep their state.
    expect(row(host, "one.txt").get_by_role("button")).to_have_text("Save again")

    guest.evaluate("writeBook('one.txt', 'changed text')")
    expect(row(host, "one.txt").get_by_role("button")).to_have_text("Download", timeout=10000)
    assert download(host, "one.txt") == b"changed text"

    guest.evaluate("testFolder().then((folder) => folder.removeEntry('two.txt'))")
    expect(listed).to_have_text(["one.txt"], timeout=10000)

    row(guest, "Books", "shared").get_by_role("button", name="Remove").click()
    expect(host.locator(".received .list li")).to_have_count(0)
    guest.wait_for_timeout(3500)
    expect(guest.locator(".shared .list li")).to_have_count(0)


def test_remove_file(host, open_page, books):
    guest = pair(host, open_page)
    guest.locator(".file-input").set_input_files([books / "note.txt", books / "empty.txt"])
    expect(host.locator(".received .list li")).to_have_count(2)
    row(guest, "note.txt", "shared").get_by_role("button").click()
    expect(names(host)).to_have_text(["empty.txt"])


def test_long_list_is_split(host, open_page):
    guest = pair(host, open_page)
    guest.locator(".file-input").set_input_files([
        {"name": f"book{i:02}.txt", "mimeType": "text/plain", "buffer": b"x"} for i in range(60)
    ])
    expect(host.locator(".received .list li")).to_have_count(50)
    host.get_by_role("button", name="Show more").click()
    expect(host.locator(".received .list li")).to_have_count(60)


# --- Page ---

def test_title_leaves_code_field_and_folders(host, open_page, books):
    guest = pair(host, open_page)
    guest.locator(".folder-input").set_input_files(books)
    row(host, "Books").get_by_role("button").click()
    expect(host.locator(".path")).to_be_visible()
    host.locator("#home").click()
    expect(host.locator(".path")).to_have_count(0)
    show_code(host)
    host.locator("#enter").click()
    expect(host.locator("#devices")).to_be_hidden()
    host.locator("#home").click()
    expect(row(host, "Books")).to_be_visible()
    expect_connected(host)


def test_fits_on_a_small_screen(host, open_page, books):
    guest = pair(host, open_page)
    share(guest, books / "note.txt")
    for page in (host, guest, open_page("/")):
        page.set_viewport_size({"width": 340, "height": 600})
        assert page.evaluate("document.documentElement.scrollWidth") <= 340


# --- Local server ---

def test_local_server_connects_devices_itself(open_page, local_url, peer_server, books):
    peer_server.blocked = peer_server.relays_blocked = True  # No public server may be needed.
    host = open_page(local_url)
    guest = pair(host, open_page, base=local_url)
    share(guest, books / "note.txt")
    assert download(host, "note.txt") == b"hello"
    host.reload()
    expect_connected(host)


def test_local_server_reports_unknown_code(open_page, local_url):
    page = open_page(f"{local_url}/#ABCDEFGH")
    expect(page.locator("#message")).to_contain_text("Code not found", timeout=15000)


@pytest.mark.parametrize("path", ["/.git/config", "/.gitignore", "/lib/../.git/config", "/%2egit/config"])
def test_local_server_hides_private_files(playwright, local_url, path):
    api = playwright.request.new_context()
    assert api.get(local_url + path).status == 404
    api.dispose()


# --- Versions and errors ---

def test_versions_are_up_to_date():
    page = (ROOT / "index.html").read_text()
    versions = runpy.run_path(str(ROOT / "update-version.py"))
    assert page == versions["add_versions"](page), "Please run ./update-version.py"


def test_script_errors_are_shown(new_context, base_url):
    page = new_context().new_page()
    page.goto(base_url)
    page.evaluate("setTimeout(() => { throw new Error('Something broke'); })")
    expect(page.locator("#message")).to_contain_text("Something broke")


# --- Settings ---

def test_settings_show_connection_facts(open_page, local_url):
    page = open_page(local_url)
    page.locator("#settings").click()
    expect(page.locator("dl")).to_contain_text("Connection serverlocalhost")
    page.get_by_role("button", name="Close").click()
    expect(page.locator("dl")).to_have_count(0)


def test_reload_page_skips_the_cache(new_context, tmp_path):
    site = tmp_path / "site"
    shutil.copytree(ROOT, site, ignore=shutil.ignore_patterns(".*", "tests"))

    class CachingHandler(QuietHandler):
        def end_headers(self):
            self.send_header("Cache-Control", "max-age=600")
            super().end_headers()

    with run_server(CachingHandler, site) as url:
        # No fake server here: it would turn off the browser cache.
        page = new_context().new_page()
        page.goto(f"{url}/index.html")
        with open(site / "common.js", "a") as file:
            file.write("\nvar isNew = true;\n")
        page.goto(f"{url}/index.html?again")
        assert page.evaluate("typeof isNew") == "undefined"  # Old file from the cache.

        page.locator("#settings").click()
        with page.expect_navigation():
            page.get_by_role("button", name="Reload page").click()
        assert page.evaluate("isNew") is True


def test_reload_button_needs_no_scrolling(open_page):
    page = open_page("/")
    page.set_viewport_size({"width": 340, "height": 400})
    page.locator("#settings").click()
    expect(page.get_by_role("button", name="Reload page")).to_be_in_viewport(ratio=1)
