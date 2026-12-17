import { http, HttpResponse } from 'msw';

const GH_BASE = 'https://api.github.com';

/**
 * Default MSW handlers for the secondary GitHub endpoints fetched by
 * fetchRepoCore on a 200 response (languages / contributors / tags / readme).
 *
 * Integration tests run with `onUnhandledRequest: 'error'`, so every test
 * that triggers a successful repo fetch must register these routes.
 *
 * README defaults to a 404 (most fixture repos have none); the client logs
 * that at debug level and yields `readme: null`.
 */
export function githubExtrasHandlers() {
  return [
    http.get(`${GH_BASE}/repos/:owner/:name/languages`, () =>
      HttpResponse.json({}),
    ),
    http.get(`${GH_BASE}/repos/:owner/:name/contributors`, () =>
      HttpResponse.json([]),
    ),
    http.get(`${GH_BASE}/repos/:owner/:name/tags`, () => HttpResponse.json([])),
    http.get(`${GH_BASE}/repos/:owner/:name/readme`, () =>
      new HttpResponse(JSON.stringify({ message: 'Not Found' }), { status: 404 }),
    ),
  ];
}
