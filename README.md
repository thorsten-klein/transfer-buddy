<img src="logo.svg" width="96" alt="">

# Transfer Buddy

Send files from one device to another, right in the browser.
It is a static website. There is no build step and no own server.

## Use

1. Open the page on both devices.
2. Tap "Link device" on one of them. It shows a QR code and a short code.
3. Scan the QR code with the other device. Or tap "Enter device code" there.
4. Drop files or folders on the page. Or use the buttons. Both devices can share files.
5. Tap "Download" next to a file on the other device.

You can link many devices. Each one has its own list of files.

Tap the pencil next to a device to rename it. The new name only shows on your device.
In the settings, you can choose the name that other devices see.

A link stays until you tap "Unlink". Linked devices connect by themselves
when both pages are open. Files can only be sent while they are connected.
After a reload, the page needs you to choose your files again.

In Chrome and Edge, folders stay in sync. New, changed and deleted files
show up on the other device after a few seconds.

## Host

Put the files on any static web host, like GitHub Pages.
The webcam scanner needs https (or localhost).

To try it at home, run `./serve.sh`. It needs Python 3.
It prints the address for your other devices.
It also connects the devices, so it does not need the public PeerJS server.

## Change

Run `./update-version.py` after you change a `.js` or `.css` file.
It sets the versions in `index.html`, so browsers never mix old and new files.

## Test

The tests use Python and Playwright. No Node needed.

```sh
python3 -m venv .venv
.venv/bin/pip install -r tests/requirements.txt
.venv/bin/playwright install chromium
.venv/bin/pytest
```

The tests do not use the public PeerJS server. They have their own small stand-in.
To use your installed Chrome, run `.venv/bin/pytest --browser-channel chrome`.

## Good to know

- Both devices need internet access and a browser with WebRTC.
- Files go directly between the browsers, encrypted.
- The short code only works while it is on the screen. After that,
  the devices use long secrets. These are stored in the browser.
- Only one tab per browser can use the links.
- On the website, the public PeerJS server helps the devices find each other.
  It limits how often you can connect. To use your own server, change `config.js`.
- If PeerJS does not work, two public MQTT relays do this job (`relay.js`).
  They only see encrypted messages. Files never go through them.
- If a direct link fails, a PeerJS relay may pass on the encrypted data.
- The browser that gets the files must be able to save files from a page.

## Libraries

Stored in `lib/`: PeerJS 1.5.4 (MIT), qrcode-generator 1.4.4 (MIT), jsQR (Apache 2.0).

## License

MIT, see [LICENSE](LICENSE). The files in `lib/` keep their own licenses.
