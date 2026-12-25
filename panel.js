// One linked device: its state, its files and the files shared with it.
// options: name, onConnect, onDisconnect, onUnlink, onRename(name)
function createPanel(options) {
  const STATES = {
    on: 'Connected',
    asking: 'Connecting...',
    waiting: 'Not connected. Connects as soon as both pages are open.',
    off: 'Not connected',
  };
  const PENCIL = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M4 20l1-5L16 4l4 4L9 19zM13 7l4 4"/></svg>';
  let name = options.name;
  const inbox = createInbox();
  const share = createShare();

  const heading = el('div', 'info');
  const state = el('div', 'state');
  const label = el('h2');
  const edit = button('', () => {
    const text = window.prompt('Name of this device. Leave it empty to use its own name.', name);
    if (text !== null) options.onRename(text);
  }, 'edit');
  edit.innerHTML = PENCIL;
  const nameRow = el('div', 'device-name');
  nameRow.append(label, edit);
  heading.append(nameRow, state);
  const toggle = button('Connect', () => (state.dataset.state === 'on' ? options.onDisconnect() : options.onConnect()), 'toggle');
  const unlink = button('Unlink', () => {
    if (window.confirm(`Unlink ${name}? You need a new code to link it again.`)) options.onUnlink();
  }, 'unlink danger');
  const title = el('div', 'device-title');
  title.append(heading, toggle, unlink);
  const problem = el('p', 'problem');
  problem.setAttribute('role', 'alert');
  problem.hidden = true;

  const received = el('div', 'part received');
  const receivedTitle = el('h3');
  received.append(receivedTitle, inbox.node);
  const shared = el('div', 'part shared');
  shared.append(el('h3', '', 'Shared files from this device'), share.node);

  const node = el('section', 'device');
  node.append(title, problem, received, shared);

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
    setState(value) {
      const on = value === 'on';
      state.dataset.state = value;
      state.textContent = STATES[value];
      toggle.textContent = on ? 'Disconnect' : 'Connect';
      toggle.className = `toggle ${on ? 'primary' : 'go'}`;
      toggle.disabled = value === 'asking';
      received.hidden = !on;
      shared.hidden = !on;
    },
    setProblem(text) {
      problem.textContent = text;
      problem.hidden = !text;
    },
    setName(value) {
      name = value;
      label.textContent = name;
      edit.setAttribute('aria-label', `Rename ${name}`);
      receivedTitle.textContent = `Shared files from ${name}`;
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
  panel.setName(name);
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
