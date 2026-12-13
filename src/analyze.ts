import { isIPv4 } from "node:net";
import {
	config,
	docker,
	endpoint,
	inventory,
	listeners,
	logs,
	type Runner,
	safeName,
} from "./docker";

type Port = {
	published?: unknown;
	target?: unknown;
	protocol?: unknown;
	host_ip?: unknown;
};
type Service = { image?: string; ports?: Port[] };
type Services = Record<string, Service>;
type Container = {
	state: string;
	ports: string;
	project: string;
	service: string;
};
type Finding = {
	code: string;
	service: string | null;
	confidence: "confirmed" | "possible" | "historical";
	summary: string;
	nextStep: string[];
};
const dbEngine =
	/\b(postgres(?:ql)?|mysql|mariadb|mongodb?|redis|mssql|sqlserver|psycopg\d*|pgx)\b/i;

function containers(raw: string): Container[] {
	if (!raw.trim()) return [];
	return raw
		.trim()
		.split(/\r?\n/)
		.map((line) => {
			const fields = JSON.parse(line);
			if (
				!Array.isArray(fields) ||
				fields.length !== 4 ||
				!fields.every((s) => typeof s === "string")
			)
				throw Error();
			const [state, ports, project, service] = fields as [
				string,
				string,
				string,
				string,
			];
			return { state, ports, project, service };
		});
}

function database(line: string, services: Services) {
	const refused = /\b(?:ECONNREFUSED|connection refused)\b/i.test(line);
	if (
		!refused &&
		!/\b(?:ENOTFOUND|EAI_AGAIN|could not translate host name|no such host|name or service not known|unknown host)\b/i.test(
			line,
		)
	)
		return;
	const tokens = new Set(line.toLowerCase().split(/[^a-z0-9_.-]+/));
	const candidates = Object.keys(services).filter((name) => {
		const engine =
			services[name]?.image?.split("/").pop()?.split(/[:@]/)[0] ?? "";
		return dbEngine.test(engine) && tokens.has(name.toLowerCase());
	});
	const db = candidates.length === 1 ? candidates[0] : undefined;
	if (
		!db &&
		!dbEngine.test(line) &&
		!/\b(database|jdbc|sqlstate)\b/i.test(line)
	)
		return;
	return {
		db,
		kind: refused ? "refused TCP connection" : "hostname resolution failure",
	};
}

function binding(p: Port) {
	const ip = p.host_ip ?? "0.0.0.0";
	const port = String(p.published);
	if (
		(p.protocol ?? "tcp") !== "tcp" ||
		typeof ip !== "string" ||
		!isIPv4(ip) ||
		!/^\d{1,5}$/.test(port) ||
		+port < 1 ||
		+port > 65535 ||
		!Number.isInteger(p.target)
	)
		return;
	return { ip, port, target: p.target };
}

export async function inspect(
	file?: string,
	run: Runner = docker,
	local = listeners,
) {
	const base = file ? ["compose", "-f", file] : ["compose"];
	const next = (...args: string[]) => ["docker", ...base, ...args];
	const findings: Finding[] = [],
		skippedChecks: string[] = [],
		errors: string[] = [];
	function report() {
		const unique = <T>(a: T[]) =>
			Array.from(new Map(a.map((v) => [JSON.stringify(v), v])).values());
		return {
			schemaVersion: 1,
			status: errors.length ? "error" : findings.length ? "findings" : "ok",
			findings: unique(findings),
			skippedChecks: unique(skippedChecks),
			errors: unique(errors),
		};
	}
	const rendered = await run([...base, ...config]);
	for (const line of rendered.err.split(/\r?\n/).sort()) {
		const blank = line
			.replaceAll('\\"', '"')
			.match(
				/^(?:.*level=warning msg="|WARN\[\d+\]\s+)?The "([A-Za-z_]\w*)" variable is not set\. Defaulting to a blank string\./,
			);
		const required = rendered.failure
			? line.match(
					/^(?:error while interpolating .*?: |invalid interpolation format for .*?: )?required variable ([A-Za-z_]\w*) is missing a value/,
				)
			: null;
		const variable = required?.[1] ?? blank?.[1];
		if (variable)
			findings.push({
				service: null,
				code: blank ? "ENV_BLANK" : "ENV_REQUIRED",
				confidence: "confirmed",
				summary: blank
					? `Compose substituted an empty string for ${variable}.`
					: `Compose requires ${variable}.`,
				nextStep: next("config", "--quiet"),
			});
	}
	let services: Services, project: string;
	try {
		if (rendered.failure) throw Error();
		const data = JSON.parse(rendered.out);
		services = data.services;
		project = data.name;
		if (
			!project ||
			typeof project !== "string" ||
			!services ||
			typeof services !== "object" ||
			Array.isArray(services) ||
			Object.entries(services).some(
				([name, s]) =>
					!safeName.test(name) ||
					!s ||
					typeof s !== "object" ||
					(s.image !== undefined && typeof s.image !== "string") ||
					(s.ports !== undefined &&
						(!Array.isArray(s.ports) ||
							s.ports.some((p) => !p || typeof p !== "object"))),
			)
		)
			throw Error();
	} catch {
		errors.push(
			`Configuration: ${rendered.failure ?? "Invalid Compose output"}`,
		);
		skippedChecks.push("Ports and logs require valid configuration.");
		return report();
	}
	const names = Object.keys(services).sort();
	const ps = await run(inventory);
	let all: Container[] = [];
	try {
		if (ps.failure) throw Error();
		all = containers(ps.out);
	} catch {
		errors.push(`Container inventory: ${ps.failure ?? "Invalid output"}`);
		skippedChecks.push("Port ownership and service state unavailable.");
	}
	const ports = names.flatMap((service) =>
		(services[service]?.ports ?? []).flatMap((p) => {
			const b = binding(p);
			if (!b) {
				skippedChecks.push(`${service}: unsupported publication.`);
				return [];
			}
			return [{ service, ...b }];
		}),
	);
	if (ports.length && !errors.length) {
		const ctx = await run(endpoint);
		if (ctx.failure) errors.push(`Docker context: ${ctx.failure}`);
		const sockets =
			!ctx.failure && ctx.out.trim() === "unix:///var/run/docker.sock"
				? await local().catch(() => {
						errors.push("Local daemon identity unavailable.");
						return null;
					})
				: null;
		if (!sockets)
			skippedChecks.push(
				"Host ports require a local Linux socket and readable IPv4 listeners.",
			);
		else
			for (const { ip, port, target, service } of ports) {
				const overlaps = (addr: string, num: string) =>
					num === port &&
					(addr === ip || ip === "0.0.0.0" || addr === "0.0.0.0");
				let own = false,
					other = false,
					ambiguous = false;
				for (const c of all) {
					if (!["running", "paused", "restarting"].includes(c.state)) continue;
					for (const part of c.ports.split(/,\s*/)) {
						const m = part.match(/^([\d.]+):(\d+)->(\d+)\/tcp$/);
						if (!m) {
							if (
								part.includes("->") &&
								part.endsWith("/tcp") &&
								!part.startsWith("[")
							)
								ambiguous = true;
							continue;
						}
						if (!overlaps(m[1] ?? "", m[2] ?? "")) continue;
						if (
							c.project === project &&
							c.service === service &&
							Number(m[3]) === target &&
							m[1] === ip
						)
							own = true;
						else if (c.project !== project || c.service !== service)
							other = true;
						else ambiguous = true;
					}
				}
				if (ambiguous)
					skippedChecks.push(`${service}: incomplete mapping comparison.`);
				const occupied = sockets.some((s) => {
					const [addr, num] = s.split(":");
					return overlaps(addr ?? "", num ?? "");
				});
				if (other || (!own && occupied))
					findings.push({
						code: "HOST_TCP",
						service,
						confidence: other ? "confirmed" : "possible",
						summary:
							"TCP " +
							ip +
							":" +
							port +
							(other
								? " overlaps a different container publication."
								: " has a listener. Ownership is unverified."),
						nextStep: ["docker", "ps"],
					});
			}
	}
	for (const service of names) {
		const result = await run([...base, ...logs, service]);
		if (result.failure) {
			errors.push(`${service} logs: ${result.failure}`);
			skippedChecks.push(`${service}: logs unavailable.`);
			continue;
		}
		const states = all
			.filter((c) => c.project === project && c.service === service)
			.map((c) => c.state);
		const state =
			states.length === 1 &&
			/^(running|exited|created|paused|restarting|dead)$/.test(states[0] ?? "")
				? ` Current container state: ${states[0]}.`
				: "";
		for (const line of result.out.split(/\r?\n/)) {
			const event = database(line, services);
			if (event)
				findings.push({
					code: "DB_CONNECTION",
					service,
					confidence: "historical",
					summary: `Recent logs recorded a database ${event.kind}.${state}`,
					nextStep: event.db
						? next("logs", "--tail", "40", event.db)
						: next("ps", "-a"),
				});
		}
	}
	return report();
}
