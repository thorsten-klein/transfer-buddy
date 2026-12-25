// Shared by both pages. Old-style JavaScript, for old e-reader browsers.
var ID_PREFIX = 'transfer-buddy-';
var CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // No 0, O, 1, I, L.
var CODE_LENGTH = 8;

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

// A small book cover with the file type on it.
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

function canConnect() {
  return typeof Peer !== 'undefined' && typeof RTCPeerConnection !== 'undefined';
}
