import { HttpException } from '@nestjs/common';

/**
 * Every response body is `{ code, message }`. The message is fixed per code so
 * that request content, provider errors or the required permission never leak.
 */
export const ERROR_MESSAGES = {
  AUTH_REQUIRED: 'Inicia sesión para continuar.',
  ACCOUNT_DELETED: 'Esta cuenta se eliminó.',
  REAUTHENTICATION_REQUIRED:
    'Vuelve a iniciar sesión para confirmar esta acción.',
  PERMISSION_DENIED: 'No tienes permiso para hacer esto.',
  NOT_FOUND: 'No encontramos lo que buscas.',
  VALIDATION_FAILED: 'Revisa los datos enviados.',
  PAYLOAD_TOO_LARGE: 'El contenido enviado es demasiado grande.',
  TOO_MANY_REQUESTS: 'Demasiados intentos. Espera un momento.',
  SERVICE_UNAVAILABLE: 'El servicio no está disponible por ahora.',
  REQUEST_REJECTED: 'No se pudo procesar la solicitud.',
  FEATURE_DISABLED:
    'Esta función no está disponible por ahora. Puedes continuar a mano.',
  CONSENT_REQUIRED: 'Falta tu permiso para usar esta función.',
  CONSENT_PROVIDER_MISMATCH:
    'El proveedor de esta función cambió. Revisa el permiso de nuevo.',
  IDEMPOTENCY_KEY_REQUIRED: 'Falta el identificador de la solicitud.',
  IDEMPOTENCY_KEY_CONFLICT: 'Esta solicitud ya se usó con otro contenido.',
  REQUEST_IN_PROGRESS: 'Esta solicitud sigue en curso. Espera un momento.',
  ALREADY_PROCESSED: 'Esta solicitud ya se procesó. Inténtalo de nuevo.',
  RATE_LIMITED:
    'Demasiados intentos seguidos. Espera un momento o continúa a mano.',
  QUOTA_EXCEEDED:
    'Llegaste al límite de uso por ahora. Puedes continuar a mano.',
  AI_BUDGET_EXHAUSTED:
    'Esta función está en pausa por ahora. Puedes continuar a mano.',
  IMAGE_INVALID: 'Usa una foto JPEG, PNG o WebP.',
  IMAGE_TOO_LARGE: 'La foto es demasiado grande. Elige una más pequeña.',
  GARMENT_MULTIPLE:
    'Hay varias prendas en la foto. Usa una foto de una sola prenda.',
  GARMENT_UNCLEAR:
    'No se distingue una sola prenda con claridad. Prueba otra foto o completa los datos a mano.',
  GARMENT_NOT_FOUND:
    'No identificamos una prenda en la foto. Elige otra foto o completa los datos a mano.',
  AI_UNAVAILABLE:
    'No se pudo completar con IA. Inténtalo de nuevo o continúa a mano.',
  AI_TIMEOUT: 'La IA tardó demasiado. Inténtalo de nuevo o continúa a mano.',
  TRY_ON_REJECTED:
    'No se pudo generar la imagen con estas fotos. Prueba con otra foto.',
  TRY_ON_RESPONSE_INVALID:
    'La imagen generada no se pudo usar. Inténtalo de nuevo.',
  INTERNAL_ERROR: 'Algo falló de nuestro lado. Inténtalo de nuevo.',
} as const;

export type ErrorCode = keyof typeof ERROR_MESSAGES;

export interface ErrorBody {
  code: ErrorCode;
  message: string;
}

export function errorBody(code: ErrorCode): ErrorBody {
  return { code, message: ERROR_MESSAGES[code] };
}

export class AppException extends HttpException {
  constructor(
    status: number,
    public readonly code: ErrorCode,
    /** Sent as `Retry-After` when waiting is what solves the refusal. */
    public readonly retryAfterSeconds?: number,
  ) {
    super(errorBody(code), status);
  }
}
