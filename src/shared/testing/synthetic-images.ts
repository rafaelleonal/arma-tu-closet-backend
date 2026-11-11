/**
 * The smallest byte sequences the API accepts as each format. Synthetic on
 * purpose: tests never use a real photo. `marker` is embedded in the bytes so
 * a test can prove the image never reaches a log.
 */
export function syntheticJpeg(marker = 'synthetic'): Buffer {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
    Buffer.from(marker, 'ascii'),
    Buffer.from([0xff, 0xd9]),
  ]);
}

export function syntheticPng(): Buffer {
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    Buffer.from([0, 0, 0, 13]),
    Buffer.from('IHDR', 'ascii'),
    Buffer.alloc(17),
  ]);
}

export function syntheticWebp(): Buffer {
  const payload = Buffer.alloc(8);
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(4 + payload.length, 4);
  header.write('WEBP', 8, 'ascii');
  return Buffer.concat([header, payload]);
}

export function toDataUrl(bytes: Buffer, mediaType = 'image/jpeg'): string {
  return `data:${mediaType};base64,${bytes.toString('base64')}`;
}
