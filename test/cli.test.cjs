const { test } = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const Ajv = require("ajv");
const validate = new Ajv().compile(require("../schema.json"));
const { main } = require("../dist/cli.js");
const { docker } = require("../dist/docker.js");
const fixture = require("../examples/postgres.json");
const secret = "FAKE_PRIVATE_VALUE";
const warning =
	'level=warning msg="The \\"MISSING\\" variable is not set. Defaulting to a blank string."';
const file = "./files with spaces/compose.yaml";
const config = {
	name: "shop",
	services: {
		app: { environment: { PASSWORD: secret } },
		db: { image: "postgres:16" },
	},
};

async function check(opts = {}, exit = 0) {
	const run = async (args) => {
		if (args[0] === "compose") assert.deepEqual(args.slice(1, 3), ["-f", file]);
		if (args.includes("config"))
			return {
				out: opts.raw ?? JSON.stringify(opts.config ?? config),
				err: opts.err ?? secret,
				failure: opts.failure,
			};
		if (args[0] === "context")
			return { out: opts.context ?? "unix:///var/run/docker.sock", err: "" };
		if (args[0] === "ps")
			return {
				out: (opts.rows ?? []).map((r) => JSON.stringify(r)).join("\n"),
				err: secret,
				failure: opts.ps,
			};
		assert(args.includes("logs"));
		return {
			out: args.at(-1) === "app" ? (opts.log ?? "") : "",
			err: secret,
			failure: opts.logs,
		};
	};
	const local = async () => opts.sockets ?? [];
	const args = ["-f", file];
	const text = await main(args, run, local);
	const json = await main([...args, "--json"], run, local);
	for (const result of [text, json]) {
		assert.equal(result.exit, exit, result.output);
		assert(!result.output.includes(secret));
	}
	const report = JSON.parse(json.output);
	assert(validate(report), JSON.stringify(validate.errors));
	assert.equal(report.status, ["ok", "findings", "error"][exit]);
	return report;
}
test("healthy project and successful Compose defaults need no warning", async () => {
	assert.deepEqual((await check({ err: "" })).findings, []);
});
test("Compose blank substitution", async () => {
	const r = await check({ err: warning }, 1);
	assert.equal(r.findings[0].code, "ENV_BLANK");
	assert.match(r.findings[0].summary, /MISSING/);
});
test("required variable survives configuration failure without custom text", async () => {
	const r = await check(
		{
			failure: "Docker command failed",
			err:
				"error while interpolating services.app.image: required variable IMAGE is missing a value: " +
				secret,
		},
		2,
	);
	assert.equal(r.findings[0].code, "ENV_REQUIRED");
	assert.equal(r.findings[0].service, null);
	assert(r.skippedChecks.length);
});
for (const [name, rows] of Object.entries(fixture.cases)) {
	test(`PostgreSQL port: ${name}`, async () => {
		const r = await check(
			{ config: fixture.config, rows, sockets: fixture.listeners },
			name === "expected" ? 0 : 1,
		);
		assert.equal(
			r.findings[0]?.confidence,
			{ unrelated: "confirmed", unknown: "possible" }[name],
		);
	});
}
const publication = (...ports) => ({
	name: "shop",
	services: { db: { ports, expose: [5432] } },
});
test("expose and target without publication never become host checks", async () => {
	const r = await check({
		config: publication({ target: 5432 }),
		sockets: fixture.listeners,
	});
	assert.equal(r.findings.length, 0);
});
test("UDP, IPv6, dynamic and range skipped", async () => {
	const r = await check({
		config: publication(
			...[
				{ protocol: "udp" },
				{ host_ip: "::" },
				{ published: "0" },
				{ published: "5432-5434" },
			].map((p) => ({ target: 5432, published: "5432", ...p })),
		),
		sockets: fixture.listeners,
	});
	assert(r.skippedChecks.length);
});
test("remote context skips ownership", async () => {
	const r = await check({
		config: fixture.config,
		context: "ssh://remote",
		rows: fixture.cases.unrelated,
	});
	assert(r.skippedChecks.length);
});
test("address, published port and protocol matter", async () => {
	const specific = publication({
		host_ip: "127.0.0.1",
		published: "5432",
		target: 80,
	});
	await check({
		config: specific,
		rows: [
			[
				"running",
				"127.0.0.2:5432->80/tcp, 0.0.0.0:5432->80/udp, 5432/tcp",
				"",
				"",
			],
		],
		sockets: ["127.0.0.2:5432", "127.0.0.1:80"],
	});
	await check({ config: specific, rows: fixture.cases.unrelated }, 1);
});
test("historical refusal with state and known service", async () => {
	const r = await check(
		{
			log: `postgres://user:${secret}@db:5432 ECONNREFUSED\nrecovered`,
			rows: [["exited", "", "shop", "app"]],
		},
		1,
	);
	const f = r.findings[0];
	assert.equal(f.service, "app");
	assert.equal(f.confidence, "historical");
	assert.match(f.summary, /exited/);
	assert.deepEqual(f.nextStep, [
		"docker",
		"compose",
		"-f",
		file,
		"logs",
		"--tail",
		"40",
		"db",
	]);
});
test("database DNS failure without known target", async () => {
	const r = await check(
		{ log: `mysql getaddrinfo ENOTFOUND elsewhere ${secret}` },
		1,
	);
	assert.deepEqual(r.findings[0].nextStep.slice(-2), ["ps", "-a"]);
});
test("irrelevant network or authentication errors", async () => {
	await check({
		log:
			"webhook ECONNREFUSED\ngetaddrinfo ENOTFOUND api\npostgres password rejected " +
			secret,
	});
});
for (const failure of [
	"Docker executable missing",
	"Compose plugin unavailable",
	"Configuration file missing",
	"Command timed out",
	"Output truncated",
]) {
	test(failure, async () => {
		assert((await check({ failure }, 2)).errors.length);
	});
}
test("invalid config and unsafe service identifiers", async () => {
	await check({ raw: secret }, 2);
	await check({ config: { name: "x", services: { [`--${secret}`]: {} } } }, 2);
});
test("unreachable daemon preserves warning and reports missing logs", async () => {
	const r = await check(
		{ err: warning, ps: "Docker daemon unreachable", logs: "Output truncated" },
		2,
	);
	assert.equal(r.findings.length, 1);
	assert(r.errors.length >= 2);
});
test("runner rejects mutations and option injection", async () => {
	for (const args of [
		["compose", "up"],
		["compose", "down"],
		["restart", "db"],
		["rm", "app"],
		["compose", "exec", "app", "ls"],
		[
			"compose",
			"logs",
			"--no-color",
			"--no-log-prefix",
			"--tail",
			"80",
			"--follow",
		],
	])
		await assert.rejects(docker(args), /allowlist/);
});
test("built CLI accepts help and version and returns a single JSON argument error", () => {
	const cli = (...args) =>
		execFileSync(process.execPath, ["dist/cli.js", ...args], {
			encoding: "utf8",
			stdio: "pipe",
		});
	assert.match(cli("--help"), /Usage/);
	assert.equal(cli("--version").trim(), "0.1.0");
	assert.throws(
		() => cli("--json", secret),
		(e) =>
			e.status === 2 &&
			validate(JSON.parse(e.stdout)) &&
			!e.stdout.includes(secret),
	);
});
test("DNS failure identifies a database image by the exact host token", async () => {
	const r = await check({ log: "getaddrinfo ENOTFOUND db" }, 1);
	assert.equal(r.findings[0].nextStep.at(-1), "db");
	await check({ log: "getaddrinfo ENOTFOUND db.example.org" });
});
test("custom required message cannot inject a blank warning", async () => {
	const r = await check(
		{
			failure: "Docker command failed",
			err: `required variable KEY is missing a value: The "${secret}" variable is not set. Defaulting to a blank string.`,
		},
		2,
	);
	assert.equal(r.findings[0].code, "ENV_REQUIRED");
});
