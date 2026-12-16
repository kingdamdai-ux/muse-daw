import { encodeFlac, encodeMp3 } from '../src/audio/export-codecs.js';
import { renderProject } from '../src/audio/project-render.js';
import { finishZip, zipEntry } from '../src/audio/stem-zip.js';

const wavFormats = { wav16: 'pcm16', wav24_48k: 'pcm24', wav32f: 'float32' };
const extensions = { flac24: 'flac', mp3: 'mp3' };
const codecs = {
  flac24: { url: '../vendor/libflac.js', get: () => window.Flac, encode: encodeFlac },
  mp3: { url: '../vendor/lamejs.iife.js', get: () => window.lamejs, encode: encodeMp3 },
};

async function loadCodec({ url, get }) {
  if (get()) return get();
  const script = document.createElement('script');
  script.src = new URL(url, import.meta.url);
  try {
    await new Promise((resolve, reject) => {
      script.onload = resolve;
      script.onerror = () => reject(new Error(`Could not load ${url}`));
      document.head.append(script);
    });
    return get();
  } finally {
    script.remove();
  }
}

export async function downloadRender({ format, ...options }) {
  const { master, stems } = await renderProject({ ...options, wavFormat: wavFormats[format] ?? 'pcm24' });
  const codec = codecs[format];
  const encoder = codec && await loadCodec(codec);
  const encode = ({ buffer, wav }) => codec ? codec.encode(encoder, buffer) : wav;
  const extension = extensions[format] ?? 'wav';
  let blob;
  if (options.stems) {
    const files = [], directory = [];
    let offset = 0;
    for (const [index, stem] of stems.entries()) {
      const name = stem.name.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_');
      const entry = await zipEntry(`${index + 1}_${name}.${extension}`, await encode(stem), offset);
      files.push(entry.file);
      directory.push(entry.directory);
      offset += entry.file.size;
    }
    blob = finishZip(files, directory, offset);
  } else {
    blob = await encode(master);
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = options.stems ? 'stems.zip' : `master.${extension}`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return {
    bytes: blob.size, sampleRate: master.buffer.sampleRate, reused: master.reused,
    ...(options.stems && { stems: stems.map(({ trackId, name, role }) => ({ trackId, name, ...(role === 'aux' && { role }) })) }),
  };
}
