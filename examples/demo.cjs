const { main } = require("../dist/cli.js");
const fixture = require("./postgres.json");
async function demo() {
	for (const [name, rows] of Object.entries(fixture.cases)) {
		const run = async (args) => ({
			err: "",
			out: args.includes("config")
				? JSON.stringify(fixture.config)
				: args[0] === "ps"
					? rows.map((r) => JSON.stringify(r)).join("\n")
					: args[0] === "context"
						? "unix:///var/run/docker.sock"
						: "",
		});
		const result = await main([], run, async () => fixture.listeners);
		console.log(`${name} (exit ${result.exit})\n${result.output}`);
	}
}
demo();
