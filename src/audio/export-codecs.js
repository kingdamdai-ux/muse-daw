function integerPcm(sample, scale){
  return Math.round(Math.max(-1, Math.min(1, sample)) * (sample < 0 ? scale : scale - 1));
}

export async function encodeMp3(lame, buffer, { yieldToUi = false } = {}){
  var encoder = new lame.Mp3Encoder(2, buffer.sampleRate, 192);
  var left = buffer.getChannelData(0), right = buffer.getChannelData(1);
  var pcmLeft = new Int16Array(1152), pcmRight = new Int16Array(1152);
  var chunks = [];
  for (var offset = 0; offset < buffer.length; offset += pcmLeft.length){
    var count = Math.min(pcmLeft.length, buffer.length - offset);
    for (var i = 0; i < count; i++){
      pcmLeft[i] = integerPcm(left[offset + i], 0x8000);
      pcmRight[i] = integerPcm(right[offset + i], 0x8000);
    }
    chunks.push(encoder.encodeBuffer(pcmLeft.subarray(0, count), pcmRight.subarray(0, count)));
    if (yieldToUi && offset % (pcmLeft.length * 32) === 0) await new Promise(resolve => setTimeout(resolve, 0));
  }
  chunks.push(encoder.flush());
  return new Blob(chunks, { type: 'audio/mpeg' });
}

export async function encodeFlac(flac, buffer, { yieldToUi = false } = {}){
  var encoder = flac.create_libflac_encoder(buffer.sampleRate, 2, 24, 5, buffer.length, false);
  if (!encoder) throw new Error('FLACエンコーダーを作成できませんでした。');
  var chunks = [], metadata;
  try {
    var status = flac.init_encoder_stream(encoder, function(chunk){ chunks.push(chunk); },
      function(info){ metadata = info; });
    if (status !== 0) throw new Error('FLACエンコーダーを初期化できませんでした。');

    var left = buffer.getChannelData(0), right = buffer.getChannelData(1);
    var blockSize = 8192;
    var pcm = new Int32Array(blockSize * 2);
    for (var offset = 0; offset < buffer.length; offset += blockSize){
      var count = Math.min(blockSize, buffer.length - offset);
      for (var i = 0; i < count; i++){
        pcm[i * 2] = integerPcm(left[offset + i], 0x800000);
        pcm[i * 2 + 1] = integerPcm(right[offset + i], 0x800000);
      }
      if (!flac.FLAC__stream_encoder_process_interleaved(encoder, pcm.subarray(0, count * 2), count)){
        throw new Error('FLACフレームを生成できませんでした。');
      }
      if (yieldToUi && offset % (blockSize * 4) === 0) await new Promise(resolve => setTimeout(resolve, 0));
    }
    if (!flac.FLAC__stream_encoder_finish(encoder) || !metadata){
      throw new Error('FLACストリームを確定できませんでした。');
    }
    // シークできない出力なので、終了時のサンプル数とMD5をSTREAMINFOに反映する。
    var info = chunks[0].length === 4 ? chunks[1] : chunks[0].subarray(4);
    var view = new DataView(info.buffer, info.byteOffset, info.byteLength);
    view.setUint8(17, (view.getUint8(17) & 0xf0) | Math.floor(metadata.total_samples / 0x100000000));
    view.setUint32(18, metadata.total_samples);
    for (var byte = 0; byte < 16; byte++){
      view.setUint8(22 + byte, parseInt(metadata.md5sum.slice(byte * 2, byte * 2 + 2), 16));
    }
    return new Blob(chunks, { type: 'audio/flac' });
  } finally {
    flac.FLAC__stream_encoder_delete(encoder);
  }
}
