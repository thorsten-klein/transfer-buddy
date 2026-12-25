// Shows files as folders to open. Used for the own files and the other device's files.
// options: getFiles() -> [{ path, size }], getFolders() -> extra folder names,
//          fileButton(file), folderButton(name), folderNote(name), emptyText
function createTree(options) {
  var PAGE_SIZE = 50;
  var node = el('div', 'tree');
  var path = '';
  var limit = PAGE_SIZE;

  // Get the folders and files directly inside the open folder.
  function listItems(files) {
    var folders = {}; // The '/' keeps names like "constructor" safe.
    var items = [];
    if (!path) options.getFolders().forEach(function (name) { folders['/' + name] = { count: 0, size: 0 }; });
    files.forEach(function (file) {
      if (file.path.indexOf(path) !== 0) return;
      var rest = file.path.slice(path.length);
      var slash = rest.indexOf('/');
      if (slash < 0) {
        items.push({ name: rest, file: file });
        return;
      }
      var key = '/' + rest.slice(0, slash);
      var folder = folders[key] = folders[key] || { count: 0, size: 0 };
      folder.count++;
      folder.size += file.size;
    });
    function byName(a, b) { return a.name.localeCompare(b.name); }
    return Object.keys(folders).map(function (key) {
      return { name: key.slice(1), folder: folders[key] };
    }).sort(byName).concat(items.sort(byName));
  }

  function open(newPath) {
    path = newPath;
    limit = PAGE_SIZE;
    render();
  }

  function renderItem(item) {
    var row = el('li');
    var action;
    if (item.folder) {
      var details = [item.folder.count + (item.folder.count === 1 ? ' file' : ' files'), formatSize(item.folder.size)];
      var note = !path && options.folderNote(item.name);
      if (note) details.push(note);
      var folder = button('', function () { open(path + item.name + '/'); }, 'folder');
      folder.appendChild(el('span', 'folder-icon'));
      folder.appendChild(info(item.name, details.join(', ')));
      row.appendChild(folder);
      action = !path && options.folderButton(item.name);
    } else {
      row.appendChild(cover(item.name));
      row.appendChild(info(item.name, formatSize(item.file.size)));
      action = options.fileButton(item.file, !path);
    }
    if (action) row.appendChild(action);
    return row;
  }

  function render() {
    var files = options.getFiles();
    var items = listItems(files);
    // Leave a folder that is gone.
    if (!items.length && path && files.length) {
      path = '';
      items = listItems(files);
    }
    node.textContent = '';
    if (!items.length) {
      node.appendChild(el('p', 'hint', options.emptyText));
      return;
    }
    if (path) {
      var up = el('div', 'path');
      up.appendChild(button('Back', function () { open(path.replace(/[^\/]*\/$/, '')); }));
      up.appendChild(el('span', 'name', path.slice(0, -1).split('/').join(' / ')));
      node.appendChild(up);
    }
    var list = el('ul', 'list');
    items.slice(0, limit).forEach(function (item) { list.appendChild(renderItem(item)); });
    node.appendChild(list);
    if (items.length > limit) {
      node.appendChild(button('Show more', function () {
        limit += PAGE_SIZE;
        render();
      }, 'more'));
    }
  }

  render();
  return { node: node, render: render, home: function () { open(''); } };
}
