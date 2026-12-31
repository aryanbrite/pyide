// Minimal ZIP writer: no dependencies, works in every browser and in Node.
// Uses deflate-raw through CompressionStream when the browser has it, and
// falls back to stored (uncompressed) entries otherwise. Both are valid zips.

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

const encoder = new TextEncoder();

export function toBytes(value) {
  if (value == null) return new Uint8Array(0);
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (typeof Blob !== 'undefined' && value instanceof Blob) {
    return value.arrayBuffer().then((b) => new Uint8Array(b));
  }
  return encoder.encode(String(value));
}

async function deflateRaw(bytes) {
  if (typeof CompressionStream === 'undefined' || bytes.length < 64) return null;
  try {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    const buf = await new Response(stream).arrayBuffer();
    const out = new Uint8Array(buf);
    return out.length < bytes.length ? out : null;
  } catch {
    return null;
  }
}

function dosDateTime(date) {
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const year = Math.max(1980, d.getFullYear());
  const time = ((d.getHours() & 31) << 11) | ((d.getMinutes() & 63) << 5) | ((d.getSeconds() / 2) & 31);
  const day = (((year - 1980) & 127) << 9) | (((d.getMonth() + 1) & 15) << 5) | (d.getDate() & 31);
  return { time, day };
}

function writer(size) {
  const buf = new Uint8Array(size);
  const view = new DataView(buf.buffer);
  return {
    buf,
    u16(pos, v) { view.setUint16(pos, v, true); },
    u32(pos, v) { view.setUint32(pos, v >>> 0, true); },
  };
}

// entries: [{ path, data?, dir? }] — data may be a string, Uint8Array or ArrayBuffer.
export async function createZip(entries, options = {}) {
  const { time, day } = dosDateTime(options.date);
  const chunks = [];
  const central = [];
  let offset = 0;
  const seen = new Set();

  for (const entry of entries) {
    let name = String(entry.path || '').replace(/\\/g, '/').replace(/^\/+/, '');
    const isDir = !!entry.dir || name.endsWith('/');
    if (isDir) name = name.replace(/\/+$/, '') + '/';
    if (!name || name === '/') continue;
    if (seen.has(name)) continue;
    seen.add(name);

    const raw = isDir ? new Uint8Array(0) : await toBytes(entry.data);
    const crc = crc32(raw);
    const deflated = isDir ? null : await deflateRaw(raw);
    const body = deflated || raw;
    const method = deflated ? 8 : 0;
    const nameBytes = encoder.encode(name);
    const flags = 0x0800; // UTF-8 file names

    const local = writer(30);
    local.u32(0, 0x04034b50);
    local.u16(4, 20);
    local.u16(6, flags);
    local.u16(8, method);
    local.u16(10, time);
    local.u16(12, day);
    local.u32(14, crc);
    local.u32(18, body.length);
    local.u32(22, raw.length);
    local.u16(26, nameBytes.length);
    local.u16(28, 0);
    chunks.push(local.buf, nameBytes, body);

    const cd = writer(46);
    cd.u32(0, 0x02014b50);
    cd.u16(4, 20);
    cd.u16(6, 20);
    cd.u16(8, flags);
    cd.u16(10, method);
    cd.u16(12, time);
    cd.u16(14, day);
    cd.u32(16, crc);
    cd.u32(20, body.length);
    cd.u32(24, raw.length);
    cd.u16(28, nameBytes.length);
    cd.u16(30, 0);
    cd.u16(32, 0);
    cd.u16(34, 0);
    cd.u16(36, 0);
    cd.u32(38, isDir ? 0x10 : 0);
    cd.u32(42, offset);
    central.push(cd.buf, nameBytes);

    offset += local.buf.length + nameBytes.length + body.length;
  }

  const cdSize = central.reduce((n, c) => n + c.length, 0);
  const end = writer(22);
  end.u32(0, 0x06054b50);
  end.u16(4, 0);
  end.u16(6, 0);
  end.u16(8, seen.size);
  end.u16(10, seen.size);
  end.u32(12, cdSize);
  end.u32(16, offset);
  end.u16(20, 0);

  const total = offset + cdSize + end.buf.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of [...chunks, ...central, end.buf]) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}
