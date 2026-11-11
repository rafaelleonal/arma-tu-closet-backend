import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC_KEY = 'isPublic';

/** Skips the session guard. Every other route requires a verified session. */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
