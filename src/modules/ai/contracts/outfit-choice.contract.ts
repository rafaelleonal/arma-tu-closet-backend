import { z } from 'zod';
import {
  CATEGORIES,
  COLOR_OPTIONS,
  OCCASIONS,
  STYLE_IDS,
} from './wardrobe-vocabulary';

const color = z.enum(COLOR_OPTIONS);
const style = z.enum(STYLE_IDS);
const piece = z
  .object({
    category: z.enum(CATEGORIES),
    colors: z.array(color).max(COLOR_OPTIONS.length),
    styles: z.array(style).max(STYLE_IDS.length),
    warmth: z.number().int().min(0).max(3),
    rainReady: z.boolean(),
    fitsOccasion: z.boolean(),
    wornRecently: z.boolean(),
    wearMore: z.boolean(),
  })
  .strict();

/**
 * Same shape as `outfitChoiceContract.ts` in the app. The candidates are
 * outfits the phone already found valid: attributes only, no names, photos or
 * identifiers. The AI picks one; it never composes or adds a garment.
 */
export const outfitChoiceRequest = z
  .object({
    occasion: z.enum(OCCASIONS),
    temperatureC: z.number().min(-100).max(100),
    raining: z.boolean(),
    preferredColors: z.array(color).max(COLOR_OPTIONS.length),
    preferredStyles: z.array(style).max(STYLE_IDS.length),
    candidates: z
      .array(z.array(piece).min(2).max(CATEGORIES.length))
      .min(2)
      .max(5),
  })
  .strict();
export type OutfitChoiceRequest = z.infer<typeof outfitChoiceRequest>;

export const outfitChoiceOutput = z
  .object({ index: z.number().int().min(0).max(4) })
  .strict();
export type OutfitChoiceResponse = z.infer<typeof outfitChoiceOutput>;
