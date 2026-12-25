// The linked devices. A link stays until one side removes it.
// One side (the "guest") always calls the other one (the "host").
// options: onChange(), onLinked(), onOpen(), onProblem(), onNotice(text)
function createLinks(options) {
  const STORE = 'transfer-buddy';
  const RETRY_TIMES = [1000, 2000, 4000, 8000, 15000, 30000, 60000];
  const CALL_TIMEOUT = 10000;
  const ANSWER_TIMEOUT = 4000; // After the connection is open.
  const JOIN_TIME = 8000; // The other device may still be getting ready.
  const REACH_TIME = 12000; // After a tap on "Connect", show a problem at the latest now.
  const OTHER_ROUTE_TIME = 3000; // One route did not find the device. Give the others a bit more time.
  const CODE_TIME = 20000; // The code still works this long for a device that was just linked.

  const saved = loadState(STORE) || { address: randomId() + randomId(), links: [] };
  // Saved: { secret, name, ownName, renamed, address, isHost, paused }. The rest lives only in this page.
  // name: shown here. ownName: how the other device calls itself. renamed: the user chose the name.
  const links = [];
  const calls = new Set();
  let home = null; // Station with the lasting address.
  let codeStation = null;
  let stopped = false;

  function save() {
    saveState(STORE, {
      address: saved.address,
      links: links.map(({ secret, name, ownName, renamed, address, isHost, paused }) => (
        { secret, name, ownName, renamed, address, isHost, paused })),
    });
  }

  const say = (conn, message) => conn.send(JSON.stringify(message));
  // Give the last message time to leave.
  const closeSoon = (conn) => setTimeout(() => conn.close(), 500);

  // --- Links ---

  function addLink(data) {
    // wanted: the user tapped "Connect". asking: the user is waiting for the result.
    const link = { ...data, conn: null, call: null, timer: 0, retries: 0, idle: false, wanted: false, asking: false, askTimer: 0 };
    link.panel = createPanel({
      name: link.name,
      onConnect: () => connect(link),
      onDisconnect: () => disconnect(link),
      onUnlink: () => unlink(link),
      onRename: (name) => rename(link, name),
    });
    links.push(link);
    showState(link);
    save();
    options.onChange();
    return link;
  }

  function freeName(name, self) {
    const base = String(name || 'Device').slice(0, NAME_LENGTH);
    let result = base;
    for (let i = 2; links.some((link) => link !== self && link.name === result); i++) result = `${base} ${i}`;
    return result;
  }

  // An empty name brings back the device's own name.
  function rename(link, text) {
    const name = text.trim();
    link.renamed = Boolean(name);
    setName(link, name || link.ownName || link.name);
  }

  function setName(link, name) {
    link.name = freeName(name, link);
    link.panel.setName(link.name);
    save();
  }

  // The other device told its own name. A name chosen here stays.
  function onOwnName(link, name) {
    if (!name || name === link.ownName) return;
    link.ownName = String(name).slice(0, NAME_LENGTH);
    if (link.renamed) save();
    else setName(link, link.ownName);
  }

  function removeLink(link) {
    const index = links.indexOf(link);
    if (index < 0) return;
    links.splice(index, 1);
    stopCalling(link);
    stopAsking(link);
    link.conn = null;
    link.panel.close();
    save();
    options.onChange();
  }

  function showState(link) {
    let state = 'off';
    if (link.conn) state = 'on';
    else if (link.asking) state = 'asking';
    else if (!link.paused && !link.idle) state = 'waiting';
    link.panel.setState(state);
  }

  // --- Buttons ---

  function connect(link) {
    link.paused = false;
    link.idle = false;
    link.retries = 0;
    link.wanted = true;
    link.asking = true;
    link.panel.setProblem('');
    giveUpAfter(link, REACH_TIME, 'no-answer');
    save();
    showState(link);
    if (link.isHost) knock(link, false);
    else callLink(link, false);
  }

  function giveUpAfter(link, time, reason) {
    clearTimeout(link.askTimer);
    link.askTimer = setTimeout(() => showProblem(link, reason), time);
  }

  function stopAsking(link) {
    clearTimeout(link.askTimer);
    link.asking = false;
  }

  // Tell the user why "Connect" did not work. It still goes on in the background.
  function showProblem(link, reason) {
    if (!link.asking) return;
    stopAsking(link);
    showState(link);
    let text = `No answer from ${link.name}. Please open the website in the browser of that device. Is it open already? Then reload it.`;
    if (!home.isOpen()) text = 'The connection servers are not reachable. Please check the internet connection of this device.';
    else if (reason === 'not-found') text = `Please open the website in the browser of the device ${link.name}.`;
    link.panel.setProblem(text);
  }

  // A server does not know this address. So the page is not open there.
  function onMissing(address) {
    [...calls].filter((item) => item.id === address).forEach((item) => item.onNotFound());
    links.filter((link) => link.asking && link.address === address).forEach((link) => {
      giveUpAfter(link, home.getPeers().length > 1 ? OTHER_ROUTE_TIME : 0, 'not-found');
    });
  }

  function disconnect(link) {
    link.paused = true;
    save();
    stopCalling(link);
    drop(link, { t: 'bye' });
  }

  function unlink(link) {
    drop(link, { t: 'unlink' });
    removeLink(link);
  }

  // --- One connection per link ---

  function attach(link, conn) {
    const old = link.conn;
    stopCalling(link);
    stopAsking(link);
    link.wanted = false;
    link.panel.setProblem('');
    link.conn = conn;
    link.paused = false;
    link.idle = false;
    link.retries = 0;
    if (old && old !== conn) {
      say(old, { t: 'replaced' });
      closeSoon(old);
    }
    save();
    showState(link);
    link.panel.connect(conn);
  }

  // Say why first. Some browsers notice a closed connection very late.
  function drop(link, message) {
    const conn = link.conn;
    link.conn = null;
    if (conn) {
      say(conn, message);
      closeSoon(conn);
    }
    link.panel.lost();
    showState(link);
  }

  function onLost(link) {
    link.conn = null;
    link.panel.lost();
    showState(link);
    callLater(link);
  }

  function onData(link, conn, message, data) {
    if (link.conn !== conn) return;
    if (!message) {
      link.panel.onData(null, data);
    } else if (message.t === 'bye' || message.t === 'replaced') {
      // The other side does not want a connection now.
      link.idle = true;
      conn.close();
      if (link.conn) onLost(link);
    } else if (message.t === 'away') {
      onLost(link);
      conn.close();
    } else if (message.t === 'name') {
      onOwnName(link, message.name);
    } else if (message.t === 'unlink') {
      options.onNotice(`${link.name} was unlinked by the other device.`);
      conn.close();
      removeLink(link);
    } else {
      link.panel.onData(message);
    }
  }

  // --- Calling another device ---

  // Try all open routes. handlers: onAnswer(conn, message, setReceiver), onFail(reason)
  function call(id, hi, handlers) {
    const peers = home.getPeers();
    const current = { id, cancel, onNotFound };
    let conn = null;
    let timer = 0;
    let asking = 0;
    let done = false;
    let notFound = false;
    let again = true;

    function stopTry() {
      clearTimeout(timer);
      clearInterval(asking);
      const old = conn;
      conn = null;
      if (old) old.close();
    }

    function cancel() {
      done = true;
      calls.delete(current);
      stopTry();
    }

    function onNotFound() {
      notFound = true;
      nextPeer();
    }

    function nextPeer() {
      if (done) return;
      stopTry();
      peers.shift();
      again = true;
      if (peers.length) {
        tryPeer();
      } else {
        cancel();
        handlers.onFail(notFound ? 'not-found' : 'no-answer');
      }
    }

    function tryPeer() {
      const mine = peers[0].connect(ID_PREFIX + id, { reliable: true, serialization: 'raw' });
      if (!mine) {
        nextPeer();
        return;
      }
      conn = mine;
      const early = [];
      let receiver = null;
      timer = setTimeout(nextPeer, CALL_TIMEOUT);

      mine.on('open', () => {
        if (conn !== mine) return;
        // The first message can get lost. So ask until there is an answer.
        const ask = () => say(mine, { t: 'hi', name: deviceName(), ...hi });
        ask();
        asking = setInterval(ask, 1000);
        clearTimeout(timer);
        timer = setTimeout(() => {
          // Some connections open but carry no messages. Then try a new one, once.
          if (!again) {
            nextPeer();
            return;
          }
          stopTry();
          again = false;
          tryPeer();
        }, ANSWER_TIMEOUT);
      });
      mine.on('data', (data) => {
        const message = typeof data === 'string' ? JSON.parse(data) : null;
        if (receiver) {
          if (!message || message.t !== 'hello') receiver.onData(message, data);
          return;
        }
        if (conn !== mine) return;
        if (message && message.t === 'hello') {
          conn = null; // Keep it open.
          cancel();
          handlers.onAnswer(mine, message, (newReceiver) => { receiver = newReceiver; });
          early.forEach((args) => receiver.onData(...args));
        } else if (message && ['refused', 'off', 'unknown'].includes(message.t)) {
          cancel();
          handlers.onFail(message.t);
        } else {
          early.push([message, data]); // Came before the "hello".
        }
      });
      mine.on('close', () => {
        if (receiver) receiver.onClose();
        else if (conn === mine) nextPeer();
      });
    }

    calls.add(current);
    if (peers.length) {
      tryPeer();
    } else {
      setTimeout(nextPeer);
    }
    return current;
  }

  function connectTo(link, conn, setReceiver) {
    setReceiver({
      onData: (message, data) => onData(link, conn, message, data),
      onClose: () => { if (link.conn === conn) onLost(link); },
    });
    attach(link, conn);
  }

  function callLink(link, auto) {
    if (link.isHost || link.conn) return;
    if (link.call && auto) return;
    stopCalling(link);
    if (!home.isOpen()) return; // Goes on as soon as a server answers.
    link.call = call(link.address, { secret: link.secret, auto: auto && !link.wanted }, {
      onAnswer: (conn, message, setReceiver) => {
        link.call = null;
        onOwnName(link, message.name);
        connectTo(link, conn, setReceiver);
      },
      onFail: (reason) => {
        link.call = null;
        if (reason === 'unknown') {
          options.onNotice(`${link.name} was unlinked by the other device.`);
          removeLink(link);
          return;
        }
        if (reason === 'off') {
          link.idle = true;
          link.panel.setProblem(''); // The page is open there now.
        }
        showProblem(link, reason);
        showState(link);
        callLater(link);
      },
    });
  }

  function callLater(link) {
    clearTimeout(link.timer);
    if (stopped || link.isHost || link.paused || link.idle || !links.includes(link)) return;
    link.timer = setTimeout(() => callLink(link, true), RETRY_TIMES[Math.min(link.retries, RETRY_TIMES.length - 1)]);
    link.retries++;
  }

  function stopCalling(link) {
    clearTimeout(link.timer);
    if (link.call) link.call.cancel();
    link.call = null;
  }

  // The host asks the guest to call now.
  function knock(link, auto) {
    home.getPeers().forEach((peer) => {
      const conn = peer.connect(ID_PREFIX + link.address, { serialization: 'raw', metadata: { knock: true, auto } });
      if (conn) setTimeout(() => conn.close(), 5000);
    });
  }

  function reachAll() {
    if (stopped || !home || !home.isOpen()) return;
    links.filter((link) => !link.conn && !link.paused && !link.idle).forEach((link) => {
      link.retries = 0;
      if (link.isHost) knock(link, !link.wanted);
      else callLink(link, true);
    });
  }

  // --- Being called ---

  function onKnock(conn) {
    const link = links.find((other) => !other.isHost && ID_PREFIX + other.address === conn.peer);
    const { auto } = conn.metadata;
    setTimeout(() => conn.close(), 1000);
    if (!link || link.conn || link.call || (auto && link.paused)) return;
    link.paused = false;
    link.idle = false;
    showState(link);
    callLink(link, auto);
  }

  function onConnection(conn, station) {
    if (conn.metadata && conn.metadata.knock) {
      onKnock(conn);
      return;
    }
    let link = null;

    // A device only counts after its first message.
    function onHi(hi) {
      const secret = String(hi.secret);
      const known = links.find((other) => other.isHost && other.secret === secret);
      const byCode = station !== home;
      let refusal = '';
      if (!known && !byCode) refusal = 'unknown';
      // Only accept a new device while the code is on the screen.
      else if (!known && station !== codeStation) refusal = 'refused';
      else if (known && known.paused && hi.auto) refusal = 'off';
      if (refusal) {
        say(conn, { t: refusal });
        setTimeout(() => conn.close(), 5000);
        return;
      }
      const isNew = !link;
      if (isNew) {
        link = known || addLink({
          secret,
          name: freeName(hi.name),
          ownName: hi.name,
          address: conn.peer.slice(ID_PREFIX.length),
          isHost: true,
          paused: false,
        });
        if (known) onOwnName(link, hi.name);
        else options.onLinked();
      }
      say(conn, { t: 'hello', name: deviceName(), address: saved.address });
      if (isNew) attach(link, conn);
    }

    conn.on('data', (data) => {
      const message = typeof data === 'string' ? JSON.parse(data) : null;
      if (message && message.t === 'hi') onHi(message);
      else if (link) onData(link, conn, message, data);
    });
    conn.on('close', () => {
      if (link && link.conn === conn) onLost(link);
    });
  }

  // --- Stations ---

  function openStation(id, more) {
    const station = createStation({
      id,
      onConnection: (conn) => onConnection(conn, station),
      onOpen() {},
      onProblem() {},
      onTaken() {},
      onNotFound: onMissing,
      ...more,
    });
    return station;
  }

  function ensureHome() {
    if (!home) home = openStation(saved.address, { onOpen: reachAll });
  }

  function showCode(code) {
    ensureHome();
    hideCode();
    codeStation = openStation(code, {
      onOpen: options.onOpen,
      onProblem: () => { if (codeStation && !codeStation.isOpen()) options.onProblem(); },
      onTaken: options.onTaken,
    });
  }

  function hideCode() {
    const old = codeStation;
    codeStation = null;
    if (old) setTimeout(old.retire, CODE_TIME);
  }

  // Link to the device that shows this code.
  function join(code, onDone) {
    ensureHome();
    const secret = randomId() + randomId();
    const start = Date.now();
    let current = null;
    let timer = 0;
    (function begin() {
      if (!home.isOpen() && Date.now() - start < CALL_TIMEOUT) {
        timer = setTimeout(begin, 200);
        return;
      }
      current = call(code, { secret }, {
        onAnswer: (conn, message, setReceiver) => {
          const link = addLink({
            secret,
            name: freeName(message.name),
            ownName: message.name,
            address: String(message.address),
            isHost: false,
            paused: false,
          });
          connectTo(link, conn, setReceiver);
          onDone('');
        },
        onFail: (reason) => {
          if (reason === 'not-found' && Date.now() - start < JOIN_TIME) timer = setTimeout(begin, 2000);
          else onDone(reason);
        },
      });
    }());
    return () => {
      clearTimeout(timer);
      if (current) current.cancel();
    };
  }

  function stop() {
    stopped = true;
    links.forEach((link) => {
      stopCalling(link);
      stopAsking(link);
      if (link.conn) say(link.conn, { t: 'away' });
      link.conn = null;
      link.panel.lost();
      link.idle = true;
      showState(link);
    });
    if (home) home.close();
    if (codeStation) codeStation.close();
  }

  saved.links.forEach(addLink);
  save();
  if (links.length) ensureHome();
  // For example after the device was asleep.
  window.addEventListener('online', reachAll);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) reachAll(); });

  return {
    showCode,
    hideCode,
    join,
    stop,
    // The name of this device changed.
    sendName: () => links.forEach(({ conn }) => { if (conn) say(conn, { t: 'name', name: deviceName() }); }),
    isCodeOpen: () => Boolean(codeStation && codeStation.isOpen()),
    getAll: () => links,
  };
}
