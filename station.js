// One address where other devices can find this page.
// Uses all routes at once (PeerJS and public relays). One working route is enough.
// options: id, onConnection(conn), onOpen(), onProblem(), onTaken(), onNotFound(id)
function createStation(options) {
  const FIRST_DELAY = 2000;
  const MAX_DELAY = 60000; // Wait longer each time, to be kind to the servers.
  const OPEN_TIMEOUT = 15000;
  let closed = false;

  const routes = getRoutes().map((peerOptions) => ({ peerOptions, peer: null, timer: 0, delay: FIRST_DELAY }));

  function start(route) {
    const peer = new Peer(ID_PREFIX + options.id, route.peerOptions);
    route.peer = peer;
    waitForOpen(route);
    peer.on('open', () => {
      clearTimeout(route.timer);
      route.delay = FIRST_DELAY;
      options.onOpen();
    });
    peer.on('connection', options.onConnection);
    // The server is gone. Open connections still work.
    peer.on('disconnected', () => retryLater(route));
    peer.on('close', () => retryLater(route));
    peer.on('error', (error) => {
      if (error.type === 'peer-unavailable') {
        options.onNotFound(error.message.split(ID_PREFIX).pop());
        return;
      }
      lastError = error.type;
      if (error.type === 'unavailable-id') options.onTaken();
    });
  }

  function waitForOpen(route) {
    clearTimeout(route.timer);
    route.timer = setTimeout(() => {
      if (!route.peer.open) route.peer.disconnect();
      retryLater(route);
    }, OPEN_TIMEOUT);
  }

  function retryLater(route) {
    if (closed) return;
    options.onProblem();
    clearTimeout(route.timer);
    route.timer = setTimeout(() => {
      route.delay = Math.min(route.delay * 2, MAX_DELAY);
      if (route.peer.destroyed) {
        start(route);
      } else if (route.peer.disconnected) {
        waitForOpen(route);
        route.peer.reconnect();
      }
    }, route.delay);
  }

  function stop(action) {
    closed = true;
    routes.forEach((route) => {
      clearTimeout(route.timer);
      action(route.peer);
    });
  }

  routes.forEach(start);
  return {
    getPeers: () => routes.map(({ peer }) => peer).filter((peer) => peer.open),
    isOpen: () => routes.some(({ peer }) => peer.open),
    close: () => stop((peer) => peer.destroy()),
    // Can not be found any more, but open connections go on.
    retire: () => stop((peer) => peer.disconnect()),
  };
}
