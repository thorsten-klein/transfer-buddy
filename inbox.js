// The files on the connected device. They are only sent after a tap on "Download".
function createInbox() {
  var ACK_SIZE = 256 * 1024;
  var TYPES = {
    epub: 'application/epub+zip',
    pdf: 'application/pdf',
    mobi: 'application/x-mobipocket-ebook',
    azw3: 'application/vnd.amazon.ebook',
    cbz: 'application/vnd.comicbook+zip',
    txt: 'text/plain'
  };
  var link = null;
  var files = {};
  var incoming = null;

  function listFiles() {
    return Object.keys(files).map(function (id) { return files[id]; });
  }

  var tree = createTree({
    getFiles: listFiles,
    getFolders: function () { return []; },
    folderNote: function () { return ''; },
    folderButton: function () { return null; },
    fileButton: function (file) {
      file.button = button('', function () { onButton(file); });
      updateButton(file);
      return file.button;
    },
    emptyText: 'No files yet. Add files on the other device.'
  });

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

  function setState(file, state) {
    file.state = state;
    updateButton(file);
  }

  function onButton(file) {
    if (file.state === 'ready') {
      save(file);
    } else if (link) {
      setState(file, 'waiting');
      link.send({ t: 'get', id: file.id });
    }
  }

  function remove(id) {
    if (files[id] && files[id].url) URL.revokeObjectURL(files[id].url);
    delete files[id];
  }

  function onMessage(message) {
    var file = files[message.id];
    if (message.t === 'add') {
      message.files.forEach(function (item) {
        files[item.id] = {
          id: item.id,
          path: String(item.path),
          size: Number(item.size),
          state: 'new',
          percent: 0
        };
      });
      tree.render();
    } else if (message.t === 'remove') {
      message.ids.forEach(remove);
      tree.render();
    } else if (message.t === 'start' && file) {
      file.percent = 0;
      setState(file, 'loading');
      incoming = { file: file, size: message.size, chunks: [], got: 0, acked: 0 };
      if (message.size === 0) finish();
    } else if (message.t === 'fail' && file) {
      setState(file, 'failed');
      incoming = null;
    }
  }

  function onChunk(chunk) {
    if (!incoming) return;
    incoming.chunks.push(chunk);
    incoming.got += chunk.byteLength;

    var done = incoming.got >= incoming.size;
    if (done || incoming.got - incoming.acked >= ACK_SIZE) {
      incoming.acked = incoming.got;
      link.send({ t: 'ack', got: incoming.got });
    }
    // Few screen updates. E-ink is slow.
    var percent = Math.floor(incoming.got / incoming.size * 10) * 10;
    if (percent !== incoming.file.percent) {
      incoming.file.percent = percent;
      updateButton(incoming.file);
    }
    if (done) finish();
  }

  function finish() {
    var file = incoming.file;
    var type = TYPES[file.path.split('.').pop().toLowerCase()] || 'application/octet-stream';
    file.url = URL.createObjectURL(new Blob(incoming.chunks, { type: type }));
    incoming = null;
    setState(file, 'ready');
    save(file);
  }

  function save(file) {
    var a = el('a');
    a.href = file.url;
    a.download = file.path.split('/').pop();
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }

  // A new link starts with an empty list. The other device sends its files again.
  function setLink(newLink) {
    link = newLink;
    incoming = null;
    if (link) {
      Object.keys(files).forEach(remove);
      tree.render();
      return;
    }
    listFiles().forEach(function (file) {
      if (file.state === 'waiting' || file.state === 'loading') setState(file, 'failed');
    });
  }

  return {
    node: tree.node,
    home: tree.home,
    setLink: setLink,
    onMessage: onMessage,
    onChunk: onChunk,
    close: function () { Object.keys(files).forEach(remove); }
  };
}
