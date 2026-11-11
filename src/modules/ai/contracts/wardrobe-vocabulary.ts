/**
 * The closed vocabulary of the app's closet. The source of truth is
 * `src/domain/types.ts` in the app repository: a value added there has to be
 * added here, or the API rejects it.
 */
export const CATEGORIES = [
  'top',
  'bottom',
  'one-piece',
  'shoes',
  'layer',
  'accessory',
] as const;

export const OCCASIONS = [
  'casual',
  'work',
  'formal',
  'sport',
  'outing',
] as const;

export const STYLE_IDS = [
  'minimal',
  'classic',
  'street',
  'relaxed',
  'creative',
  'sport',
  'girly',
  'feminine',
] as const;

export const COLOR_OPTIONS = [
  'negro',
  'blanco',
  'gris',
  'beige',
  'azul',
  'verde',
  'cafe',
  'rojo',
  'rosa',
  'amarillo',
  'morado',
  'naranja',
] as const;
