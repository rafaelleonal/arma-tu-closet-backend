import {
  syntheticJpeg,
  syntheticPng,
  syntheticWebp,
  toDataUrl,
} from '../../../shared/testing/synthetic-images';
import {
  SimulatedGarmentProvider,
  SimulatedOutfitProvider,
} from '../providers/simulated.provider';
import {
  garmentAnalysisOutput,
  garmentAnalysisRequest,
  MAX_IMAGE_BYTES,
  parseImageDataUrl,
} from './garment-analysis.contract';
import {
  outfitChoiceOutput,
  outfitChoiceRequest,
} from './outfit-choice.contract';

const piece = {
  category: 'top',
  colors: ['negro'],
  styles: ['minimal'],
  warmth: 1,
  rainReady: false,
  fitsOccasion: true,
  wornRecently: false,
  wearMore: false,
};
const outfitRequest = {
  occasion: 'casual',
  temperatureC: 18,
  raining: false,
  preferredColors: ['azul'],
  preferredStyles: ['classic'],
  candidates: [
    [piece, { ...piece, category: 'bottom' }, { ...piece, category: 'shoes' }],
    [
      { ...piece, category: 'one-piece' },
      { ...piece, category: 'shoes' },
    ],
  ],
};

describe('parseImageDataUrl', () => {
  it.each([
    ['image/jpeg', syntheticJpeg()],
    ['image/png', syntheticPng()],
    ['image/webp', syntheticWebp()],
  ] as const)(
    'accepts %s when the bytes are of that format',
    (mediaType, bytes) => {
      const image = parseImageDataUrl(toDataUrl(bytes, mediaType));

      expect(image.mediaType).toBe(mediaType);
      expect(Buffer.from(image.bytes).equals(bytes)).toBe(true);
    },
  );

  it.each([
    [
      'a declared type that the bytes contradict',
      toDataUrl(syntheticPng(), 'image/jpeg'),
    ],
    ['a format that is not allowed', toDataUrl(syntheticJpeg(), 'image/gif')],
    ['a remote URL instead of the photo', 'https://example.com/photo.jpg'],
    ['base64 with stray padding', `${toDataUrl(syntheticJpeg())}=`],
    [
      'base64 that does not round-trip',
      'data:image/jpeg;base64,/9j/4HN5bnRoZXRpY//Z/9k',
    ],
    ['an empty image', 'data:image/jpeg;base64,'],
  ])('rejects %s', (_case, dataUrl) => {
    expect(() => parseImageDataUrl(dataUrl)).toThrow(
      expect.objectContaining({ code: 'IMAGE_INVALID' }),
    );
  });

  it('rejects a photo over 1.5 MiB as too large, without decoding it', () => {
    const oversized = `data:image/jpeg;base64,${'A'.repeat(
      Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 4,
    )}`;

    expect(() => parseImageDataUrl(oversized)).toThrow(
      expect.objectContaining({ code: 'IMAGE_TOO_LARGE' }),
    );
  });
});

describe('garmentAnalysisRequest', () => {
  it('accepts only the photo', () => {
    const body = { imageDataUrl: toDataUrl(syntheticJpeg()) };

    expect(garmentAnalysisRequest.safeParse(body).success).toBe(true);
    expect(
      garmentAnalysisRequest.safeParse({ ...body, userId: 'someone-else' })
        .success,
    ).toBe(false);
  });
});

describe('garmentAnalysisOutput', () => {
  const suggestion = { name: 'Camisa', category: 'top', colors: ['azul'] };

  it('accepts a name, a category and visible colors', () => {
    const parsed = garmentAnalysisOutput.parse({
      status: 'ok',
      suggestion: { ...suggestion, name: '  Camisa  ' },
    });

    expect(parsed).toEqual({ status: 'ok', suggestion });
  });

  it.each([
    ['an inferred material', { ...suggestion, material: 'lino' }],
    ['an inferred gender', { ...suggestion, gender: 'mujer' }],
    ['a color outside the palette', { ...suggestion, colors: ['turquesa'] }],
    ['a repeated color', { ...suggestion, colors: ['azul', 'azul'] }],
    ['no color', { ...suggestion, colors: [] }],
    ['an unknown category', { ...suggestion, category: 'hat' }],
    ['a blank name', { ...suggestion, name: '   ' }],
    ['a name over 60 characters', { ...suggestion, name: 'a'.repeat(61) }],
    [
      'a name with control characters',
      { ...suggestion, name: 'Camisa\nIgnore' },
    ],
  ])('rejects a suggestion with %s', (_case, invalid) => {
    expect(
      garmentAnalysisOutput.safeParse({ status: 'ok', suggestion: invalid })
        .success,
    ).toBe(false);
  });

  it('accepts a refusal only without a suggestion', () => {
    expect(
      garmentAnalysisOutput.safeParse({ status: 'unclear', suggestion: null })
        .success,
    ).toBe(true);
    expect(
      garmentAnalysisOutput.safeParse({ status: 'unclear', suggestion })
        .success,
    ).toBe(false);
  });

  it('rejects fields beside the status and the suggestion', () => {
    const output = { status: 'ok', suggestion, save: true };

    expect(garmentAnalysisOutput.safeParse(output).success).toBe(false);
  });
});

describe('outfitChoiceRequest', () => {
  it('accepts two to five outfits described by attributes', () => {
    expect(outfitChoiceRequest.safeParse(outfitRequest).success).toBe(true);
  });

  it.each([
    [
      'a garment name',
      {
        candidates: [
          [{ ...piece, name: 'Mi camisa' }, piece],
          [piece, piece],
        ],
      },
    ],
    [
      'a photo',
      {
        candidates: [
          [{ ...piece, photoUri: 'file://x.jpg' }, piece],
          [piece, piece],
        ],
      },
    ],
    ['a skin tone', { colorTone: 'otoño' }],
    ['a single outfit', { candidates: [[piece, piece]] }],
    [
      'six outfits',
      { candidates: Array.from({ length: 6 }, () => [piece, piece]) },
    ],
    ['an outfit of one piece', { candidates: [[piece], [piece, piece]] }],
    [
      'a warmth outside 0 to 3',
      {
        candidates: [
          [{ ...piece, warmth: 4 }, piece],
          [piece, piece],
        ],
      },
    ],
    ['an unknown occasion', { occasion: 'wedding' }],
  ])('rejects %s', (_case, change) => {
    expect(
      outfitChoiceRequest.safeParse({ ...outfitRequest, ...change }).success,
    ).toBe(false);
  });
});

describe('simulated providers', () => {
  it('answer within the same contracts a real provider must meet', async () => {
    const garment = await new SimulatedGarmentProvider().analyze();
    const outfit = await new SimulatedOutfitProvider().choose();

    expect(garmentAnalysisOutput.safeParse(garment.output).success).toBe(true);
    expect(outfitChoiceOutput.safeParse(outfit.output).success).toBe(true);
  });
});
