/* ステムを無圧縮のZIPにまとめ、ブラウザから一度にダウンロードする。 */
var zipCrcTable = Uint32Array.from({ length: 256 }, function(_, byte){
  for (var bit = 0; bit < 8; bit++) byte = (byte >>> 1) ^ ((byte & 1) ? 0xedb88320 : 0);
  return byte;
});

export async function zipEntry(name, blob, offset){
  var filename = new TextEncoder().encode(name);
  if (filename.length > 0xffff || offset + 30 + filename.length + blob.size > 0xffffffff){
    throw new Error('ZIPに格納できるサイズを超えています。');
  }
  var crc = 0xffffffff;
  var reader = blob.stream().getReader();
  for (var chunk = await reader.read(); !chunk.done; chunk = await reader.read()){
    for (var byte of chunk.value) crc = (crc >>> 8) ^ zipCrcTable[(crc ^ byte) & 0xff];
  }
  crc ^= 0xffffffff;

  var local = new DataView(new ArrayBuffer(30));
  local.setUint32(0, 0x04034b50, true);
  local.setUint16(4, 20, true);
  local.setUint16(6, 0x800, true); // UTF-8ファイル名
  local.setUint16(12, 0x21, true); // DOS日付の最小値（1980-01-01）
  local.setUint32(14, crc, true);
  local.setUint32(18, blob.size, true);
  local.setUint32(22, blob.size, true);
  local.setUint16(26, filename.length, true);

  var central = new DataView(new ArrayBuffer(46));
  central.setUint32(0, 0x02014b50, true);
  central.setUint16(4, 20, true);
  new Uint8Array(central.buffer, 6, 26).set(new Uint8Array(local.buffer, 4, 26));
  central.setUint32(42, offset, true);

  return {
    file: new Blob([local.buffer, filename, blob]),
    directory: new Blob([central.buffer, filename]),
  };
}

export function finishZip(files, directory, offset){
  var directoryBlob = new Blob(directory);
  if (offset + directoryBlob.size + 22 > 0xffffffff){
    throw new Error('ZIPに格納できるサイズを超えています。');
  }
  var end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, directoryBlob.size, true);
  end.setUint32(16, offset, true);
  return new Blob([...files, directoryBlob, end.buffer], { type: 'application/zip' });
}
