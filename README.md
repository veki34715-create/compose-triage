# compose-triage

What to run after `docker compose up` fails? From the project directory,
run `compose-triage` for a read-only report with one next step per finding.
It combines Compose's own configuration and warnings with running port
mappings, container state and recent logs. A static YAML check alone cannot
tell which container already publishes a port.

## Try it without Docker

With Git, Node.js 22+ and npm, run the following from a fresh checkout.

```sh
git clone https://github.com/veki34715-create/compose-triage.git
cd compose-triage
npm ci
npm run build
npm run demo
```

The [fixture](examples/postgres.json) declares a PostgreSQL service called
`db` in project `shop`. TCP port 5432 already has a listener. Changing
only the container inventory produces these [reports](examples/reports.txt).

```text
unrelated (exit 1)
Status: findings
HOST_TCP (db) [confirmed] TCP 0.0.0.0:5432 overlaps a different container publication.
  Next: docker ps
expected (exit 0)
Status: ok
unknown (exit 1)
Status: findings
HOST_TCP (db) [possible] TCP 0.0.0.0:5432 has a listener. Ownership is unverified.
  Next: docker ps
```

The first container belongs to another project. In the second case the
project, service, address and target match. In the last case the listener
alone cannot identify the owner. The demo never touches port 5432.

## Run on your project

Install Docker with the Compose v2 plugin and start your daemon.
From the built checkout run `npm link` to register the local executable,
then change to your Compose directory. Alternatively, invoke
`node /absolute/path/to/compose-triage/dist/cli.js` from that directory.

```sh
compose-triage
compose-triage -f "./local project/compose.yaml" --json
compose-triage --help
compose-triage --version
```

Compose discovers the project unless you supply one local file with `-f`.
Use a relative or absolute path, prefixing leading dashes with `./`.
Use help or version alone. Text is the default. With `--json`, stdout
contains one document conforming to [schema v1](schema.json).

```json
{
  "schemaVersion": 1,
  "status": "findings",
  "findings": [{
    "code": "HOST_TCP",
    "service": "db",
    "confidence": "possible",
    "summary": "TCP 0.0.0.0:5432 has a listener. Ownership is unverified.",
    "nextStep": ["docker", "ps"]
  }],
  "skippedChecks": [],
  "errors": []
}
```

Service is null when unknown. Suggested commands are argument arrays,
including the executable. Text also uses arrays for paths needing quoting.
Review arguments before running them. Never pass a report to a shell.

| Exit | Status | Meaning |
| --- | --- | --- |
| 0 | ok | No findings from completed checks |
| 1 | findings | At least one finding |
| 2 | error | Invalid arguments, configuration or execution failure |

Errors take precedence over findings. Valid partial evidence stays in the
report. Check skippedChecks even on exit 0. Unsupported cases alone do
not raise the exit code.

## Evidence and limits

- **Variables** — ENV_BLANK and ENV_REQUIRED use recognized English Compose
  warnings and errors. Compose handles defaults and environment loading.
  Required variables can prevent port and log analysis. Compose versions
  or localized messages with different wording may escape detection.
- **Host TCP** — HOST_TCP compares single fixed IPv4 publications against
  Docker mappings and Linux listening sockets. A wildcard overlaps any
  IPv4 address. Exposed or internal ports alone do not count. UDP, dynamic
  ports, unexpanded ranges and IPv6 are unsupported. Compose may normalize
  ranges into individual bindings. Host checks require Linux, the default
  Unix socket, matching daemon and local hostnames, no DOCKER_HOST or
  DOCKER_CONTEXT override and readable /proc/net/tcp. Forwarded sockets,
  custom network defaults and isolated network namespaces can invalidate
  those assumptions. Container labels indicate ownership. Snapshots can race.
- **Database connectivity** — DB_CONNECTION requires a refusal or name
  resolution failure and database evidence on the same line, such as a
  PostgreSQL driver or a service name with a recognized database image.
  A unique matching service gets a logs suggestion. Otherwise check project
  status. State is shown for a single matching application container.
  Historical lines can predate recovery. Multiline errors and unfamiliar
  drivers may be missed, and unrelated mentions can cause false positives.

## Privacy and platform coverage

Docker commands use fixed argument patterns without a shell. The CLI
requests 80 recent lines per container by service, with a 10-second
timeout and 1 MiB per output stream per command. Truncation is an error.
It reads Compose config and logs, Docker inventory, context and daemon
identity. It never repairs or starts containers, runs suggested commands,
uploads logs or sends telemetry. Docker uses its configured endpoint.
Use trusted Docker tooling and review project references before inspection.

Raw output, values and custom error messages are omitted. Reports can
identify services, variable names, host addresses, ports and selected file
paths. Review before sharing. Suggested Docker commands may show sensitive
data directly.

Local live testing used Linux, Node 24, Docker 29 and Compose 2.40.
[CI](.github/workflows/ci.yml) targets Linux, macOS and Windows with
Node 22 and synthetic data. Live Docker behavior on macOS and Windows
is unverified. See [Contributing](CONTRIBUTING.md) and [Security](SECURITY.md).
