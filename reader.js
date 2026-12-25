// E-reader page. Old-style JavaScript, for old e-reader browsers.
(function () {
  var PAGE_SIZE = 50;
  var RETURN_TIME = 30000; // A new device may connect again in this time.
  var ACK_SIZE = 256 * 1024;
  var TYPES = {
    epub: 'application/epub+zip',
    pdf: 'application/pdf',
    mobi: 'application/x-mobipocket-ebook',
    azw3: 'application/vnd.amazon.ebook',
    cbz: 'application/vnd.comicbook+zip',
    txt: 'text/plain'
  };

  var routes = []; // { options, peer }
  var code = '';
  var modalOpen = false;
  var retryTimer = 0;
  var retryDelay = 0;
  var devices = [];
  var deviceCount = 0;
  var recent = {}; // session -> { name, time }

  // --- Pairing ---

  function newCode() {
    var bytes = new Uint8Array(CODE_LENGTH);
    var result = '';
    crypto.getRandomValues(bytes);
    for (var i = 0; i < CODE_LENGTH; i++) {
      result += CODE_CHARS.charAt(bytes[i] % CODE_CHARS.length);
    }
    return result;
  }

  function startRoute(route) {
    var current = new Peer(ID_PREFIX + code, route.options);
    route.peer = current;

    current.on('open', function () {
      showProblem('');
      if (modalOpen) showCode();
    });
    current.on('connection', function (conn) { onConnection(conn, route); });
    current.on('disconnected', function () {
      // The lookup server is gone. Open transfers still work.
      if (!modalOpen || route.peer !== current || isReady()) return;
      showWait('Still trying to get a code. The connection servers are busy or not reachable...');
      retryLater();
    });
    current.on('error', function (error) {
      lastError = error.type;
      if (error.type === 'unavailable-id' && !devices.length) {
        closeRoutes();
        if (modalOpen) startRoutes();
      } else if (!isReady()) {
        showProblem('Connection problem: ' + error.type);
      }
    });
  }

  // All routes use the same code. One working route is enough.
  function startRoutes() {
    code = newCode();
    routes = getRoutes(code).map(function (options) { return { options: options, peer: null }; });
    routes.forEach(startRoute);
  }

  function closeRoutes() {
    var old = routes;
    routes = [];
    old.forEach(function (route) {
      var peer = route.peer;
      route.peer = null;
      peer.destroy();
    });
  }

  function isReady() {
    return routes.some(function (route) { return route.peer && route.peer.open; });
  }

  function ensureRoutes() {
    if (!routes.length) startRoutes();
    routes.forEach(function (route) {
      if (route.peer.destroyed) startRoute(route);
      else if (route.peer.disconnected) route.peer.reconnect();
    });
    if (isReady()) showCode();
  }

  function showWait(text) {
    $('wait').textContent = text;
    $('wait').hidden = false;
    $('pair').hidden = true;
  }

  function retryLater() {
    clearTimeout(retryTimer);
    retryTimer = setTimeout(retry, retryDelay);
  }

  function retry() {
    if (!modalOpen) return;
    // Wait longer each time, to be kind to the server.
    retryDelay = Math.min(retryDelay * 2, 60000);
    // A new start would cut open connections.
    routes.forEach(function (route) {
      var used = devices.some(function (device) { return device.route === route; });
      if (used || route.peer.open) return;
      var old = route.peer;
      startRoute(route);
      old.destroy();
    });
    retryLater();
    ensureRoutes();
  }

  function showCode() {
    clearTimeout(retryTimer);
    var page = location.href.split('#')[0].split('?')[0].replace(/[^\/]*$/, '') + 'send.html';
    var qr = qrcode(0, 'M');
    qr.addData(page + '#' + code);
    qr.make();
    $('qr').src = qr.createDataURL(6, 24);
    $('code').textContent = formatCode(code);
    $('url').textContent = page;
    $('wait').hidden = true;
    $('pair').hidden = false;
  }

  function openModal() {
    modalOpen = true;
    $('modal').hidden = false;
    showWait('Getting a code...');
    retryDelay = 5000;
    retryLater();
    ensureRoutes();
  }

  function closeModal() {
    clearTimeout(retryTimer);
    modalOpen = false;
    $('modal').hidden = true;
  }

  // Use this device as the sender. Keep this page if devices are connected.
  function openSender(action) {
    var url = 'send.html#' + action;
    if (devices.length) window.open(url, '_blank');
    else location.href = url;
  }

  function showProblem(text) {
    $('problem').textContent = text;
    $('problem').hidden = !text;
  }

  // --- Devices ---

  // Some connections open but carry no messages. So a device only counts
  // after its first message.
  function onConnection(conn, route) {
    var refused = false;
    var device = null;
    var session = String((conn.metadata && conn.metadata.session) || conn.connectionId);

    function answer(type) {
      conn.send(JSON.stringify({ t: type }));
    }

    function onHi() {
      if (!device && !refused) {
        // The same device may try again, if our answer did not reach it.
        var known = recent[session];
        if (modalOpen || (known && Date.now() - known.time < RETURN_TIME)) {
          device = addDevice(conn, route, session);
        } else {
          // Only accept a device while the code is on the screen.
          refused = true;
          setTimeout(function () { conn.close(); }, 5000);
        }
      }
      answer(refused ? 'refused' : 'hello');
    }

    conn.on('data', function (data) {
      var message = typeof data === 'string' ? JSON.parse(data) : null;
      if (message && message.t === 'hi') onHi();
      else if (device && message && message.t === 'bye') disconnect(device);
      else if (device && message) onMessage(device, message);
      else if (device) onChunk(device, data);
    });
    conn.on('close', function () {
      if (device) removeDevice(device);
    });
  }

  function addDevice(conn, route, session) {
    if (!recent[session]) {
      var name = String((conn.metadata && conn.metadata.name) || 'Device').slice(0, 30);
      deviceCount++;
      recent[session] = { name: name + ' ' + deviceCount, time: Date.now() };
    }
    var old = devices.filter(function (other) { return other.session === session; })[0];
    var device = {
      conn: conn,
      route: route,
      session: session,
      name: recent[session].name,
      files: {},
      path: '',
      limit: PAGE_SIZE,
      incoming: null
    };
    devices.push(device);
    if (old) {
      removeDevice(old);
      old.conn.close();
    }
    closeModal();
    render();
    return device;
  }

  // Say goodbye first. Some browsers notice a closed connection very late.
  function disconnect(device) {
    delete recent[device.session];
    device.conn.send(JSON.stringify({ t: 'bye' }));
    setTimeout(function () { device.conn.close(); }, 500);
    removeDevice(device);
  }

  function removeDevice(device) {
    var index = devices.indexOf(device);
    if (index < 0) return;
    devices.splice(index, 1);
    for (var id in device.files) freeFile(device.files[id]);
    render();
  }

  function freeFile(file) {
    if (file.url) URL.revokeObjectURL(file.url);
  }

  // --- Files ---

  function onMessage(device, message) {
    var file = device.files[message.id];
    if (message.t === 'add') {
      message.files.forEach(function (item) {
        device.files[item.id] = {
          id: item.id,
          path: String(item.path),
          size: Number(item.size),
          state: 'new',
          percent: 0
        };
      });
      render();
    } else if (message.t === 'remove') {
      message.ids.forEach(function (id) {
        if (device.files[id]) freeFile(device.files[id]);
        delete device.files[id];
      });
      render();
    } else if (message.t === 'start' && file) {
      file.state = 'loading';
      file.percent = 0;
      device.incoming = { file: file, size: message.size, chunks: [], got: 0, acked: 0 };
      updateButton(file);
      if (message.size === 0) finish(device);
    } else if (message.t === 'fail' && file) {
      file.state = 'failed';
      device.incoming = null;
      updateButton(file);
    }
  }

  function onChunk(device, chunk) {
    var incoming = device.incoming;
    if (!incoming) return;
    incoming.chunks.push(chunk);
    incoming.got += chunk.byteLength;

    var done = incoming.got >= incoming.size;
    if (done || incoming.got - incoming.acked >= ACK_SIZE) {
      incoming.acked = incoming.got;
      device.conn.send(JSON.stringify({ t: 'ack', got: incoming.got }));
    }
    // Few screen updates. E-ink is slow.
    var percent = Math.floor(incoming.got / incoming.size * 10) * 10;
    if (percent !== incoming.file.percent) {
      incoming.file.percent = percent;
      updateButton(incoming.file);
    }
    if (done) finish(device);
  }

  function finish(device) {
    var file = device.incoming.file;
    var type = TYPES[file.path.split('.').pop().toLowerCase()] || 'application/octet-stream';
    file.url = URL.createObjectURL(new Blob(device.incoming.chunks, { type: type }));
    file.state = 'ready';
    device.incoming = null;
    updateButton(file);
    save(file);
  }

  function save(file) {
    var link = el('a');
    link.href = file.url;
    link.download = file.path.split('/').pop();
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }

  function onFileButton(device, file) {
    if (file.state === 'ready') {
      save(file);
    } else if (file.state === 'new' || file.state === 'failed') {
      file.state = 'waiting';
      updateButton(file);
      device.conn.send(JSON.stringify({ t: 'get', id: file.id }));
    }
  }

  // --- Drawing ---

  function updateButton(file) {
    if (!file.button) return;
    var labels = {
      'new': 'Download',
      waiting: 'Waiting...',
      loading: file.percent + ' %',
      ready: 'Save again',
      failed: 'Failed. Retry'
    };
    file.button.textContent = labels[file.state];
    file.button.disabled = file.state === 'waiting' || file.state === 'loading';
  }

  // Get the folders and files directly inside the open folder.
  function listFolder(device) {
    var folders = {};
    var files = [];
    for (var id in device.files) {
      var file = device.files[id];
      file.button = null;
      if (file.path.indexOf(device.path) !== 0) continue;
      var rest = file.path.slice(device.path.length);
      var slash = rest.indexOf('/');
      if (slash < 0) files.push({ name: rest, file: file });
      else folders['/' + rest.slice(0, slash)] = true;
    }
    function byName(a, b) { return a.name.localeCompare(b.name); }
    var folderItems = Object.keys(folders).map(function (key) {
      return { name: key.slice(1) };
    });
    return folderItems.sort(byName).concat(files.sort(byName));
  }

  function openFolder(device, path) {
    device.path = path;
    device.limit = PAGE_SIZE;
    render();
  }

  function renderItem(device, item) {
    var row = el('li');
    if (!item.file) {
      var folder = button('', function () {
        openFolder(device, device.path + item.name + '/');
      }, 'folder');
      folder.appendChild(el('span', 'folder-icon'));
      folder.appendChild(el('span', 'name', item.name));
      row.appendChild(folder);
      return row;
    }
    item.file.button = button('', function () { onFileButton(device, item.file); });
    updateButton(item.file);
    row.appendChild(cover(item.name));
    row.appendChild(info(item.name, formatSize(item.file.size)));
    row.appendChild(item.file.button);
    return row;
  }

  function renderDevice(device) {
    var items = listFolder(device);
    // Leave a folder that is gone.
    if (!items.length && device.path) {
      device.path = '';
      items = listFolder(device);
    }

    var box = el('section', 'device');
    var title = el('div', 'device-title');
    title.appendChild(el('h2', '', device.name));
    title.appendChild(button('Disconnect', function () {
      disconnect(device);
    }));
    box.appendChild(title);

    var list = el('ul', 'list');
    if (device.path) {
      var up = el('div', 'path');
      up.appendChild(button('Back', function () {
        openFolder(device, device.path.replace(/[^\/]*\/$/, ''));
      }));
      up.appendChild(el('span', 'name', device.path.slice(0, -1).split('/').join(' / ')));
      box.appendChild(up);
    }
    items.slice(0, device.limit).forEach(function (item) {
      list.appendChild(renderItem(device, item));
    });
    box.appendChild(list);

    if (!items.length) box.appendChild(el('p', 'hint', 'No files yet. Add files on the other device.'));
    if (items.length > device.limit) {
      box.appendChild(button('Show more', function () {
        device.limit += PAGE_SIZE;
        render();
      }, 'more'));
    }
    return box;
  }

  function render() {
    var root = $('devices');
    root.textContent = '';
    devices.forEach(function (device) { root.appendChild(renderDevice(device)); });
    $('empty').hidden = devices.length > 0;
    $('connect').hidden = devices.length === 0;
  }

  // --- Start ---

  $('connect').onclick = openModal;
  $('connect-first').onclick = openModal;
  render();
  $('close').onclick = closeModal;
  $('home').onclick = function () {
    // Already here. A new load would cut the connections, so only leave the folders.
    devices.forEach(function (device) { device.path = ''; });
    render();
    return false;
  };
  $('scan').onclick = function () { openSender('scan'); };
  $('enter').onclick = function () { openSender('enter'); };
  window.addEventListener('pagehide', function () {
    devices.slice().forEach(disconnect);
    closeRoutes();
  });

  if (!canConnect()) {
    $('connect-first').disabled = true;
    showProblem('This browser is too old. It does not support WebRTC.');
  }
})();
