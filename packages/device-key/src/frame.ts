export const encoder = new TextEncoder();

const uint32 = (value: number) => {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value);
  return bytes;
};

/** Every part carries its length, so two different lists never give the same bytes. */
export const frame = (...parts: Uint8Array[]) => {
  const chunks = parts.flatMap((part) => [uint32(part.length), part]);
  const out = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
};
