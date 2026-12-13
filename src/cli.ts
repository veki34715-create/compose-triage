#!/usr/bin/env node
import { inspect } from "./analyze";
import type { Runner } from "./docker";

const version: string = require("../package.json").version;
const help = `compose-triage — read-only Docker Compose startup diagnostics
Usage: compose-triage [-f PATH] [--json]
  -f PATH    Select one Compose file (default: Compose discovery)
  --json     Emit a single JSON report
  --help     Show this help
  --version  Print version
Examples:
  compose-triage
  compose-triage -f "./my project/compose.yaml" --json
Exit codes: 0 no findings, 1 findings, 2 incomplete diagnostics or invalid arguments.`;

export function format(report: Awaited<ReturnType<typeof inspect>>) {
	return [
		`Status: ${report.status}`,
		...report.findings.map((f) => {
			const command = f.nextStep.every((arg) => /^[\w./-]+$/.test(arg))
				? f.nextStep.join(" ")
				: JSON.stringify(f.nextStep);
			return (
				[f.code, f.service && `(${f.service})`, `[${f.confidence}]`, f.summary]
					.filter(Boolean)
					.join(" ") +
				"\n  Next: " +
				command
			);
		}),
		...report.errors.map((e) => `Error: ${e}`),
		...report.skippedChecks.map((s) => `Skipped: ${s}`),
	].join("\n");
}

export async function main(
	args: string[],
	run?: Runner,
	local?: () => Promise<string[] | null>,
) {
	if (args.length === 1 && args[0] === "--help")
		return { output: help, exit: 0 };
	if (args.length === 1 && args[0] === "--version")
		return { output: version, exit: 0 };
	const json = args.includes("--json");
	let file: string | undefined,
		seen = false;
	const failure = (message: string) => ({
		exit: 2,
		output: json
			? JSON.stringify({
					schemaVersion: 1,
					status: "error",
					findings: [],
					skippedChecks: ["Diagnostics unavailable."],
					errors: [message],
				})
			: `Error: ${message}`,
	});
	for (let i = 0; i < args.length; i++) {
		if (args[i] === "--json" && !seen) seen = true;
		else if (
			args[i] === "-f" &&
			!file &&
			args[i + 1] &&
			!args[i + 1]?.startsWith("-") &&
			!args[i + 1]?.includes("://") &&
			Array.from(args[i + 1] ?? "").every((c) => c.charCodeAt(0) >= 32)
		)
			file = args[++i];
		else return failure("Invalid arguments. See --help.");
	}
	try {
		const report = await inspect(file, run, local);
		return {
			output: json ? JSON.stringify(report) : format(report),
			exit: report.errors.length ? 2 : report.findings.length ? 1 : 0,
		};
	} catch {
		return failure("Inspection failed. Check Docker and Compose availability.");
	}
}
if (require.main === module)
	main(process.argv.slice(2)).then(({ output, exit }) => {
		console.log(output);
		process.exitCode = exit;
	});
