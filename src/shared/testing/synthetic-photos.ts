import sharp from 'sharp';

export interface SyntheticPhotoOptions {
  width?: number;
  height?: number;
  format?: 'jpeg' | 'png' | 'webp' | 'gif';
  /** Written into the EXIF description, next to a made-up GPS position. */
  exifMarker?: string;
  /** EXIF orientation tag, 1 to 8. 6 means "rotate 90° to display". */
  orientation?: number;
  /** A single flat color: a tiny file, whatever its dimensions. */
  flat?: boolean;
}

/**
 * A decodable picture made of noise, generated in code: tests of the fitting
 * room never use a photo of a real person. With `exifMarker` it carries what
 * a phone photo does: EXIF with a location, and a color profile.
 */
export async function syntheticPhoto({
  width = 240,
  height = 320,
  format = 'jpeg',
  exifMarker,
  orientation,
  flat = false,
}: SyntheticPhotoOptions = {}): Promise<Buffer> {
  let image = sharp({
    create: {
      width,
      height,
      channels: 3,
      background: '#7a8f6a',
      ...(flat
        ? {}
        : { noise: { type: 'gaussian', mean: 128, sigma: 20 } as const }),
    },
  });
  if (exifMarker)
    image = image
      .withExif({
        IFD0: { ImageDescription: exifMarker, Make: 'Synthetic' },
        IFD3: {
          GPSLatitudeRef: 'N',
          GPSLatitude: '19/1 26/1 0/1',
          GPSLongitudeRef: 'W',
          GPSLongitude: '99/1 8/1 0/1',
        },
      })
      .withIccProfile('p3');
  if (orientation) image = image.withMetadata({ orientation });
  return image.toFormat(format).toBuffer();
}

export interface PhotoFacts {
  format: string | undefined;
  width: number;
  height: number;
  /** True when any EXIF, XMP, IPTC, color profile or orientation remains. */
  hasMetadata: boolean;
}

export async function inspectPhoto(bytes: Uint8Array): Promise<PhotoFacts> {
  const metadata = await sharp(bytes).metadata();
  return {
    format: metadata.format,
    width: metadata.width,
    height: metadata.height,
    hasMetadata:
      metadata.exif !== undefined ||
      metadata.xmp !== undefined ||
      metadata.iptc !== undefined ||
      metadata.icc !== undefined ||
      metadata.orientation !== undefined,
  };
}
