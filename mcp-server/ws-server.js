// Zero-dependency RFC 6455 WebSocket Server bound strictly to 127.0.0.1
// Security controls:
// - Rejects any web Origin header (only allows chrome-extension://<32-char-id> or absent Origin for CLI/Node tests) with HTTP 403.
// - Authenticates every upgrade request via constant-time VEST_MCP_TOKEN comparison.
// - Enforces a strict max WebSocket payload size (default 1 MiB), closing with RFC 6455 code 1009 if exceeded.
import crypto from 'node:crypto';
import http from 'node:http';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const CHROME_EXT_ORIGIN_RE = /^chrome-extension:\/\/[a-p]{32}$/i;

export const MAX_WS_PAYLOAD_BYTES = 1024 * 1024; // 1 MiB

export function isAllowedWsOrigin(originHeader) {
  // Non-browser CLI / Node test clients omit Origin; token auth still applies.
  if (originHeader === undefined || originHeader === null || originHeader === '') {
    return true;
  }
  if (typeof originHeader !== 'string') return false;
  return CHROME_EXT_ORIGIN_RE.test(originHeader.trim());
}

export function constantTimeTokenEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function encodeWsFrame(payloadBuf, opcode = 0x1) {
  const len = payloadBuf.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payloadBuf]);
}

export function encodeWsCloseFrame(code = 1000, reason = '') {
  const reasonBuf = Buffer.from(String(reason || ''), 'utf8');
  const body = Buffer.alloc(2 + reasonBuf.length);
  body.writeUInt16BE(code, 0);
  reasonBuf.copy(body, 2);
  return encodeWsFrame(body, 0x8);
}

function createFrameDecoder(onFrame, { maxPayloadBytes = MAX_WS_PAYLOAD_BYTES, onOversize = () => {} } = {}) {
  let buffer = Buffer.alloc(0);
  let closed = false;

  let fragments = [];
  let fragmentBytes = 0;
  let fragmentOpcode = null;

  return function push(chunk) {
    if (closed) return;
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 2) {
      const byte0 = buffer[0];
      const byte1 = buffer[1];
      const opcode = byte0 & 0x0f;
      const fin = (byte0 & 0x80) !== 0;
      const masked = (byte1 & 0x80) !== 0;
      let payloadLen = byte1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (buffer.length < 4) return;
        payloadLen = buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (buffer.length < 10) return;
        const bigLen = buffer.readBigUInt64BE(2);
        if (bigLen > BigInt(maxPayloadBytes)) {
          closed = true;
          buffer = Buffer.alloc(0);
          onOversize();
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      if (payloadLen + (opcode === 0 ? fragmentBytes : 0) > maxPayloadBytes) {
        closed = true;
        buffer = Buffer.alloc(0);
        onOversize();
        return;
      }

      const maskLen = masked ? 4 : 0;
      const totalLen = offset + maskLen + payloadLen;
      if (buffer.length < totalLen) return;

      let payload = buffer.subarray(offset + maskLen, totalLen);
      if (masked) {
        const maskKey = buffer.subarray(offset, offset + 4);
        const unmasked = Buffer.alloc(payloadLen);
        for (let i = 0; i < payloadLen; i += 1) {
          unmasked[i] = payload[i] ^ maskKey[i & 3];
        }
        payload = unmasked;
      }

      buffer = buffer.subarray(totalLen);
      // TCP chunks can contain several messages. Control frames may interrupt a fragmented message.
      if (opcode === 0x8) {
        closed = true;
        onFrame({ opcode, payload });
        return;
      }
      if (opcode >= 0x8) {
        onFrame({ opcode, payload });
        continue;
      }
      if ((opcode === 0) !== (fragmentOpcode !== null)) {
        closed = true;
        onFrame({ opcode: 0x8, code: 1002 });
        return;
      }
      if (fin && opcode !== 0) {
        onFrame({ opcode, payload });
        continue;
      }
      if (opcode !== 0) fragmentOpcode = opcode;
      if (payload.length) fragments.push(payload);
      fragmentBytes += payload.length;
      if (fin) {
        onFrame({ opcode: fragmentOpcode, payload: Buffer.concat(fragments, fragmentBytes) });
        fragments = [];
        fragmentBytes = 0;
        fragmentOpcode = null;
      }
    }
  };
}

export function createLoopbackWsServer({
  port = 3847,
  token,
  maxPayloadBytes = MAX_WS_PAYLOAD_BYTES,
  onClientConnect = () => {},
  onClientMessage = () => {},
  onClientClose = () => {},
}) {
  if (!token || typeof token !== 'string' || token.length < 32) {
    throw new Error('VEST_MCP_TOKEN (>= 32 chars) is required');
  }

  const clients = new Set();

  const server = http.createServer((_req, res) => {
    res.writeHead(426, { 'Content-Type': 'text/plain' });
    res.end('Upgrade Required');
  });

  server.on('upgrade', (req, socket, head) => {
    try {
      // Strict Origin check: reject all http(s) web origins with 403 Forbidden
      if (!isAllowedWsOrigin(req.headers.origin)) {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const queryToken = url.searchParams.get('token') || '';
      const headerAuth = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
      const provided = queryToken || headerAuth;

      if (!constantTimeTokenEqual(provided, token)) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      const key = req.headers['sec-websocket-key'];
      if (!key || typeof key !== 'string') {
        socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      const accept = crypto.createHash('sha1').update(`${key}${WS_GUID}`).digest('base64');
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n' +
          'Upgrade: websocket\r\n' +
          'Connection: Upgrade\r\n' +
          `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
      );

      const client = {
        send(obj) {
          if (socket.destroyed) return;
          const text = typeof obj === 'string' ? obj : JSON.stringify(obj);
          socket.write(encodeWsFrame(Buffer.from(text, 'utf8'), 0x1));
        },
        close(code = 1000, reason = '') {
          if (socket.destroyed) return;
          try {
            socket.write(encodeWsCloseFrame(code, reason));
          } catch {
            /* ignore */
          }
          socket.end();
        },
      };

      clients.add(client);
      onClientConnect(client);

      const decode = createFrameDecoder(
        ({ opcode, payload, code }) => {
          if (opcode === 0x8) {
            client.close(code);
            return;
          }
          if (opcode === 0x9) {
            socket.write(encodeWsFrame(payload, 0xa)); // pong
            return;
          }
          if (opcode === 0x1) {
            onClientMessage(client, payload.toString('utf8'));
          }
        },
        {
          maxPayloadBytes,
          onOversize: () => {
            client.close(1009, 'Payload too large');
            socket.destroy();
          },
        },
      );

      socket.on('data', decode);
      socket.on('end', () => socket.end());
      socket.on('close', () => {
        if (clients.delete(client)) {
          onClientClose(client);
        }
      });
      socket.on('error', () => {
        if (clients.delete(client)) {
          onClientClose(client);
        }
      });
      if (head.length) decode(head);
    } catch {
      socket.destroy();
    }
  });

  return {
    start() {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {
          server.off('error', reject);
          const addr = server.address();
          resolve({ host: '127.0.0.1', port: typeof addr === 'object' && addr ? addr.port : port });
        });
      });
    },
    stop() {
      for (const c of clients) {
        clients.delete(c);
        onClientClose(c);
        c.close();
      }
      return new Promise((resolve) => server.close(() => resolve()));
    },
    getClientCount() {
      return clients.size;
    },
    getActiveClient() {
      for (const c of clients) return c;
      return null;
    },
  };
}
