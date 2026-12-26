export const TRANSPORT_STREAM_HEADER_SIZE = 377;

export const isTransportStreamHeader = (header: Uint8Array) =>
  header[0] === 0x47 && header[188] === 0x47 && header[376] === 0x47;
