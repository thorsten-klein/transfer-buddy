"""Tests with real browser pages and real WebRTC connections."""
import re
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


def show_code(reader):
    reader.locator("#connect:visible, #connect-first:visible").click()
    expect(reader.locator("#pair")).to_be_visible(timeout=10000)
    return reader.locator("#code").inner_text()


def pair(reader, open_page, base="", **options):
    code = show_code(reader).replace("-", "")
    sender = open_page(f"{base}/send.html#{code}", **options)
    expect(sender.locator("#share")).to_be_visible(timeout=25000)
    expect(reader.locator("#modal")).to_be_hidden()
    return sender


def row(page, name):
    return page.locator(".list li").filter(has=page.get_by_text(name, exact=True))


def download(reader, name):
    with reader.expect_download() as info:
        row(reader, name).get_by_role("button").click()
    assert info.value.suggested_filename == name
    return info.value.path().read_bytes()


@pytest.fixture
def reader(open_page):
    return open_page("/")


# --- Pairing ---

def test_pair_by_typed_code(reader, open_page):
    code = show_code(reader)
    assert re.fullmatch(r"[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}", code)
    sender = open_page("/send.html")
    sender.locator("#code").fill(code.lower())
    sender.locator("#connect").click()
    expect(sender.locator("#share")).to_be_visible(timeout=15000)
    expect(reader.locator(".device")).to_have_count(1)


def test_pair_by_camera(reader, open_page):
    show_code(reader)
    phone = open_page("/", init_script=FAKE_CAMERA)
    phone.evaluate("picture => { window.name = picture; }", reader.locator("#qr").get_attribute("src"))
    show_code(phone)
    phone.locator("#scan").click()
    expect(phone.locator("#share")).to_be_visible(timeout=20000)
    expect(reader.locator(".device")).to_have_count(1)


def test_enter_code_button_opens_code_field(reader):
    show_code(reader)
    reader.locator("#enter").click()
    expect(reader).to_have_url(re.compile(r"/send\.html$"))
    expect(reader.locator("#code")).to_be_focused()


def test_enter_code_button_keeps_connected_page(reader, open_page):
    pair(reader, open_page)
    show_code(reader)
    with reader.context.expect_page() as info:
        reader.locator("#enter").click()
    with info.value.expect_event("close"):
        # Click a bit later. The tab closes at once, and that would break a normal click.
        info.value.evaluate("setTimeout(() => document.getElementById('back').click(), 100)")
    expect(reader.locator(".device")).to_have_count(1)


def test_back_to_start_page(open_page):
    sender = open_page("/send.html")
    sender.locator("#back").click()
    expect(sender.locator("#connect-first")).to_be_visible()


def test_title_opens_main_page(open_page):
    sender = open_page("/send.html")
    sender.locator("#home").click()
    expect(sender.locator("#connect-first")).to_be_visible()


def test_title_asks_before_it_ends_a_connection(reader, open_page):
    sender = pair(reader, open_page)
    sender.once("dialog", lambda dialog: dialog.dismiss())
    sender.locator("#home").click()
    expect(sender.locator("#share")).to_be_visible()
    expect(reader.locator(".device")).to_have_count(1)

    sender.once("dialog", lambda dialog: dialog.accept())
    sender.locator("#home").click()
    expect(sender.locator("#connect-first")).to_be_visible()
    expect(reader.locator("#empty")).to_be_visible(timeout=15000)


def test_title_on_main_page_keeps_connections(reader, open_page, books):
    sender = pair(reader, open_page)
    sender.locator("#folder").set_input_files(books)
    row(reader, "Books").get_by_role("button").click()
    expect(reader.locator(".path")).to_be_visible()
    reader.locator("#home").click()
    expect(reader.locator(".path")).to_have_count(0)
    expect(row(reader, "Books")).to_be_visible()


def test_back_is_hidden_while_connected(reader, open_page):
    sender = pair(reader, open_page)
    expect(sender.locator("#back")).to_be_hidden()
    sender.locator("#disconnect").click()
    expect(sender.locator("#back")).to_be_visible()


def test_pairing_survives_a_lost_message(reader, open_page):
    pair(reader, open_page, init_script=LOSE_FIRST_MESSAGE)


def test_pairing_survives_a_lost_answer(open_page):
    pair(open_page("/", init_script=LOSE_FIRST_MESSAGE), open_page)


def test_pairing_survives_a_dead_connection(reader, open_page):
    pair(reader, open_page, init_script=DEAD_FIRST_CONNECTION)
    expect(reader.locator(".device")).to_have_count(1)


def test_pairing_survives_dead_answers(open_page, books):
    reader = open_page("/", init_script=DEAD_FIRST_CONNECTION)
    sender = pair(reader, open_page)
    expect(reader.locator(".device")).to_have_count(1)
    sender.locator("#files").set_input_files(books / "note.txt")
    assert download(reader, "note.txt") == b"hello"


def test_refused_when_code_is_not_on_screen(reader, open_page):
    code = show_code(reader).replace("-", "")
    reader.locator("#close").click()
    sender = open_page(f"/send.html#{code}")
    expect(sender.locator("#message")).to_contain_text("on the e-reader first", timeout=15000)
    expect(reader.locator(".device")).to_have_count(0)


@pytest.mark.parametrize("code, message", [
    ("ABC", "8 characters"),
    ("ABCD-EFGH", "Code not found"),
])
def test_wrong_code(open_page, code, message):
    sender = open_page("/send.html")
    sender.locator("#code").fill(code)
    sender.locator("#connect").click()
    expect(sender.locator("#message")).to_contain_text(message, timeout=20000)
    expect(sender.locator("#connect")).to_be_enabled()


def test_code_field_adds_the_dash(open_page):
    field = open_page("/send.html").locator("#code")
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


def test_busy_server_shows_message_and_recovers(reader, peer_server):
    peer_server.blocked = peer_server.relays_blocked = True
    reader.locator("#connect-first").click()
    expect(reader.locator("#wait")).to_contain_text("busy")
    peer_server.blocked = False
    expect(reader.locator("#pair")).to_be_visible(timeout=15000)


# --- Files ---

def test_browse_and_download_folder(reader, open_page, books):
    sender = pair(reader, open_page)
    sender.locator("#folder").set_input_files(books)
    expect(row(sender, "Books")).to_contain_text("3 files")

    row(reader, "Books").get_by_role("button").click()
    expect(reader.locator(".list .name")).to_have_text(["Fantasy", "empty.txt", "note.txt"])
    assert download(reader, "note.txt") == b"hello"
    assert download(reader, "empty.txt") == b""

    row(reader, "Fantasy").get_by_role("button").click()
    expect(reader.locator(".path")).to_contain_text("Books / Fantasy")
    assert download(reader, "dragon.epub") == (books / "Fantasy" / "dragon.epub").read_bytes()
    expect(row(reader, "dragon.epub").get_by_role("button")).to_have_text("Save again")

    reader.get_by_role("button", name="Back").click()
    expect(row(reader, "note.txt")).to_be_visible()


def test_drop_files_and_folders(reader, open_page, books):
    sender = pair(reader, open_page)
    box = sender.locator("#drop").bounding_box()
    chrome = sender.context.new_cdp_session(sender)
    for step in ("dragEnter", "dragOver", "drop"):
        chrome.send("Input.dispatchDragEvent", {
            "type": step, "x": box["x"] + 20, "y": box["y"] + 20,
            "data": {"items": [], "files": [str(books), str(books / "note.txt")], "dragOperationsMask": 1},
        })
    expect(reader.locator(".list .name")).to_have_text(["Books", "note.txt"])

    # The dropped folder stays in sync.
    expect(row(sender, "Books")).to_contain_text("auto-sync")
    (books / "later.txt").write_text("new")
    row(reader, "Books").get_by_role("button").click()
    assert download(reader, "later.txt") == b"new"


def test_chosen_folder_stays_in_sync(reader, open_page):
    # A real folder in the browser's own storage. Tests can't use the system window.
    sender = pair(reader, open_page, init_script="""
      window.testFolder = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('Books', { create: true });
      window.showDirectoryPicker = window.testFolder;
      window.writeBook = async (name, text) => {
        const file = await (await (await testFolder()).getFileHandle(name, { create: true })).createWritable();
        await file.write(text);
        await file.close();
      };
    """)
    sender.evaluate("writeBook('one.txt', 'first')")
    sender.locator("#pick-folder").click()
    row(reader, "Books").get_by_role("button").click()
    names = reader.locator(".list .name")
    expect(names).to_have_text(["one.txt"])
    assert download(reader, "one.txt") == b"first"

    sender.evaluate("writeBook('two.txt', 'second')")
    expect(names).to_have_text(["one.txt", "two.txt"], timeout=10000)
    # Files that did not change keep their state.
    expect(row(reader, "one.txt").get_by_role("button")).to_have_text("Save again")

    sender.evaluate("writeBook('one.txt', 'changed text')")
    expect(row(reader, "one.txt").get_by_role("button")).to_have_text("Download", timeout=10000)
    assert download(reader, "one.txt") == b"changed text"

    sender.evaluate("testFolder().then((folder) => folder.removeEntry('two.txt'))")
    expect(names).to_have_text(["one.txt"], timeout=10000)

    row(sender, "Books").get_by_role("button").click()
    expect(reader.locator(".list li")).to_have_count(0)
    sender.wait_for_timeout(3500)
    expect(sender.locator("#list li")).to_have_count(0)


def test_remove_file(reader, open_page, books):
    sender = pair(reader, open_page)
    sender.locator("#files").set_input_files([books / "note.txt", books / "empty.txt"])
    expect(reader.locator(".list li")).to_have_count(2)
    row(sender, "note.txt").get_by_role("button").click()
    expect(reader.locator(".list .name")).to_have_text(["empty.txt"])


def test_long_list_is_split(reader, open_page):
    sender = pair(reader, open_page)
    sender.locator("#files").set_input_files([
        {"name": f"book{i:02}.txt", "mimeType": "text/plain", "buffer": b"x"} for i in range(60)
    ])
    expect(reader.locator(".list li")).to_have_count(50)
    reader.get_by_role("button", name="Show more").click()
    expect(reader.locator(".list li")).to_have_count(60)


# --- Many devices ---

def test_two_devices_and_disconnect(reader, open_page, books):
    first = pair(reader, open_page)
    second = pair(reader, open_page)
    second.locator("#files").set_input_files(books / "note.txt")
    expect(reader.locator(".device")).to_have_count(2)

    reader.get_by_role("button", name="Disconnect").first.click()
    expect(first.locator("#join")).to_be_visible(timeout=15000)
    expect(reader.locator(".device")).to_have_count(1)
    assert download(reader, "note.txt") == b"hello"

    second.locator("#disconnect").click()
    expect(reader.locator("#empty")).to_be_visible(timeout=15000)


def test_disconnect_on_reader_reaches_the_other_device(open_page):
    reader = open_page("/", init_script=IGNORE_CLOSE)
    sender = pair(reader, open_page)
    reader.get_by_role("button", name="Disconnect").click()
    expect(sender.locator("#join")).to_be_visible()
    expect(sender.locator("#message")).to_have_text("The e-reader ended the connection.")


def test_disconnect_on_sender_reaches_the_reader(reader, open_page):
    sender = pair(reader, open_page, init_script=IGNORE_CLOSE)
    sender.locator("#disconnect").click()
    expect(reader.locator("#empty")).to_be_visible()


@pytest.mark.parametrize("path", ["/", "/send.html"])
def test_fits_on_a_small_screen(open_page, path):
    page = open_page(path)
    page.set_viewport_size({"width": 340, "height": 600})
    assert page.evaluate("document.documentElement.scrollWidth") <= 340


# --- Local server ---

def test_local_server_connects_devices_itself(open_page, local_url, peer_server, books):
    peer_server.blocked = peer_server.relays_blocked = True  # No public server may be needed.
    reader = open_page(local_url)
    sender = pair(reader, open_page, base=local_url)
    sender.locator("#files").set_input_files(books / "note.txt")
    assert download(reader, "note.txt") == b"hello"


def test_local_server_reports_unknown_code(open_page, local_url):
    sender = open_page(f"{local_url}/send.html#ABCDEFGH")
    expect(sender.locator("#message")).to_contain_text("Code not found", timeout=15000)


@pytest.mark.parametrize("path", ["/.git/config", "/.gitignore", "/lib/../.git/config", "/%2egit/config"])
def test_local_server_hides_private_files(playwright, local_url, path):
    api = playwright.request.new_context()
    assert api.get(local_url + path).status == 404
    api.dispose()


# --- Settings ---

def test_settings_show_connection_facts(open_page, local_url):
    page = open_page(local_url)
    page.locator("#settings").click()
    expect(page.locator("dl")).to_contain_text("Connection serverlocalhost")
    page.get_by_role("button", name="Close").click()
    expect(page.locator("dl")).to_have_count(0)


@pytest.mark.parametrize("name", ["index.html", "send.html"])
def test_reload_page_skips_the_cache(new_context, tmp_path, name):
    site = tmp_path / "site"
    shutil.copytree(ROOT, site, ignore=shutil.ignore_patterns(".*", "tests"))

    class CachingHandler(QuietHandler):
        def end_headers(self):
            self.send_header("Cache-Control", "max-age=600")
            super().end_headers()

    with run_server(CachingHandler, site) as url:
        # No fake server here: it would turn off the browser cache.
        page = new_context().new_page()
        page.goto(f"{url}/{name}")
        with open(site / "common.js", "a") as file:
            file.write("\nvar isNew = true;\n")
        page.goto(f"{url}/{name}?again")
        assert page.evaluate("typeof isNew") == "undefined"  # Old file from the cache.

        page.locator("#settings").click()
        with page.expect_navigation():
            page.get_by_role("button", name="Reload page").click()
        assert page.evaluate("isNew") is True


@pytest.mark.parametrize("path", ["/", "/send.html"])
def test_reload_button_needs_no_scrolling(open_page, path):
    page = open_page(path)
    page.set_viewport_size({"width": 340, "height": 400})
    page.locator("#settings").click()
    expect(page.get_by_role("button", name="Reload page")).to_be_in_viewport(ratio=1)


# --- Public relays, if PeerJS does not work ---

def test_relays_replace_peerjs(reader, open_page, peer_server, books):
    peer_server.blocked = True
    sender = pair(reader, open_page)
    sender.locator("#files").set_input_files(books / "note.txt")
    assert download(reader, "note.txt") == b"hello"
    # The relays see no readable text.
    assert peer_server.relayed
    assert not any(b"OFFER" in data or b"candidate" in data for data in peer_server.relayed)


def test_only_one_device_can_use_peerjs(reader, open_page, peer_server):
    peer_server.blocked = True  # Only the e-reader is blocked.
    code = show_code(reader).replace("-", "")
    peer_server.blocked = False
    sender = open_page(f"/send.html#{code}")
    expect(sender.locator("#share")).to_be_visible(timeout=15000)


def test_relay_connects_two_devices(reader, open_page, peer_server):
    peer_server.blocked = True
    pair(reader, open_page)
    pair(reader, open_page)
    expect(reader.locator(".device")).to_have_count(2)
