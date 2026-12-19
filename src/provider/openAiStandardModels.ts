import { resolveOpenAiStandardModelsEndpoint } from './openAiStandardProtocol';

export type OpenAiStandardModelListErrorCode =
  | 'INVALID_BASE_URL'
  | 'REQUEST_ABORTED'
  | 'PROVIDER_TIMEOUT'
  | 'NETWORK_ERROR'
  | 'HTTP_ERROR'
  | 'INVALID_JSON'
  | 'INVALID_RESPONSE';

export type OpenAiStandardModelListResult =
  | { ok: true; models: string[] }
  | {
      ok: false;
      code: OpenAiStandardModelListErrorCode;
      message: string;
      status?: number;
    };

export interface OpenAiStandardModelListOptions {
  baseUrl: string;
  apiKey?: string;
  requestTimeoutMs?: number;
  signal?: AbortSignal;
  xhrFactory?: () => XMLHttpRequest;
}

interface ModelListEntry {
  id?: unknown;
}

const errorResult = (
  code: OpenAiStandardModelListErrorCode,
  message: string,
  status?: number,
): OpenAiStandardModelListResult => ({
  ok: false,
  code,
  message,
  ...(status === undefined ? {} : { status }),
});

const parseModelListResponse = (
  responseText: string,
): OpenAiStandardModelListResult => {
  let payload: unknown;
  try {
    payload = JSON.parse(responseText) as unknown;
  } catch {
    return errorResult(
      'INVALID_JSON',
      'Provider model list response is not valid JSON',
    );
  }

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return errorResult(
      'INVALID_RESPONSE',
      'Provider model list response must be an object',
    );
  }
  const data = (payload as { data?: unknown }).data;
  if (!Array.isArray(data)) {
    return errorResult(
      'INVALID_RESPONSE',
      'Provider model list response is missing a data array',
    );
  }

  const seen = new Set<string>();
  const models: string[] = [];
  for (const item of data) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const id = (item as ModelListEntry).id;
    if (typeof id !== 'string' || id.trim().length === 0) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    models.push(id);
  }
  return { ok: true, models };
};

export const fetchOpenAiStandardModels = (
  options: OpenAiStandardModelListOptions,
): Promise<OpenAiStandardModelListResult> => {
  let endpointUrl: string;
  try {
    endpointUrl = resolveOpenAiStandardModelsEndpoint(options.baseUrl);
  } catch (error) {
    return Promise.resolve(
      errorResult(
        'INVALID_BASE_URL',
        error instanceof Error ? error.message : 'Provider URL is not valid',
      ),
    );
  }

  if (options.signal?.aborted) {
    return Promise.resolve(
      errorResult('REQUEST_ABORTED', 'Provider model list request was cancelled'),
    );
  }

  let xhr: XMLHttpRequest;
  try {
    xhr = (options.xhrFactory ?? (() => new XMLHttpRequest()))();
  } catch {
    return Promise.resolve(
      errorResult('NETWORK_ERROR', 'Unable to start Provider model list request'),
    );
  }

  return new Promise((resolve) => {
    let settled = false;
    let timedOut = false;
    const signal = options.signal;
    let onAbort = () => undefined;

    const finish = (result: OpenAiStandardModelListResult) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      resolve(result);
    };

    onAbort = () => {
      if (settled) return;
      finish(
        errorResult('REQUEST_ABORTED', 'Provider model list request was cancelled'),
      );
      xhr.abort();
    };

    try {
      xhr.open('GET', endpointUrl, true);
      xhr.timeout = options.requestTimeoutMs ?? 15_000;
      xhr.setRequestHeader('Accept', 'application/json');
      const apiKey = options.apiKey?.trim() ?? '';
      if (apiKey) {
        xhr.setRequestHeader('Authorization', `Bearer ${apiKey}`);
      }
    } catch {
      finish(
        errorResult('NETWORK_ERROR', 'Unable to prepare Provider model list request'),
      );
      return;
    }

    xhr.onload = () => {
      if (settled) return;
      if (xhr.status < 200 || xhr.status >= 300) {
        finish(
          errorResult(
            'HTTP_ERROR',
            `Provider model list request failed with HTTP ${xhr.status}`,
            xhr.status,
          ),
        );
        return;
      }
      finish(parseModelListResponse(xhr.responseText ?? ''));
    };
    xhr.onerror = () =>
      finish(errorResult('NETWORK_ERROR', 'Unable to reach Provider'));
    xhr.ontimeout = () => {
      timedOut = true;
      finish(errorResult('PROVIDER_TIMEOUT', 'Provider model list request timed out'));
    };
    xhr.onabort = () => {
      if (settled) return;
      finish(
        timedOut
          ? errorResult(
              'PROVIDER_TIMEOUT',
              'Provider model list request timed out',
            )
          : signal?.aborted
            ? errorResult(
                'REQUEST_ABORTED',
                'Provider model list request was cancelled',
              )
            : errorResult(
                'NETWORK_ERROR',
                'Provider model list request was aborted',
              ),
      );
    };

    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) {
      onAbort();
      return;
    }
    try {
      xhr.send();
    } catch {
      finish(
        errorResult('NETWORK_ERROR', 'Unable to send Provider model list request'),
      );
    }
  });
};
