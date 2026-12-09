# Contributing

- `npm test` runs the suite; `npx tsc --noEmit -p tsconfig.json` and
  `npm run build` must pass too.
- Every check change needs a regression test.
- `tests/fixture-accuracy.test.ts` crawls the fixture site in
  `tests/fixtures/site/` and compares the result with
  `tests/fixtures/site/expected.json`. A new check that fires on the fixture
  needs an entry there (with `planted` if the fixture contains the problem on
  purpose). A check that fires on one of the `cleanPages` is a false positive:
  fix the check.
- `npm run fixture:serve` serves the fixture on https://127.0.0.1:4789/ with a
  self-signed certificate. Crawl it with
  `NODE_EXTRA_CA_CERTS=tests/fixtures/site/certs/cert.pem`. Pages are static
  files in `pages/`; redirects, status codes and headers are in `server.ts`.
