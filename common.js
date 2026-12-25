// Small helpers. Old-style JavaScript, for old browsers.
var ID_PREFIX = 'transfer-buddy-';
var CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // No 0, O, 1, I, L.
var CODE_LENGTH = 8;
var NAME_LENGTH = 30;
var NAME_STORE = 'transfer-buddy-name';

function $(id) {
  return document.getElementById(id);
}

function el(tag, className, text) {
  var node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function button(text, onClick, className) {
  var node = el('button', className, text);
  node.onclick = onClick;
  return node;
}

// A small cover with the file type on it.
function cover(name) {
  var dot = name.lastIndexOf('.');
  var type = dot > 0 ? name.slice(dot + 1, dot + 5) : 'file';
  return el('span', 'cover', type.toUpperCase());
}

function info(name, details) {
  var node = el('div', 'info');
  node.appendChild(el('div', 'name', name));
  node.appendChild(el('div', 'size', details));
  return node;
}

function formatSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return Math.round(bytes / 1024) + ' KB';
  return (bytes / 1024 / 1024).toFixed(1) + ' MB';
}

function formatCode(code) {
  return code.slice(0, 4) + '-' + code.slice(4);
}

// The name from the settings, or the kind of device.
function deviceName() {
  return chosenName || deviceKind();
}

function deviceKind() {
  var names = ['iPhone', 'iPad', 'Android', 'Windows', 'Mac', 'Linux'];
  return names.filter(function (name) { return navigator.userAgent.indexOf(name) >= 0; })[0] || 'Device';
}

function randomId() {
  var bytes = crypto.getRandomValues(new Uint8Array(12));
  return Array.prototype.map.call(bytes, function (b) { return (b + 256).toString(16).slice(1); }).join('');
}

// Kept in this browser until it is removed.
function saveState(key, value) {
  try {
    if (value) localStorage.setItem(key, JSON.stringify(value));
    else localStorage.removeItem(key);
  } catch (error) {
    // No storage: the links are gone after a reload.
  }
}

function loadState(key) {
  try {
    return JSON.parse(localStorage.getItem(key));
  } catch (error) {
    return null;
  }
}

var chosenName = loadState(NAME_STORE) || '';
var onNameChange = function () {}; // Set by app.js.

function setDeviceName(text) {
  var name = text.trim().slice(0, NAME_LENGTH);
  if (name === chosenName) return;
  chosenName = name;
  saveState(NAME_STORE, name);
  onNameChange();
}

// Coming back with the browser's back button: the old connections are dead.
window.addEventListener('pageshow', function (event) {
  if (event.persisted) location.reload();
});

function canConnect() {
  return typeof Peer !== 'undefined' && typeof RTCPeerConnection !== 'undefined';
}

// The ways to find the other device. The local server needs no second way.
function getRoutes() {
  var routes = [PEER_OPTIONS];
  if (!PEER_OPTIONS.host && canUseRelays) routes.push(RELAY_OPTIONS);
  return routes;
}

// --- Settings ---

var lastError = window.lastError || 'None';

function forceReload(onFail) {
  if (typeof fetch === 'undefined') {
    location.reload();
    return;
  }
  // Load all files of this page again and skip the browser cache.
  var files = [location.pathname];
  var nodes = document.querySelectorAll('script[src], link[href]');
  for (var i = 0; i < nodes.length; i++) files.push(nodes[i].src || nodes[i].href);
  Promise.all(files.map(function (file) {
    return fetch(file, { cache: 'reload' }).then(function (response) {
      if (!response.ok) throw new Error(file);
    });
  })).then(function () { location.reload(); }, onFail);
}

function openSettings() {
  var overlay = el('div', 'overlay');
  var box = el('div', 'modal');
  var facts = el('dl');
  function fact(name, value) {
    facts.appendChild(el('dt', '', name));
    facts.appendChild(el('dd', '', value));
  }
  fact('Page address', location.host);
  fact('Page last changed', document.lastModified);
  fact('Connection server', PEER_OPTIONS.host || (canUseRelays ? 'PeerJS and public relays' : 'PeerJS (public)'));
  fact('Last connection error', lastError);
  fact('WebRTC', canConnect() ? 'Yes' : 'No');
  fact('Browser', navigator.userAgent);

  var field = el('input');
  field.id = 'device-name';
  field.maxLength = NAME_LENGTH;
  field.autocomplete = 'off';
  field.placeholder = deviceKind();
  field.value = chosenName;
  field.onchange = saveName;
  field.onkeydown = function (event) { if (event.key === 'Enter') field.blur(); };
  var label = el('label', '', 'Name of this device');
  label.htmlFor = field.id;
  function saveName() { setDeviceName(field.value); }

  var reload = button('Reload page', function () {
    saveName();
    reload.disabled = true;
    reload.textContent = 'Loading...';
    forceReload(function () {
      reload.disabled = false;
      reload.textContent = 'Failed. Try again';
    });
  }, 'primary');

  box.appendChild(el('h2', '', 'Settings'));
  box.appendChild(reload);
  box.appendChild(el('p', 'hint', 'Gets the newest version. Linked devices connect again by themselves.'));
  box.appendChild(label);
  box.appendChild(field);
  box.appendChild(el('p', 'hint', 'Your linked devices see this name.'));
  // Some browsers do not send "change" when the field goes away.
  box.appendChild(button('Close', function () {
    saveName();
    document.body.removeChild(overlay);
  }));
  box.appendChild(facts);
  overlay.appendChild(box);
  document.body.appendChild(overlay);
}

$('settings').onclick = openSettings;
