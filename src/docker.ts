import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { endianness, hostname } from "node:os";

const identity = ["info", "--format", "{{.Name}}"];
export const inventory = [
	"ps",
	"-a",
	"--format",
	'[{{json .State}},{{json .Ports}},{{json (.Label "com.docker.compose.project")}},{{json (.Label "com.docker.compose.service")}}]',
];
export const endpoint = [
	"context",
	"inspect",
	"--format",
	"{{.Endpoints.docker.Host}}",
];
export const config = ["config", "--format", "json"];
export const logs = ["logs", "--no-color", "--no-log-prefix", "--tail", "80"];
export const safeName = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/;
export type Result = { out: string; err: string; failure?: string };
export type Runner = (args: string[]) => Promise<Result>;

function allowed(args: string[]) {
	const same = (a: string[], b: string[]) =>
		a.length === b.length && a.every((x, i) => x === b[i]);
	if (same(args, identity) || same(args, inventory) || same(args, endpoint))
		return true;
	if (args[0] !== "compose") return false;
	const op = args.slice(args[1] === "-f" && args[2] && args[2] !== "-" ? 3 : 1);
	return (
		same(op, config) ||
		(same(op.slice(0, -1), logs) && safeName.test(op.at(-1) ?? ""))
	);
}

export const docker: Runner = async (args) => {
	if (!allowed(args)) throw Error("Operation outside inspection allowlist");
	return new Promise((resolve) => {
		const child = execFile(
			"docker",
			args,
			{
				shell: false,
				windowsHide: true,
				timeout: 10000,
				killSignal: "SIGKILL",
				maxBuffer: 1024 * 1024,
			},
			(error, out, err) => {
				const failure = !error
					? undefined
					: error.code === "ENOENT"
						? "Docker executable missing"
						: error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"
							? "Output truncated"
							: error.killed
								? "Command timed out"
								: /compose.*(?:not a docker command|unknown command)|unknown shorthand flag: 'f'/.test(
											err,
										)
									? "Compose plugin unavailable"
									: /no configuration file provided|no such file or directory/i.test(
												err,
											)
										? "Configuration file missing"
										: /cannot connect|daemon is running|failed to connect/i.test(
													err,
												)
											? "Docker daemon unreachable"
											: "Docker command failed";
				resolve({ out, err, failure });
			},
		);
		child.stdin?.end();
	});
};

// Read listening sockets without opening or probing any ports.
export async function listeners(): Promise<string[] | null> {
	if (
		process.platform !== "linux" ||
		process.env.DOCKER_HOST ||
		process.env.DOCKER_CONTEXT
	)
		return null;
	const daemon = await docker(identity);
	if (daemon.failure) throw Error();
	if (daemon.out.trim() !== hostname()) return null;
	try {
		const rows = (await readFile("/proc/net/tcp", "utf8"))
			.trim()
			.split("\n")
			.slice(1);
		return rows.flatMap((row) => {
			const fields = row.trim().split(/\s+/);
			if (fields[3] !== "0A") return [];
			const match = fields[1]?.match(/^([\dA-F]{8}):([\dA-F]{4})$/);
			if (!match?.[1] || !match[2]) throw Error();
			const port = match[2];
			const bytes = Buffer.from(match[1], "hex");
			if (endianness() === "LE") bytes.reverse();
			return [`${[...bytes].join(".")}:${Number.parseInt(port, 16)}`];
		});
	} catch {
		return null;
	}
}
