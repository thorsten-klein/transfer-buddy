// A second way for the devices to find each other, without the PeerJS server.
// Uses public MQTT relays. They pass on short messages, never files.
// Each device listens on its own topic. Topic and key are made from its address,
// so only devices that know the address can send to it or read it.
// For PeerJS this looks like a normal connection to its own server.
(function () {
  var RELAYS = ['wss://broker.emqx.io:8084/mqtt', 'wss://broker.hivemq.com:8884/mqtt'];
  var FAKE_HOST = 'relay.invalid'; // Never a real address.
  var KEY_ROUNDS = 200000; // Makes guessing a short code slow.
  var LONG_ID = 40; // Long addresses can't be guessed. They need no slow key.
  var PING_TIME = 25000;
  var OPEN_TIMEOUT = 10000;

  var NativeWebSocket = window.WebSocket;

  function utf8(text) {
    return new TextEncoder().encode(text);
  }

  function join(parts) {
    var size = parts.reduce(function (sum, part) { return sum + part.length; }, 0);
    var result = new Uint8Array(size);
    var pos = 0;
    parts.forEach(function (part) {
      result.set(part, pos);
      pos += part.length;
    });
    return result;
  }

  function randomText() {
    var bytes = crypto.getRandomValues(new Uint8Array(12));
    return Array.prototype.map.call(bytes, function (b) { return (b + 256).toString(16).slice(1); }).join('');
  }

  // --- MQTT 3.1.1, only the parts needed here ---

  function mqttText(text) {
    var bytes = utf8(text);
    return join([[bytes.length >> 8, bytes.length & 255], bytes]);
  }

  function mqttPacket(type, parts) {
    var body = join(parts);
    var head = [type];
    var size = body.length;
    do {
      head.push(size % 128 | (size > 127 ? 128 : 0));
      size = Math.floor(size / 128);
    } while (size > 0);
    return join([head, body]);
  }

  // Take the first full packet from the bytes. Returns null if it is not complete.
  function readPacket(bytes) {
    var size = 0;
    var pos = 1;
    var byte;
    do {
      if (pos >= bytes.length) return null;
      byte = bytes[pos];
      size += (byte & 127) * Math.pow(128, pos - 1);
      pos++;
    } while (byte & 128);
    if (bytes.length < pos + size) return null;
    return { type: bytes[0] >> 4, body: bytes.slice(pos, pos + size), rest: bytes.slice(pos + size) };
  }

  // One relay. Calls onReady, onData(bytes) and onEnd.
  function openRelay(url, topic, onReady, onData, onEnd) {
    var socket = new NativeWebSocket(url, 'mqtt');
    var buffer = new Uint8Array(0);
    socket.binaryType = 'arraybuffer';
    socket.onopen = function () {
      // Clean session, 60 seconds keep-alive.
      socket.send(mqttPacket(0x10, [mqttText('MQTT'), [4, 2, 0, 60], mqttText('tb' + randomText().slice(0, 20))]));
    };
    socket.onmessage = function (event) {
      buffer = join([buffer, new Uint8Array(event.data)]);
      var packet;
      while ((packet = readPacket(buffer))) {
        buffer = packet.rest;
        if (packet.type === 2 && packet.body[1] === 0) {
          socket.send(mqttPacket(0x82, [[0, 1], mqttText(topic), [0]]));
        } else if (packet.type === 9) {
          onReady();
        } else if (packet.type === 3) {
          onData(packet.body.slice(2 + packet.body[0] * 256 + packet.body[1]));
        }
      }
    };
    socket.onclose = onEnd;
    var ping = setInterval(function () {
      if (socket.readyState === 1) socket.send(mqttPacket(0xC0, []));
    }, PING_TIME);
    return {
      publish: function (item) {
        if (socket.readyState === 1) socket.send(mqttPacket(0x30, [mqttText(item.topic), item.bytes]));
      },
      close: function () {
        clearInterval(ping);
        socket.onclose = null;
        socket.close();
      }
    };
  }

  // --- Encryption ---

  var knownKeys = {};

  function getKeys(id) {
    knownKeys[id] = knownKeys[id] || makeKeys(id);
    return knownKeys[id];
  }

  function makeKeys(id) {
    return crypto.subtle.importKey('raw', utf8(id), 'PBKDF2', false, ['deriveBits']).then(function (base) {
      var how = { name: 'PBKDF2', hash: 'SHA-256', salt: utf8('transfer-buddy'), iterations: id.length > LONG_ID ? 1 : KEY_ROUNDS };
      return crypto.subtle.deriveBits(how, base, 384);
    }).then(function (bits) {
      var bytes = new Uint8Array(bits);
      var name = Array.prototype.map.call(bytes.slice(32), function (b) { return (b + 256).toString(16).slice(1); }).join('');
      return crypto.subtle.importKey('raw', bytes.slice(0, 32), 'AES-GCM', false, ['encrypt', 'decrypt']).then(function (key) {
        return { key: key, topic: 'transfer-buddy/' + name };
      });
    });
  }

  function encrypt(key, value) {
    var iv = crypto.getRandomValues(new Uint8Array(12));
    return crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv }, key, utf8(JSON.stringify(value))).then(function (data) {
      return join([iv, new Uint8Array(data)]);
    });
  }

  function decrypt(key, bytes) {
    return crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12) }, key, bytes.slice(12)).then(function (data) {
      return JSON.parse(new TextDecoder().decode(data));
    });
  }

  // --- Looks like a WebSocket to the PeerJS server ---

  function RelaySocket(url) {
    var self = this;
    var query = new URL(url).searchParams;
    var ownId = query.get('id');
    var seen = {};
    var sent = [];
    var relays = [];
    var ended = 0;
    var keys = null;
    var work = Promise.resolve(); // Keeps the messages in order.
    var timer = setTimeout(function () { if (self.readyState === 0) end(); }, OPEN_TIMEOUT);

    self.readyState = 0;
    self.onopen = self.onmessage = self.onclose = null;

    function isFresh(item) {
      return Date.now() - item.time < 20000;
    }

    function emit(message) {
      if (self.readyState === 1 && self.onmessage) self.onmessage({ data: JSON.stringify(message) });
    }

    function stop() {
      clearTimeout(timer);
      self.readyState = 3;
      relays.forEach(function (relay) { relay.close(); });
    }

    function end() {
      if (self.readyState === 3) return;
      stop();
      if (self.onclose) self.onclose({});
    }

    function onData(bytes) {
      work = work.then(function () { return decrypt(keys.key, bytes); }).then(function (envelope) {
        // Each message comes once per relay. Use the first one.
        if (envelope.message.dst !== ownId || seen[envelope.id]) return;
        seen[envelope.id] = true;
        emit(envelope.message);
      }).catch(function () {}); // Not from us. Ignore it.
    }

    self.send = function (text) {
      var message = JSON.parse(text);
      if (message.type === 'HEARTBEAT' || !message.dst) return;
      message.src = ownId;
      work = work.then(function () {
        return getKeys(message.dst);
      }).then(function (target) {
        return encrypt(target.key, { id: randomText(), message: message }).then(function (bytes) {
          var item = { topic: target.topic, bytes: bytes, time: Date.now() };
          sent = sent.filter(isFresh).concat(item);
          relays.forEach(function (relay) { if (relay.ready) relay.publish(item); });
        });
      }).catch(function () {});
    };
    self.close = stop;

    getKeys(ownId).then(function (result) {
      if (self.readyState === 3) return;
      keys = result;
      RELAYS.forEach(function (address) {
        var relay = openRelay(address, keys.topic, function () {
          relay.ready = true;
          // This relay is late. Send it the last messages too.
          sent.filter(isFresh).forEach(relay.publish);
          if (self.readyState !== 0) return;
          clearTimeout(timer);
          self.readyState = 1;
          if (self.onopen) self.onopen({});
          emit({ type: 'OPEN' });
        }, onData, function () {
          relay.ready = false;
          ended++;
          if (ended === RELAYS.length) end();
        });
        relays.push(relay);
      });
    }).catch(end);
  }

  function PatchedWebSocket(url, protocols) {
    if (new URL(url).hostname === FAKE_HOST) return new RelaySocket(url);
    return protocols === undefined ? new NativeWebSocket(url) : new NativeWebSocket(url, protocols);
  }
  PatchedWebSocket.prototype = NativeWebSocket.prototype;
  ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED'].forEach(function (name, i) { PatchedWebSocket[name] = i; });

  // Encryption needs https (or localhost).
  window.canUseRelays = typeof TextEncoder !== 'undefined' && !!(window.crypto && crypto.subtle);
  if (window.canUseRelays) window.WebSocket = PatchedWebSocket;

  window.RELAY_OPTIONS = { host: FAKE_HOST, port: 443, path: '/', secure: true };
})();
