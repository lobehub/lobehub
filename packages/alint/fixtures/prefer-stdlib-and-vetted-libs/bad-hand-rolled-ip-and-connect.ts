// Fixture: hand-rolled IPv4 parser and manual HTTP CONNECT framing instead of node:net and https-proxy-agent.
import net from 'node:net';

// alint-expect
export function isIpv4Address(host: string): boolean {
  const parts = host.split('.');
  if (parts.length !== 4) return false;
  return parts.every((part) => /^\d+$/.test(part) && Number(part) >= 0 && Number(part) <= 255);
}

// alint-expect
export function openConnectTunnel(
  proxyHost: string,
  proxyPort: number,
  targetHost: string,
  targetPort: number,
): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(proxyPort, proxyHost, () => {
      socket.write(
        `CONNECT ${targetHost}:${targetPort} HTTP/1.1\r\nHost: ${targetHost}:${targetPort}\r\n\r\n`,
      );
    });
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      if (buffer.includes('\r\n\r\n')) {
        if (buffer.startsWith('HTTP/1.1 200')) resolve(socket);
        else reject(new Error(`Proxy tunnel failed: ${buffer.split('\r\n')[0]}`));
      }
    });
    socket.once('error', reject);
  });
}
