export interface SentRequest {
  url: string;
  headers: Headers;
  // Wire JSON of a provider request, inspected freely by assertions.
  body: Record<string, any>;
  signal: AbortSignal | null | undefined;
}

/**
 * Stands in for `fetch` inside a provider SDK: it records what would have
 * left the process and answers with a canned response. No network is used.
 */
export function fakeTransport(
  respond: (request: SentRequest) => Response | Promise<Response>,
): { transport: typeof fetch; sent: SentRequest[] } {
  const sent: SentRequest[] = [];
  const transport = async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const request: SentRequest = {
      url: input instanceof Request ? input.url : input.toString(),
      headers: new Headers(init?.headers),
      body:
        typeof init?.body === 'string'
          ? (JSON.parse(init.body) as Record<string, any>)
          : {},
      signal: init?.signal,
    };
    sent.push(request);
    return respond(request);
  };
  return { transport: transport, sent };
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}
