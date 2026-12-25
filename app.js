// The page: linked devices, the "Link device" window and the code field.
(() => {
  let links = null;
  let stream = null;
  let shownCode = '';
  let cancelJoin = null;

  function showMessage(text) {
    $('message').textContent = text;
    $('message').hidden = !text;
  }

  // --- Main page ---

  function showDevices() {
    if (!links) return;
    const joining = !$('join').hidden;
    const all = links.getAll();
    all.forEach(({ panel }) => { if (!panel.node.parentNode) $('devices').append(panel.node); });
    $('devices').hidden = joining;
    $('empty').hidden = joining || all.length > 0;
    $('link').hidden = joining || all.length === 0;
    $('back').hidden = !joining;
  }

  function showMain() {
    stopJoin();
    stopCamera();
    $('join').hidden = true;
    showDevices();
  }

  function showJoin() {
    closeModal();
    showMessage('');
    $('join').hidden = false;
    showDevices();
  }

  // --- "Link device" window ---

  function newCode() {
    var bytes = new Uint8Array(CODE_LENGTH);
    var result = '';
    crypto.getRandomValues(bytes);
    for (var i = 0; i < CODE_LENGTH; i++) {
      result += CODE_CHARS.charAt(bytes[i] % CODE_CHARS.length);
    }
    return result;
  }

  function openModal() {
    $('modal').hidden = false;
    showWait('Getting a code...');
    shownCode = newCode();
    links.showCode(shownCode);
  }

  function closeModal() {
    $('modal').hidden = true;
    links.hideCode();
  }

  function showWait(text) {
    $('wait').textContent = text;
    $('wait').hidden = false;
    $('pair').hidden = true;
  }

  function showCode() {
    if ($('modal').hidden) return;
    const page = location.href.split('#')[0].split('?')[0].replace(/index\.html$/, '');
    const qr = qrcode(0, 'M');
    qr.addData(`${page}#${shownCode}`);
    qr.make();
    $('qr').src = qr.createDataURL(6, 24);
    $('code-shown').textContent = formatCode(shownCode);
    $('url').textContent = page;
    $('wait').hidden = true;
    $('pair').hidden = false;
  }

  // --- Code field ---

  function cleanCode(text) {
    return text.toUpperCase().replace(/[^A-Z0-9]/g, '');
  }

  // Show the "-" after 4 characters while typing.
  function onCodeInput(event) {
    const input = event.target;
    const code = cleanCode(input.value).slice(0, CODE_LENGTH);
    const before = cleanCode(input.value.slice(0, input.selectionStart)).length;
    // When deleting, the "-" must go away too.
    const deleting = (event.inputType || '').startsWith('delete');
    const withDash = (length) => length > 4 || (length === 4 && !deleting);
    input.value = withDash(code.length) ? formatCode(code) : code;
    // Keep the cursor where it was.
    const cursor = before + (withDash(before) ? 1 : 0);
    input.setSelectionRange(cursor, cursor);
  }

  function stopJoin() {
    if (cancelJoin) cancelJoin();
    cancelJoin = null;
    $('join-button').disabled = false;
  }

  function joinCode(input) {
    const code = cleanCode(input);
    if (code.length !== CODE_LENGTH) {
      showMessage('The code has 8 characters.');
      return;
    }
    stopCamera();
    stopJoin();
    $('code').value = formatCode(code);
    $('join-button').disabled = true;
    showMessage('Linking...');
    cancelJoin = links.join(code, (problem) => {
      stopJoin();
      if (!problem) {
        $('code').value = '';
        showMessage('');
        showMain();
        return;
      }
      showMessage({
        'not-found': 'Code not found. Please check it.',
        refused: 'Tap "Link device" on the other device first.',
      }[problem] || 'No answer. Is the code still on the screen of the other device?');
    });
  }

  // --- Camera ---

  async function startCamera() {
    if (!navigator.mediaDevices) {
      showMessage('The camera only works on an https page.');
      return;
    }
    try {
      stopCamera();
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      $('video').srcObject = stream;
      $('camera').hidden = false;
      showMessage('');
      await $('video').play();
      scan(stream);
    } catch (error) {
      stopCamera();
      showMessage('Could not open the camera.');
    }
  }

  function stopCamera() {
    if (stream) stream.getTracks().forEach((track) => track.stop());
    stream = null;
    $('camera').hidden = true;
  }

  function scan(current) {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { willReadFrequently: true });
    const tick = () => {
      if (stream !== current) return;
      const video = $('video');
      if (video.videoWidth) {
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        context.drawImage(video, 0, 0);
        const image = context.getImageData(0, 0, canvas.width, canvas.height);
        const result = jsQR(image.data, image.width, image.height);
        const match = result && result.data.match(/#([A-Z0-9]{8})$/);
        if (match) {
          joinCode(match[1]);
          return;
        }
      }
      setTimeout(tick, 200);
    };
    tick();
  }

  // --- Start ---

  function openFromUrl() {
    const value = location.hash.slice(1);
    if (!value) return;
    history.replaceState(null, '', location.pathname);
    showJoin();
    joinCode(value);
  }

  function startLinks() {
    links = createLinks({
      onChange: showDevices,
      onLinked: closeModal,
      onOpen: showCode,
      onProblem: () => showWait('Still trying to get a code. The connection servers are busy or not reachable...'),
      onTaken: openModal,
      onNotice: showMessage,
    });
    showDevices();
    openFromUrl();
  }

  // Only one tab may use the links. The newest one wins.
  function takeOver() {
    if (!navigator.locks) return;
    navigator.locks.request('transfer-buddy', { steal: true }, () => new Promise(() => {})).catch(() => {
      links.stop();
      closeModal();
      $('link').disabled = true;
      $('link-first').disabled = true;
      showMessage('Transfer Buddy is open in another tab. Reload this page to use it here.');
    });
  }

  $('link').onclick = openModal;
  $('link-first').onclick = openModal;
  $('close').onclick = closeModal;
  $('join-first').onclick = showJoin;
  $('enter').onclick = () => {
    showJoin();
    $('code').focus();
  };
  $('scan').onclick = () => {
    showJoin();
    startCamera();
  };
  $('form').onsubmit = (event) => {
    event.preventDefault();
    joinCode($('code').value);
  };
  $('code').oninput = onCodeInput;
  $('camera-start').onclick = startCamera;
  $('stop').onclick = stopCamera;
  $('back').onclick = () => {
    showMessage('');
    showMain();
  };
  $('home').onclick = (event) => {
    event.preventDefault();
    if (!links) return;
    showMessage('');
    showMain();
    links.getAll().forEach(({ panel }) => panel.home());
  };
  window.addEventListener('hashchange', openFromUrl);
  window.addEventListener('pagehide', () => { if (links) links.stop(); });

  if (canConnect()) {
    takeOver();
    startLinks();
  } else {
    $('link-first').disabled = true;
    $('join-first').disabled = true;
    showMessage('This browser is too old. It does not support WebRTC.');
  }
})();
