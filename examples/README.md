# PostgreSQL ownership demo

From the checkout root run `npm ci` and `npm run demo`.
Compare the output with [reports.txt](reports.txt). The demo injects
[postgres.json](postgres.json) into the compiled CLI. Each inventory row
contains state, port mappings, project and service. Only the inventory
changes between runs. The listener and desired publication stay fixed.
Exit codes in the output describe the simulated runs.

No Docker, network binding, database or cleanup is required.
