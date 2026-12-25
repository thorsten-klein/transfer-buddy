// PC and phone page. Needs a modern browser.
(() => {
  const CHUNK_SIZE = 16 * 1024;
  const READ_SIZE = 256 * 1024;
  const WINDOW_SIZE = 1024 * 1024; // Max bytes on the way without an answer.
  const TIMEOUT = 12000;
  const ANSWER_TIMEOUT = 4000; // After the connection is open.
  const SYNC_TIME = 3000;
  const SKIP = /^(\..*|Thumbs\.db|desktop\.ini)$/i;

  let peer = null;
  let conn = null;
  let connected = false;
  let timer = 0;
  let helloTimer = 0;
  let stream = null;
  let nextId = 1;
  let queue = [];
  let sending = false;
  let acked = 0;
  let onAck = null;
  let folders = []; // Folder handles that stay in sync. Only in Chrome and Edge.
  const shared = new Map(); // id -> { id, path, file }

  // --- Connection ---

  function deviceName() {
    const agent = navigator.userAgent;
    const names = ['iPhone', 'iPad', 'Android', 'Windows', 'Mac', 'Linux'];
    return names.find((name) => agent.includes(name)) || 'Device';
  }

  function randomId() {
    return [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(36)).join('');
  }

  function showMessage(text) {
    $('message').textContent = text;
    $('message').hidden = !text;
  }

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

  function connect(input) {
    const code = cleanCode(input);
    if (code.length !== CODE_LENGTH) {
      showMessage('The code has 8 characters.');
      return;
    }
    stopCamera();
    $('code').value = formatCode(code);
    $('connect').disabled = true;
    showMessage('Connecting...');
    tryRoute({ code, session: randomId(), routes: getRoutes(code), again: true, notFound: false });
  }

  // Try the first route. If it fails, go on with the next one.
  function tryRoute(attempt) {
    closeConnection();
    const { code, session, routes: [options, ...others] } = attempt;
    let { notFound } = attempt;
    const giveUp = (text) => {
      if (others.length) tryRoute({ ...attempt, routes: others, again: true, notFound });
      else fail(notFound ? 'Code not found. Please check it.' : text);
    };
    const noAnswer = () => giveUp('No answer. Is the code still on the e-reader screen?');
    timer = setTimeout(noAnswer, TIMEOUT);

    const current = new Peer(ID_PREFIX + randomId(), options);
    peer = current;
    const ifCurrent = (action) => (value) => { if (peer === current) action(value); };

    current.on('open', ifCurrent(() => {
      if (conn) return;
      conn = current.connect(ID_PREFIX + code, {
        reliable: true,
        serialization: 'raw',
        metadata: { name: deviceName(), session },
      });
      // The first message can get lost. So ask until there is an answer.
      conn.on('open', ifCurrent(() => {
        const ask = () => conn.send(JSON.stringify({ t: 'hi' }));
        ask();
        helloTimer = setInterval(ask, 1000);
        // Some connections open but carry no messages. Then try a new one, once.
        clearTimeout(timer);
        timer = setTimeout(() => {
          if (attempt.again) tryRoute({ ...attempt, again: false });
          else noAnswer();
        }, ANSWER_TIMEOUT);
      }));
      conn.on('data', ifCurrent((data) => onMessage(JSON.parse(data))));
      conn.on('close', ifCurrent(() => fail('Disconnected.')));
    }));
    current.on('error', ifCurrent((error) => {
      lastError = error.type;
      // The lookup server is not needed after connecting.
      if (connected) return;
      if (error.type === 'peer-unavailable') notFound = true;
      giveUp(`Connection problem: ${error.type}`);
    }));
  }

  function closeConnection() {
    clearTimeout(timer);
    clearInterval(helloTimer);
    const old = peer;
    // Say goodbye first. Some browsers notice a closed connection very late.
    const wasConnected = connected;
    send({ t: 'bye' });
    peer = null;
    conn = null;
    connected = false;
    queue = [];
    if (onAck) onAck();
    if (old) setTimeout(() => old.destroy(), wasConnected ? 500 : 0);
  }

  function fail(text) {
    closeConnection();
    $('connect').disabled = false;
    $('join').hidden = false;
    $('share').hidden = true;
    $('disconnect').hidden = true;
    $('back').hidden = false;
    $('progress').hidden = true;
    showMessage(text);
  }

  function send(message) {
    if (connected) conn.send(JSON.stringify(message));
  }

  function onMessage(message) {
    if (message.t === 'hello') {
      if (connected) return;
      clearTimeout(timer);
      clearInterval(helloTimer);
      connected = true;
      $('connect').disabled = false;
      $('join').hidden = true;
      $('share').hidden = false;
      $('disconnect').hidden = false;
      $('back').hidden = true;
      showMessage('');
      announce([...shared.values()]);
    } else if (message.t === 'bye') {
      fail('The e-reader ended the connection.');
    } else if (message.t === 'refused') {
      fail('Tap "Connect device" on the e-reader first.');
    } else if (message.t === 'get') {
      queue.push(message.id);
      sendQueue();
    } else if (message.t === 'ack') {
      acked = message.got;
      if (onAck) onAck();
    }
  }

  // --- Sharing ---

  function announce(items) {
    // Small messages, so big folders work too.
    for (let i = 0; i < items.length; i += 50) {
      const files = items.slice(i, i + 50)
        .map(({ id, path, file }) => ({ id, path, size: file.size }));
      send({ t: 'add', files });
    }
  }

  function addFiles(entries) {
    const added = entries.filter(({ path }) => !path.split('/').some((part) => SKIP.test(part)));
    const paths = new Set(added.map(({ path }) => path));
    // A new file replaces an old one with the same path.
    removeFiles((item) => paths.has(item.path));
    const items = added.map(({ path, file }) => ({ id: nextId++, path, file }));
    items.forEach((item) => shared.set(item.id, item));
    announce(items);
    renderList();
  }

  function removeFiles(matches) {
    const ids = [...shared.values()].filter(matches).map((item) => item.id);
    if (!ids.length) return;
    ids.forEach((id) => shared.delete(id));
    for (let i = 0; i < ids.length; i += 1000) {
      send({ t: 'remove', ids: ids.slice(i, i + 1000) });
    }
    renderList();
  }

  async function sendQueue() {
    if (sending) return;
    sending = true;
    while (queue.length) {
      const id = queue.shift();
      const item = shared.get(id);
      const target = conn;
      try {
        if (!item) throw new Error('File is no longer shared');
        await sendFile(item, target);
        if (conn === target) $('status').textContent = `Sent: ${item.path}`;
      } catch (error) {
        if (conn !== target) continue;
        send({ t: 'fail', id });
        $('status').textContent = `Could not send: ${item ? item.path : 'file'}`;
      }
    }
    $('progress').hidden = true;
    sending = false;
  }

  async function sendFile({ id, path, file }, target) {
    acked = 0;
    send({ t: 'start', id, size: file.size });
    for (let start = 0; start < file.size; start += READ_SIZE) {
      const data = await file.slice(start, start + READ_SIZE).arrayBuffer();
      if (conn !== target) return;
      for (let i = 0; i < data.byteLength; i += CHUNK_SIZE) {
        target.send(data.slice(i, i + CHUNK_SIZE));
      }
      const sent = start + data.byteLength;
      const limit = sent === file.size ? sent : sent - WINDOW_SIZE;
      while (conn === target && acked < limit) {
        await new Promise((resolve) => { onAck = resolve; });
      }
      onAck = null;
      if (conn !== target) return;
      $('status').textContent = `Sending: ${path}`;
      $('progress').hidden = false;
      $('progress').value = acked / file.size * 100;
    }
  }

  // Show single files and top folders only.
  function renderList() {
    // Show synced folders even if they are empty.
    const groups = new Map(folders.map(({ name }) => [`${name}/`, { count: 0, size: 0 }]));
    for (const { path, file } of shared.values()) {
      const slash = path.indexOf('/');
      const key = slash < 0 ? path : path.slice(0, slash + 1);
      const group = groups.get(key) || { count: 0, size: 0 };
      group.count++;
      group.size += file.size;
      groups.set(key, group);
    }
    $('list').textContent = '';
    for (const [key, { count, size }] of groups) {
      const isFolder = key.endsWith('/');
      const synced = folders.some(({ name }) => `${name}/` === key);
      const details = [formatSize(size)];
      if (isFolder) details.unshift(`${count} files`);
      if (synced) details.push('auto-sync');
      const row = el('li');
      row.append(
        isFolder ? el('span', 'folder-icon') : cover(key),
        info(isFolder ? key.slice(0, -1) : key, details.join(', ')),
        button('Remove', () => removeGroup(key)),
      );
      $('list').append(row);
    }
  }

  function removeGroup(key) {
    folders = folders.filter(({ name }) => `${name}/` !== key);
    removeFiles(({ path }) => (key.endsWith('/') ? path.startsWith(key) : path === key));
    renderList();
  }

  // --- Folders that stay in sync ---

  async function readFolder(folder, path) {
    const result = [];
    for await (const child of folder.values()) {
      if (SKIP.test(child.name)) continue;
      if (child.kind === 'directory') {
        result.push(...await readFolder(child, `${path}${child.name}/`));
        continue;
      }
      try {
        result.push({ path: path + child.name, file: await child.getFile() });
      } catch (error) {
        // The file was deleted just now.
      }
    }
    return result;
  }

  async function syncFolder(folder) {
    const prefix = `${folder.name}/`;
    const entries = await readFolder(folder, prefix);
    if (!folders.includes(folder)) return; // Removed while reading.

    const old = new Map([...shared.values()].map(({ path, file }) => [path, file]));
    const paths = new Set(entries.map(({ path }) => path));
    removeFiles(({ path }) => path.startsWith(prefix) && !paths.has(path));
    const changed = entries.filter(({ path, file }) => {
      const before = old.get(path);
      return !before || before.size !== file.size || before.lastModified !== file.lastModified;
    });
    if (changed.length) addFiles(changed);
  }

  async function watchFolder(folder) {
    folders = folders.filter(({ name }) => name !== folder.name).concat(folder);
    renderList();
    await syncFolder(folder);
  }

  async function syncLoop() {
    const start = Date.now();
    for (const folder of folders) {
      try {
        await syncFolder(folder);
      } catch (error) {
        $('status').textContent = `Could not read the folder: ${folder.name}`;
      }
    }
    // Big folders take longer to read. Check them less often.
    setTimeout(syncLoop, Math.max(SYNC_TIME, (Date.now() - start) * 10));
  }

  async function pickFolder() {
    if (!window.showDirectoryPicker) {
      $('folder').click();
      return;
    }
    try {
      await watchFolder(await window.showDirectoryPicker());
      showMessage('');
    } catch (error) {
      if (error.name !== 'AbortError') showMessage('Could not read the folder.');
    }
  }

  // --- Drag and drop ---

  async function readEntry(entry) {
    if (entry.isFile) {
      const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
      return [{ path: entry.fullPath.replace(/^\//, ''), file }];
    }
    const reader = entry.createReader();
    const result = [];
    // Each call returns only a part of the folder.
    for (;;) {
      const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
      if (!batch.length) return result;
      for (const child of batch) result.push(...await readEntry(child));
    }
  }

  async function onDrop(event) {
    event.preventDefault();
    $('drop').classList.remove('over');
    if (!connected) return;
    // Get everything now. It is gone after the first await.
    const dropped = [...event.dataTransfer.items]
      .filter((item) => item.kind === 'file')
      .map((item) => ({
        entry: item.webkitGetAsEntry(),
        handle: item.getAsFileSystemHandle ? item.getAsFileSystemHandle().catch(() => null) : null,
      }));
    try {
      for (const { entry, handle } of dropped) {
        const folder = await handle;
        if (folder && folder.kind === 'directory') await watchFolder(folder);
        else if (entry) addFiles(await readEntry(entry));
      }
      showMessage('');
    } catch (error) {
      showMessage('Could not read the dropped files.');
    }
  }

  function onPick(event) {
    addFiles([...event.target.files].map((file) => ({ path: file.webkitRelativePath || file.name, file })));
    event.target.value = '';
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
          connect(match[1]);
          return;
        }
      }
      setTimeout(tick, 200);
    };
    tick();
  }

  // --- Start ---

  function connectFromUrl() {
    const value = location.hash.slice(1);
    if (!value) return;
    history.replaceState(null, '', location.pathname);
    if (value === 'scan') startCamera();
    else if (value === 'enter') $('code').focus();
    else connect(value);
  }

  $('form').onsubmit = (event) => {
    event.preventDefault();
    connect($('code').value);
  };
  $('code').oninput = onCodeInput;
  $('scan').onclick = startCamera;
  $('stop').onclick = stopCamera;
  const goHome = () => {
    if (connected && !window.confirm('Go to the main page? This ends the connection.')) return;
    // Opened in a new tab: the main page is still open in the old one.
    if (window.opener) window.close();
    else location.href = 'index.html';
  };
  $('back').onclick = goHome;
  $('home').onclick = (event) => {
    event.preventDefault();
    goHome();
  };
  $('disconnect').onclick = () => fail('Disconnected.');
  $('pick-files').onclick = () => $('files').click();
  $('pick-folder').onclick = pickFolder;
  $('files').onchange = onPick;
  $('folder').onchange = onPick;

  // A drop next to the box must not open the file.
  window.addEventListener('dragover', (event) => {
    event.preventDefault();
    $('drop').classList.add('over');
  });
  window.addEventListener('dragleave', (event) => {
    if (!event.relatedTarget) $('drop').classList.remove('over');
  });
  window.addEventListener('drop', onDrop);
  window.addEventListener('pagehide', () => {
    send({ t: 'bye' });
    if (peer) peer.destroy();
  });
  window.addEventListener('hashchange', connectFromUrl);

  syncLoop();

  if (canConnect()) {
    connectFromUrl();
  } else {
    $('connect').disabled = true;
    showMessage('This browser does not support WebRTC.');
  }
})();
