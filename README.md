# DexXScan

DexXScan is a self-hosted website security assessment tool with local accounts and multiple isolated workspaces. It consists of a React dashboard and a local Node.js API backed by SQLite. The API binds to loopback by default; Nmap and OWASP ZAP are optional local integrations.

## Requirements

- Node.js 22.13 or newer
- npm

## Run locally

Install the frontend dependencies once:

```sh
npm install
```

Start the API in one terminal:

```sh
npm run backend
```

Start the dashboard in another terminal:

```sh
npm run dev
```

Open the local Vite URL shown in the terminal. The API defaults to `http://127.0.0.1:8000`; set `VITE_API_BASE_URL` in `.env` to change the frontend endpoint. The backend accepts browser requests only from local Vite and preview origins.

The API stores workspace data in `server/data.sqlite`. Set `DEXXSCAN_DB_FILE` to choose another SQLite file and `DEXXSCAN_PORT` to select another port. On first start, it imports an existing `server/data.json` (or the file named by `DEXXSCAN_DATA_FILE`) into SQLite and leaves the JSON file intact. SQLite transactions make each workspace update atomic. The server refuses non-loopback bind addresses.

## What works

- Register targets after affirming authorization.
- Verify target ownership by publishing the generated DNS TXT challenge at `_dexxscan-challenge.<domain>` or an HTTPS token file at `/.well-known/dexxscan-challenge.txt`.
- Queue, monitor, and persist real assessments.
- Check HTTPS response security headers, TLS certificate validity, cookie flags, CAA, SPF, and DMARC records.
- Check TCP reachability on five fixed common ports and passively crawl up to 10 same-origin HTTPS pages.
- Create local accounts, assign admin/member/viewer roles, and isolate data, settings, and reports by workspace.
- Optionally use Nmap TCP-connect checks and the OWASP ZAP passive spider when each local tool is configured.
- Triage findings, update settings, and generate reports from completed assessments.

Assessments require a verified target, resolve only public IPv4 addresses, pin HTTPS requests to validated addresses, reject redirects for built-in HTTP requests, and apply request timeouts. The HTTP checks use GET requests, TLS checks perform a handshake, DNS checks read records, and the network module makes TCP connection attempts to its fixed port list. The built-in crawler does not follow redirect responses. ZAP is restricted to the configured HTTPS hostname through its context.

On first backend startup, create the administrator account and workspace. Additional accounts are created by workspace admins; passwords are stored as scrypt hashes and sessions expire after 8 hours. Each workspace has its own targets, scans, findings, reports, and settings. The API still binds to loopback only; keep the machine and SQLite file protected.

The network module checks only TCP ports 22, 80, 443, 8080, and 8443 using Nmap `-sT` when configured or built-in TCP connects otherwise. Nmap receives the backend-validated public IPv4 address and uses no service/version scripts. ZAP must use a loopback API URL; its spider is constrained to the target hostname, max depth 3, one child per page, and form processing is disabled. ZAP active scanning is never run. Without ZAP, the built-in module makes at most 10 same-origin HTTPS GET requests. Neither web module injects payloads, submits forms, or exploits findings.

When the backend is offline, the dashboard can display its clearly marked local sample data, but it cannot verify targets, run scans, or generate reports that claim to contain real results.

## Build and lint

```sh
npm run build
npm run lint
```

## Deploy the dashboard to Vercel

Import this repository into Vercel with the project root set to the repository root. `vercel.json` configures the production build (`npm run build`), the `dist` output directory, and the SPA fallback for direct URL requests. Vercel can also detect Vite automatically; the checked-in settings make these build and routing choices explicit.

This deploys the static dashboard only. The bundled API defaults to `http://127.0.0.1:8000`, and the backend intentionally accepts loopback connections and local browser origins only. As a result, a Vercel-hosted dashboard can show sample data but cannot run real assessments against the local backend. A remotely hosted backend would require a separate deployment design and security changes.
