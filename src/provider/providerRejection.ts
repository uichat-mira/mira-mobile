import { RemoteHostError } from '../api/remoteHttp';

// Only explicit machine codes can establish a cause. Ignore prose, parameter
// values, unknown codes and oversized error pages, which can echo the request.
const safeCodes = [
  'too_many_images', 'image_too_large', 'request_too_large',
  'invalid_image', 'invalid_image_format', 'unsupported_image_media_type',
  'context_length_exceeded',
] as const;

export type ProviderRejection = typeof safeCodes[number];

export const readProviderRejection = (code: unknown): ProviderRejection | undefined =>
  safeCodes.find(item => item === code);

export function providerFailure(envelope: unknown, status?: number): RemoteHostError {
  const error = envelope && typeof envelope === 'object' && 'error' in envelope
    ? envelope.error : envelope;
  const code = error && typeof error === 'object' && 'code' in error
    ? readProviderRejection(error.code) : undefined;
  return new RemoteHostError(
    'PROVIDER_REQUEST_FAILED',
    status ? `Provider request failed with HTTP ${status}` : 'Provider reported a failed request',
    status,
    code,
  );
}

export function providerHttpFailure(status: number, body: string): RemoteHostError {
  if (status === 0) return new RemoteHostError('NETWORK_ERROR', 'No Provider response');
  let envelope: unknown;
  if (body && body.length <= 16384) {
    try {
      envelope = JSON.parse(body);
    } catch {
      // HTTP status remains usable for an empty, HTML or malformed response.
    }
  }
  return providerFailure(envelope, status);
}
