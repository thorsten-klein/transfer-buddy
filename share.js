// The files this device shares with one connected device.
function createShare() {
  const CHUNK_SIZE = 16 * 1024;
  const READ_SIZE = 256 * 1024;
  const WINDOW_SIZE = 1024 * 1024; // Max bytes on the way without an answer.
  const SYNC_TIME = 3000;
  const SKIP = /^(\..*|Thumbs\.db|desktop\.ini)$/i;
  const HINT = 'Files are sent when you tap "Download" on the other device. Keep both pages open.';

  let link = null;
  let closed = false;
  let nextId = 1;
  let queue = [];
  let sending = false;
  let acked = 0;
  let onAck = null;
  let folders = []; // Folder handles that stay in sync. Only in Chrome and Edge.
  const shared = new Map(); // id -> { id, path, file }

  // --- The page part ---

  const fileInput = el('input', 'file-input');
  fileInput.type = 'file';
  fileInput.multiple = true;
  fileInput.hidden = true;
  fileInput.onchange = onPick;
  const folderInput = el('input', 'folder-input');
  folderInput.type = 'file';
  folderInput.webkitdirectory = true;
  folderInput.hidden = true;
  folderInput.onchange = onPick;

  const drop = el('div', 'drop');
  drop.append(
    el('p', '', 'Drop files or folders here'),
    button('Choose files', () => fileInput.click(), 'pick-files primary'),
    button('Choose folder', pickFolder, 'pick-folder'),
    fileInput,
    folderInput,
  );
  const status = el('p', 'hint status', HINT);
  const progress = el('progress');
  progress.max = 100;
  progress.setAttribute('aria-label', 'Sending');
  progress.hidden = true;

  const isSynced = (name) => folders.some((folder) => folder.name === name);
  const tree = createTree({
    getFiles: () => [...shared.values()].map((item) => ({ path: item.path, size: item.file.size })),
    getFolders: () => folders.map(({ name }) => name),
    folderNote: (name) => (isSynced(name) ? 'auto-sync' : ''),
    folderButton: (name) => button('Remove', () => removeGroup(`${name}/`)),
    // Files inside a folder belong to the folder. Only the folder can be removed.
    fileButton: ({ path }, atTop) => (atTop ? button('Remove', () => removeGroup(path)) : null),
    emptyText: 'You share no files yet.',
  });

  const node = el('div', 'share');
  node.append(drop, status, progress, tree.node);

  // --- Sharing ---

  function send(message) {
    if (link) link.send(message);
  }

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
    tree.render();
  }

  function removeFiles(matches) {
    const ids = [...shared.values()].filter(matches).map((item) => item.id);
    if (!ids.length) return;
    ids.forEach((id) => shared.delete(id));
    for (let i = 0; i < ids.length; i += 1000) {
      send({ t: 'remove', ids: ids.slice(i, i + 1000) });
    }
    tree.render();
  }

  async function sendQueue() {
    if (sending) return;
    sending = true;
    while (queue.length) {
      const id = queue.shift();
      const item = shared.get(id);
      const target = link;
      try {
        if (!item) throw new Error('File is no longer shared');
        await sendFile(item, target);
        if (link === target) status.textContent = `Sent: ${item.path}`;
      } catch (error) {
        if (link !== target) continue;
        send({ t: 'fail', id });
        status.textContent = `Could not send: ${item ? item.path : 'file'}`;
      }
    }
    progress.hidden = true;
    sending = false;
  }

  async function sendFile({ id, path, file }, target) {
    acked = 0;
    send({ t: 'start', id, size: file.size });
    for (let start = 0; start < file.size; start += READ_SIZE) {
      const data = await file.slice(start, start + READ_SIZE).arrayBuffer();
      if (link !== target) return;
      for (let i = 0; i < data.byteLength; i += CHUNK_SIZE) {
        target.sendBytes(data.slice(i, i + CHUNK_SIZE));
      }
      const sent = start + data.byteLength;
      const limit = sent === file.size ? sent : sent - WINDOW_SIZE;
      while (link === target && acked < limit) {
        await new Promise((resolve) => { onAck = resolve; });
      }
      onAck = null;
      if (link !== target) return;
      status.textContent = `Sending: ${path}`;
      progress.hidden = false;
      progress.value = acked / file.size * 100;
    }
  }

  function removeGroup(key) {
    folders = folders.filter(({ name }) => `${name}/` !== key);
    removeFiles(({ path }) => (key.endsWith('/') ? path.startsWith(key) : path === key));
    tree.render();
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
    tree.render();
    await syncFolder(folder);
  }

  async function syncLoop() {
    if (closed) return;
    const start = Date.now();
    for (const folder of folders) {
      try {
        await syncFolder(folder);
      } catch (error) {
        status.textContent = `Could not read the folder: ${folder.name}`;
      }
    }
    // Big folders take longer to read. Check them less often.
    setTimeout(syncLoop, Math.max(SYNC_TIME, (Date.now() - start) * 10));
  }

  async function pickFolder() {
    if (!window.showDirectoryPicker) {
      folderInput.click();
      return;
    }
    try {
      await watchFolder(await window.showDirectoryPicker());
      status.textContent = HINT;
    } catch (error) {
      if (error.name !== 'AbortError') status.textContent = 'Could not read the folder.';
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
      status.textContent = HINT;
    } catch (error) {
      status.textContent = 'Could not read the dropped files.';
    }
  }

  function onPick(event) {
    addFiles([...event.target.files].map((file) => ({ path: file.webkitRelativePath || file.name, file })));
    event.target.value = '';
  }

  // --- For the panel ---

  function setLink(newLink) {
    link = newLink;
    queue = [];
    if (onAck) onAck();
    announce([...shared.values()]);
  }

  function onMessage(message) {
    if (message.t === 'get') {
      queue.push(message.id);
      sendQueue();
    } else if (message.t === 'ack') {
      acked = message.got;
      if (onAck) onAck();
    }
  }

  syncLoop();
  return {
    node,
    drop,
    onDrop,
    setLink,
    isActive: () => Boolean(link),
    onMessage,
    home: tree.home,
    close() {
      closed = true;
      folders = [];
    },
  };
}
