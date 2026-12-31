/**
 * Minimal zip reader for importing a project exported by pyide.
 * Handles stored (0) and deflate (8) entries, which is what the exporter writes.
 */
export async function readZip(arrayBuffer) {
  const view = new DataView(arrayBuffer);
  let eocd = -1;
  const floor = Math.max(0, arrayBuffer.byteLength - 66_000);
  for (let i = arrayBuffer.byteLength - 22; i >= floor; i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('That does not look like a zip file.');

  const count = view.getUint16(eocd + 10, true);
  let offset = view.getUint32(eocd + 16, true);
  const decoder = new TextDecoder();
  const files = {};

  for (let n = 0; n < count; n += 1) {
    if (view.getUint32(offset, true) !== 0x02014b50) break;
    const method = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true);
    const name = decoder.decode(new Uint8Array(arrayBuffer, offset + 46, nameLength));
    offset += 46 + nameLength + extraLength + commentLength;

    if (name.endsWith('/')) continue;

    const localNameLength = view.getUint16(localOffset + 26, true);
    const localExtraLength = view.getUint16(localOffset + 28, true);
    const start = localOffset + 30 + localNameLength + localExtraLength;
    const data = new Uint8Array(arrayBuffer, start, compressedSize);

    let bytes;
    if (method === 0) {
      bytes = data;
    } else if (method === 8) {
      const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      bytes = new Uint8Array(await new Response(stream).arrayBuffer());
    } else {
      continue;
    }
    files[name] = decoder.decode(bytes);
  }

  if (!Object.keys(files).length) throw new Error('That zip had no files in it.');
  return files;
}
