const decoded = new Map();
const pending = new Map();
let decodedBytes = 0;
const sizeOf = buffer => buffer.length * buffer.numberOfChannels * 4;

export async function cachedDecode(url, load){
  const hit = decoded.get(url);
  if (hit){
    decoded.delete(url);
    decoded.set(url, hit);
    return hit;
  }
  if (pending.has(url)) return pending.get(url);
  const job = load();
  pending.set(url, job);
  try {
    const buffer = await job;
    decoded.set(url, buffer);
    decodedBytes += sizeOf(buffer);
    while (decodedBytes > 256 * 1024 * 1024){
      const [key, oldest] = decoded.entries().next().value;
      decoded.delete(key);
      decodedBytes -= sizeOf(oldest);
    }
    return buffer;
  } finally {
    pending.delete(url);
  }
}
