import { Injectable } from '@nestjs/common';
import sharp from 'sharp';
import type { CleanImage } from './contracts/try-on.contract';

/** Decoded formats the fitting room accepts, in and out. */
const ACCEPTED_FORMATS = ['jpeg', 'png', 'webp'];
/**
 * A phone photo has 12 to 24 megapixels. Anything larger is refused before
 * its pixels are allocated, so a small file cannot expand into gigabytes.
 */
const MAX_INPUT_PIXELS = 25_000_000;
const JPEG_QUALITY = 90;

// Nothing derived from a photo outlives its request.
sharp.cache(false);

/** The bytes are not an image this API can decode. Carries no content. */
export class UnreadableImageError extends Error {
  constructor() {
    super('The image could not be decoded');
    this.name = 'UnreadableImageError';
  }
}

/**
 * Turns untrusted image bytes into a plain JPEG. The format is decided by
 * decoding, never by a declared type; the EXIF orientation is applied to the
 * pixels; and only pixels are written back, so EXIF (location, device,
 * date), XMP, IPTC, comments and color profiles are all gone. Everything
 * happens in memory.
 */
@Injectable()
export class ImageSanitizer {
  async sanitize(bytes: Uint8Array, maxSide: number): Promise<CleanImage> {
    try {
      const image = sharp(bytes, {
        limitInputPixels: MAX_INPUT_PIXELS,
        // A truncated file only raises a warning; it is refused all the same.
        failOn: 'warning',
        // Only the first frame of an animation.
        pages: 1,
      });
      const { format } = await image.metadata();
      if (!format || !ACCEPTED_FORMATS.includes(format))
        throw new UnreadableImageError();
      const clean = await image
        .autoOrient()
        .resize({
          width: maxSide,
          height: maxSide,
          fit: 'inside',
          withoutEnlargement: true,
        })
        // JPEG has no transparency: a cut-out garment gets a white backdrop.
        .flatten({ background: '#ffffff' })
        .jpeg({ quality: JPEG_QUALITY })
        .toBuffer();
      return { bytes: clean, mediaType: 'image/jpeg' };
    } catch {
      // The decoder's message can describe the file; none of it is kept.
      throw new UnreadableImageError();
    }
  }
}
