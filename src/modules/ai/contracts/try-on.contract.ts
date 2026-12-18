import { z } from 'zod';
import { base64LengthOf } from './garment-analysis.contract';

/**
 * 3 MiB per photo, for this route only. Measured with synthetic 1536 px
 * photos: a JPEG at quality 90 stays under 1.2 MiB even with heavy noise, and
 * the worst case (pure noise at quality 95) takes 2.3 MiB. A PNG of a photo
 * that size takes 4 to 6 MiB and does not fit: the app sends JPEG or WebP.
 */
export const MAX_TRY_ON_IMAGE_BYTES = 3 * 1024 * 1024;
/** A look: one garment per part, top, bottom, shoes and an outer layer. */
export const MAX_TRY_ON_GARMENTS = 4;
/** The person and a whole look in base64 plus the JSON around them: just over 20 MiB. */
export const TRY_ON_BODY_BYTES =
  (1 + MAX_TRY_ON_GARMENTS) * base64LengthOf(MAX_TRY_ON_IMAGE_BYTES) + 1024;

/** What is forwarded and what is returned: longest side, in pixels. */
export const TRY_ON_INPUT_MAX_SIDE = 1_536;
export const TRY_ON_OUTPUT_MAX_SIDE = 2_048;

/**
 * Same shape as the garment analysis: photos travel as base64 data URLs in
 * JSON. A photo over its limit is told apart later, as `IMAGE_TOO_LARGE`.
 */
const photo = z.string().max(TRY_ON_BODY_BYTES);
export const tryOnRequest = z.union([
  z
    .object({
      /** The base photo: the person, as they are dressed today. */
      personImageDataUrl: photo,
      /** One garment to try on. */
      garmentImageDataUrl: photo,
    })
    .strict(),
  z
    .object({
      personImageDataUrl: photo,
      /** A whole look in one picture: one garment per part, at most four. */
      garmentImageDataUrls: z.array(photo).min(1).max(MAX_TRY_ON_GARMENTS),
    })
    .strict(),
]);
export type TryOnRequest = z.infer<typeof tryOnRequest>;

/** The garments of a request, whichever of the two shapes it came in. */
export function garmentsOf(body: TryOnRequest): string[] {
  return 'garmentImageDataUrls' in body
    ? body.garmentImageDataUrls
    : [body.garmentImageDataUrl];
}

/** A photo after sanitizing: re-encoded pixels and nothing else. */
export interface CleanImage {
  bytes: Uint8Array;
  mediaType: 'image/jpeg';
}

/**
 * What a provider may answer: one picture or a refusal. Any text that came
 * with it never leaves the adapter, and the picture is decoded and encoded
 * again before it reaches the app.
 */
export const tryOnOutput = z.union([
  z
    .object({
      status: z.literal('image'),
      bytes: z.instanceof(Uint8Array).refine((bytes) => bytes.length > 0),
    })
    .strict(),
  z.object({ status: z.literal('refused') }).strict(),
]);

export interface TryOnResponse {
  /** `data:image/jpeg;base64,…`. Never stored: a lost answer is not resent. */
  imageDataUrl: string;
  /** True when the picture is the person's own photo, not a generated one. */
  simulated: boolean;
}
