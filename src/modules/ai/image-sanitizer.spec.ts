import {
  inspectPhoto,
  syntheticPhoto,
} from '../../shared/testing/synthetic-photos';
import { syntheticJpeg } from '../../shared/testing/synthetic-images';
import { ImageSanitizer, UnreadableImageError } from './image-sanitizer';

describe('ImageSanitizer', () => {
  const sanitizer = new ImageSanitizer();
  const sanitize = (bytes: Uint8Array) => sanitizer.sanitize(bytes, 1_536);

  it('drops the location and every other metadata of a phone photo', async () => {
    const marker = 'canary-gps-7c1e';
    const photo = await syntheticPhoto({ exifMarker: marker });
    expect(photo.includes(marker)).toBe(true);
    expect((await inspectPhoto(photo)).hasMetadata).toBe(true);

    const clean = await sanitize(photo);

    expect(await inspectPhoto(clean.bytes)).toMatchObject({
      format: 'jpeg',
      hasMetadata: false,
    });
    expect(Buffer.from(clean.bytes).includes(marker)).toBe(false);
    expect(Buffer.from(clean.bytes).includes('Exif')).toBe(false);
  });

  it('applies the orientation to the pixels before dropping its tag', async () => {
    // Stored sideways, as a phone held upright stores it.
    const photo = await syntheticPhoto({
      width: 400,
      height: 300,
      orientation: 6,
    });

    const clean = await sanitize(photo);

    expect(await inspectPhoto(clean.bytes)).toMatchObject({
      width: 300,
      height: 400,
    });
  });

  it('reduces the longest side to the limit and keeps the proportions', async () => {
    const photo = await syntheticPhoto({ width: 2_400, height: 1_800 });

    const clean = await sanitize(photo);

    expect(await inspectPhoto(clean.bytes)).toMatchObject({
      width: 1_536,
      height: 1_152,
    });
  });

  it('never enlarges a photo that is already small', async () => {
    const clean = await sanitize(
      await syntheticPhoto({ width: 240, height: 320 }),
    );

    expect(await inspectPhoto(clean.bytes)).toMatchObject({
      width: 240,
      height: 320,
    });
  });

  it.each(['png', 'webp'] as const)(
    'encodes a %s again as JPEG',
    async (format) => {
      const clean = await sanitize(await syntheticPhoto({ format }));

      expect(clean.mediaType).toBe('image/jpeg');
      expect((await inspectPhoto(clean.bytes)).format).toBe('jpeg');
    },
  );

  it('refuses bytes that only look like an image from the outside', async () => {
    await expect(sanitize(syntheticJpeg())).rejects.toBeInstanceOf(
      UnreadableImageError,
    );
  });

  it('refuses a photo cut short', async () => {
    const photo = await syntheticPhoto({ width: 1_200, height: 900 });
    const truncated = Buffer.concat([
      photo.subarray(0, Math.floor(photo.length / 3)),
      Buffer.from([0xff, 0xd9]),
    ]);

    await expect(sanitize(truncated)).rejects.toBeInstanceOf(
      UnreadableImageError,
    );
  });

  it('refuses a format outside the accepted ones, whatever it decodes to', async () => {
    await expect(
      sanitize(await syntheticPhoto({ format: 'gif' })),
    ).rejects.toBeInstanceOf(UnreadableImageError);
  });

  it('refuses a small file that would expand into a huge picture', async () => {
    const bomb = await syntheticPhoto({
      width: 6_000,
      height: 6_000,
      format: 'png',
      flat: true,
    });
    expect(bomb.length).toBeLessThan(1_000_000);

    await expect(sanitize(bomb)).rejects.toBeInstanceOf(UnreadableImageError);
  });

  it('says nothing about the file in its error', async () => {
    const error = await sanitize(syntheticJpeg('canary-4f1d')).catch(
      (thrown: Error) => thrown,
    );

    expect(
      JSON.stringify([(error as Error).message, (error as Error).stack]),
    ).not.toContain('canary-4f1d');
  });
});
