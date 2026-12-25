#!/usr/bin/env bash
# Serve the site on port 8077 (set PORT to change it).
# Prints the network address, to open the site on the e-reader,
# and a QR code of it, to open the site on a phone.
# The server listens on all network interfaces, so other devices in the
# same network can open the site.
set -euo pipefail
cd "$(dirname "$0")"
PORT="${PORT:-8077}"

# Address the e-reader in the same network can reach.
lan_ip() {
  if grep -qi microsoft /proc/sys/kernel/osrelease 2>/dev/null; then
    # WSL: the Windows address (WSL's own address is internal in NAT mode).
    timeout 20 powershell.exe -NoProfile -Command \
      "Get-NetIPConfiguration | Where-Object { \$_.IPv4DefaultGateway -and \$_.NetAdapter.Status -eq 'Up' } | ForEach-Object { \$_.IPv4Address.IPAddress }" \
      2>/dev/null | tr -d '\r' | head -n 1
  elif command -v ip >/dev/null; then
    ip route get 1.1.1.1 2>/dev/null | awk '{ for (i = 1; i < NF; i++) if ($i == "src") print $(i + 1) }'
  else
    ipconfig getifaddr en0 2>/dev/null || true  # macOS
  fi
}

# QR code in the terminal: two modules per character, fixed black/white
# colours so it scans on light and dark terminals.
# Always QR version 3, level L, mask 0. It holds up to 53 bytes.
print_qr() {
  python3 - "$1" <<'PY'
import sys

SIZE, DATA, ECC, QUIET = 29, 55, 15, 2
FORMAT = 0b111011111000100  # Level L, mask 0

text = sys.argv[1].encode()
if len(text) > DATA - 2:
    sys.exit(0)  # Too long. The address is printed anyway.

# Data: byte mode, length, text, end mark, padding.
bits = f'0100{len(text):08b}' + ''.join(f'{b:08b}' for b in text) + '0000'
data = [int(bits[i:i + 8], 2) for i in range(0, len(bits), 8)]
data += [(0xEC, 0x11)[i % 2] for i in range(DATA - len(data))]

# Reed-Solomon error correction.
def mul(a, b):
    result = 0
    while b:
        if b & 1:
            result ^= a
        a = a << 1 ^ (0x11D if a & 0x80 else 0)
        b >>= 1
    return result

poly, root = [1], 1
for _ in range(ECC):
    poly = [a ^ mul(b, root) for a, b in zip(poly + [0], [0] + poly)]
    root = mul(root, 2)
rest = data + [0] * ECC
for i in range(DATA):
    factor = rest[i]
    for j, p in enumerate(poly):
        rest[i + j] ^= mul(p, factor)
stream = ''.join(f'{b:08b}' for b in data + rest[DATA:]) + '0' * 7

# Fixed patterns. grid maps (x, y) to dark or light.
grid = {}
for i in range(SIZE):
    grid[i, 6] = grid[6, i] = i % 2 == 0
for cx, cy in (3, 3), (SIZE - 4, 3), (3, SIZE - 4):
    for x in range(max(cx - 4, 0), min(cx + 5, SIZE)):
        for y in range(max(cy - 4, 0), min(cy + 5, SIZE)):
            grid[x, y] = max(abs(x - cx), abs(y - cy)) not in (2, 4)
for x in range(20, 25):
    for y in range(20, 25):
        grid[x, y] = max(abs(x - 22), abs(y - 22)) != 1
near = [(8, y) for y in (0, 1, 2, 3, 4, 5, 7, 8)] + [(x, 8) for x in (7, 5, 4, 3, 2, 1, 0)]
far = [(SIZE - 1 - i, 8) for i in range(8)] + [(8, SIZE - 7 + i) for i in range(7)]
for i in range(15):
    grid[near[i]] = grid[far[i]] = bool(FORMAT >> i & 1)
grid[8, SIZE - 8] = True

# Data runs in a zigzag, two columns at a time, from the right.
pos, up = 0, True
for right in [*range(SIZE - 1, 6, -2), 5, 3, 1]:
    for y in range(SIZE - 1, -1, -1) if up else range(SIZE):
        for x in (right, right - 1):
            if (x, y) not in grid:
                grid[x, y] = (stream[pos] == '1') != ((x + y) % 2 == 0)
                pos += 1
    up = not up

def colour(x, y):
    return 0 if grid.get((x, y)) else 15  # 256-colour black / white

for y in range(-QUIET, SIZE + QUIET, 2):
    print(''.join(f'\x1b[38;5;{colour(x, y)};48;5;{colour(x, y + 1)}m\u2580'
                  for x in range(-QUIET, SIZE + QUIET)) + '\x1b[0m')
PY
}

IP="$(lan_ip || true)"
echo "On this PC:       http://localhost:$PORT/send.html"
if [[ -n "$IP" ]]; then
  # Plain HTTP on purpose: a local test server, http.server has no TLS.
  URL="http://$IP:$PORT/"
  echo "On your e-reader: $URL (same network)"  # NOSONAR
  echo "On your phone, scan this:"
  print_qr "$URL" || true
  # WSL in NAT mode: Windows must forward the port to WSL (once, as admin).
  if grep -qi microsoft /proc/sys/kernel/osrelease 2>/dev/null; then
    WSL_IP="$(hostname -I | awk '{ print $1 }')"
    if [[ "$WSL_IP" != "$IP" ]] \
      && ! netsh.exe interface portproxy show v4tov4 2>/dev/null | tr -d '\r' | grep -E "^\S+\s+$PORT\s+$WSL_IP\s+$PORT\b" >/dev/null; then
      echo
      echo "WSL: other devices can not reach this server yet. Run once in an admin PowerShell"
      echo "(again after the WSL address changes, e.g. after a reboot):"
      echo "  netsh interface portproxy add v4tov4 listenaddress=0.0.0.0 listenport=$PORT connectaddress=$WSL_IP connectport=$PORT"
      echo "  New-NetFirewallRule -DisplayName 'Transfer Buddy $PORT' -Direction Inbound -Protocol TCP -LocalPort $PORT -RemoteAddress LocalSubnet -Action Allow"
    fi
  fi
fi
echo
# No caching: devices always load the current files.
exec python3 - "$PORT" <<'PY'
import sys
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

class NoCache(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

ThreadingHTTPServer(('0.0.0.0', int(sys.argv[1])), NoCache).serve_forever()
PY
