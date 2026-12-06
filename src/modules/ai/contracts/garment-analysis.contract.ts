import { HttpStatus } from '@nestjs/common';
import { z } from 'zod';
import { AppException } from '../../../shared/errors/app.exception';
import { CATEGORIES, COLOR_OPTIONS } from './wardrobe-vocabulary';

/** 1.5 MiB: the app reduces and re-encodes the photo before sending it. */
export const MAX_IMAGE_BYTES = 1_572_864;
/** Length of the base64 text that encodes this many bytes. */
export const base64LengthOf = (bytes: number) => Math.ceil(bytes / 3) * 4;
export const GARMENT_ANALYSIS_BODY_BYTES =
  base64LengthOf(MAX_IMAGE_BYTES) + 256;

export const garmentAnalysisRequest = z
  .object({ imageDataUrl: z.string().max(GARMENT_ANALYSIS_BODY_BYTES) })
  .strict();
export type GarmentAnalysisRequest = z.infer<typeof garmentAnalysisRequest>;

export interface AnalysisImage {
  bytes: Uint8Array;
  mediaType: 'image/jpeg' | 'image/png' | 'image/webp';
}

const DATA_URL =
  /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/;
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function matchesFormat(bytes: Buffer, mediaType: string): boolean {
  if (mediaType === 'image/jpeg')
    return (
      bytes.length >= 4 &&
      bytes[0] === 0xff &&
      bytes[1] === 0xd8 &&
      bytes[2] === 0xff &&
      bytes.at(-2) === 0xff &&
      bytes.at(-1) === 0xd9
    );
  if (mediaType === 'image/png')
    return (
      bytes.length >= 33 &&
      bytes.subarray(0, 8).equals(PNG_SIGNATURE) &&
      bytes.toString('ascii', 12, 16) === 'IHDR'
    );
  return (
    bytes.length >= 16 &&
    bytes.toString('ascii', 0, 4) === 'RIFF' &&
    bytes.toString('ascii', 8, 12) === 'WEBP' &&
    bytes.readUInt32LE(4) === bytes.length - 8
  );
}

/**
 * The declared type never decides the format: the bytes do. Checked before
 * any quota is reserved, so an invalid photo costs the person nothing.
 */
export function parseImageDataUrl(
  imageDataUrl: string,
  maxBytes: number = MAX_IMAGE_BYTES,
): AnalysisImage {
  const invalid = () =>
    new AppException(HttpStatus.BAD_REQUEST, 'IMAGE_INVALID');
  const match = DATA_URL.exec(imageDataUrl);
  if (!match) throw invalid();
  const [, mediaType, encoded] = match;
  if (encoded.length > base64LengthOf(maxBytes))
    throw new AppException(HttpStatus.PAYLOAD_TOO_LARGE, 'IMAGE_TOO_LARGE');
  const bytes = Buffer.from(encoded, 'base64');
  const isCanonical = bytes.length > 0 && bytes.toString('base64') === encoded;
  if (!isCanonical || !matchesFormat(bytes, mediaType)) throw invalid();
  return { bytes, mediaType: mediaType as AnalysisImage['mediaType'] };
}

function hasControlCharacters(text: string): boolean {
  return [...text].some((character) => {
    const code = character.charCodeAt(0);
    return code < 0x20 || code === 0x7f;
  });
}

const garmentSuggestion = z
  .object({
    name: z
      .string()
      .refine((name) => !hasControlCharacters(name))
      .trim()
      .min(1)
      .max(60),
    category: z.enum(CATEGORIES),
    colors: z
      .array(z.enum(COLOR_OPTIONS))
      .min(1)
      .max(COLOR_OPTIONS.length)
      .refine((colors) => new Set(colors).size === colors.length),
  })
  .strict();
export type GarmentSuggestion = z.infer<typeof garmentSuggestion>;

export const DECLINED_STATUSES = [
  'multiple_garments',
  'unclear',
  'not_garment',
] as const;
export type DeclinedStatus = (typeof DECLINED_STATUSES)[number];

/**
 * What a provider may answer. Only name, category and visible colors: no
 * material, size, gender, warmth, occasion or anything else to be inferred.
 */
export const garmentAnalysisOutput = z.union([
  z.object({ status: z.literal('ok'), suggestion: garmentSuggestion }).strict(),
  z
    .object({ status: z.enum(DECLINED_STATUSES), suggestion: z.null() })
    .strict(),
]);

export type GarmentAnalysisResponse = { suggestion: GarmentSuggestion };
