// Fixture: a local HTTP CONNECT bridge in the Electron main process. Its
// protocol defines the tunnel reply; nothing behind a CDN reads it.
import type { Socket } from 'node:net';
import { connect } from 'node:net';

const rejectConnect = (socket: Socket, statusLine: string) => {
  socket.end(`HTTP/1.1 ${statusLine}\r\nConnection: close\r\n\r\n`);
};

export const handleConnect = (clientSocket: Socket, host: string, port: number) => {
  const upstream = connect(port, host);
  upstream.once('error', () => rejectConnect(clientSocket, '502 Bad Gateway'));
  upstream.once('connect', () => {
    clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    upstream.pipe(clientSocket);
    clientSocket.pipe(upstream);
  });
};
