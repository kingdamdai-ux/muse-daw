// MurmurHash3 finalizer, seeded by the song position before groove or swing.
export function shouldTriggerNoteProbability(probability = 100, trackIndex = 0, absoluteTick = 0, pitch = 60, pass = 0){
  if (probability >= 100) return true;
  if (probability <= 0) return false;
  let h = Math.imul(trackIndex + 1, 0x9e3779b1) ^ Math.round(absoluteTick) ^
    Math.imul(pitch, 0x85ebca77) ^ Math.imul(pass, 0xc2b2ae3d);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296 < probability / 100;
}
