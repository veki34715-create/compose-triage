# Contributing

Use Node.js 22+ and npm. Run `npm ci`, then `npm run lint`,
`npm run typecheck`, `npm test` and `npm run build`. The tests compile
the CLI and run with Node's test runner. No Docker daemon is needed.

For a proposed diagnostic, describe the evidence and false positives first.
Add synthetic inputs to the fake runner in `test/cli.test.cjs`. It accepts
Docker argument arrays and returns stdout, stderr and optional failure
categories. Inject a listener snapshot separately. Keep real logs, paths,
credentials and generated configuration out of Git.

Add the analysis in `src/analyze.ts`, reuse the read-only runner, and
update the schema and documentation. Test both formats, affected services,
missing evidence, exit precedence and privacy with fake secrets. Keep
additional Docker operations narrowly allowlisted and bounded. Include
manual test details in your PR if you used Docker.
