<img src="logo.svg" width="96" alt="">

# Transfer Buddy

Send files from your PC or phone to your e-reader.
It is a static website. There is no build step and no own server.

## Use

1. Open the page on your e-reader.
2. Tap "Connect device".
3. Scan the QR code with your phone. Or open `send.html` on your PC and type or scan the code.
4. Drop files or folders on the page. Or use the buttons.
5. Tap "Download" on the e-reader.

You can connect many devices. Each one has a "Disconnect" button.
Keep both pages open. A file is only sent when you tap "Download".

In Chrome and Edge, folders stay in sync. New, changed and deleted files
show up on the e-reader after a few seconds.

## Host

Put the files on any static web host, like GitHub Pages.
The webcam scanner needs https (or localhost).

To try it at home, run `./serve.sh`. It needs Python 3.
It prints the address for your e-reader.
It also connects the devices, so it does not need the public PeerJS server.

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
- On the website, the public PeerJS server helps the devices find each other.
  It limits how often you can connect. To use your own server, change `config.js`.
- If PeerJS does not work, two public MQTT relays do this job (`relay.js`).
  They only see encrypted messages. Files never go through them.
- If a direct link fails, a PeerJS relay may pass on the encrypted data.
- The e-reader browser must be able to save files from a page.

## Libraries

Stored in `lib/`: PeerJS 1.5.4 (MIT), qrcode-generator 1.4.4 (MIT), jsQR (Apache 2.0).

## License

MIT, see [LICENSE](LICENSE). The files in `lib/` keep their own licenses.
