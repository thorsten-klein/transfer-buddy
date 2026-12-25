// One linked device: its state, its files and the files shared with it.
// options: name, onConnect, onDisconnect, onUnlink
function createPanel(options) {
  const STATES = { on: 'Connected', waiting: 'Not connected. Connects as soon as both pages are open.', off: 'Not connected' };
  const inbox = createInbox();
  const share = createShare();

  const heading = el('div', 'info');
  const state = el('div', 'state');
  heading.append(el('h2', '', options.name), state);
  const toggle = button('Connect', () => (state.dataset.state === 'on' ? options.onDisconnect() : options.onConnect()), 'toggle');
  const unlink = button('Unlink', () => {
    if (window.confirm(`Unlink ${options.name}? You need a new code to link it again.`)) options.onUnlink();
  }, 'unlink');
  const title = el('div', 'device-title');
  title.append(heading, toggle, unlink);

  const received = el('div', 'part received');
  received.append(el('h3', '', `Shared files from ${options.name}`), inbox.node);
  const shared = el('div', 'part shared');
  shared.append(el('h3', '', 'Shared files from this device'), share.node);

  const node = el('section', 'device');
  node.append(title, received, shared);

  const panel = {
    node,
    share,
    connect(conn) {
      const link = {
        send: (message) => conn.send(JSON.stringify(message)),
        sendBytes: (bytes) => conn.send(bytes),
      };
      inbox.setLink(link);
      share.setLink(link);
    },
    lost() {
      inbox.setLink(null);
      share.setLink(null);
    },
    onData(message, bytes) {
      if (!message) inbox.onChunk(bytes);
      else if (message.t === 'get' || message.t === 'ack') share.onMessage(message);
      else inbox.onMessage(message);
    },
    // File transfer only works while connected.
    setState(name) {
      state.dataset.state = name;
      state.textContent = STATES[name];
      toggle.textContent = name === 'on' ? 'Disconnect' : 'Connect';
      received.hidden = name !== 'on';
      shared.hidden = name !== 'on';
    },
    home() {
      inbox.home();
      share.home();
    },
    close() {
      openPanels.delete(panel);
      inbox.close();
      share.close();
      node.remove();
    },
  };
  openPanels.add(panel);
  return panel;
}

const openPanels = new Set();

// --- Drag and drop ---

// Drop on a panel, or anywhere if there is only one.
function findDropPanel(target) {
  const panels = [...openPanels].filter(({ share }) => share.isActive());
  return panels.find(({ node }) => node.contains(target)) || (panels.length === 1 ? panels[0] : null);
}

function markDrop(panel) {
  openPanels.forEach((other) => other.share.drop.classList.toggle('over', other === panel));
}

// Without this, a drop next to the box would open the file.
window.addEventListener('dragover', (event) => {
  event.preventDefault();
  markDrop(findDropPanel(event.target));
});
window.addEventListener('dragleave', (event) => {
  if (!event.relatedTarget) markDrop(null);
});
window.addEventListener('drop', (event) => {
  event.preventDefault();
  markDrop(null);
  const panel = findDropPanel(event.target);
  if (panel) panel.share.onDrop(event);
});
