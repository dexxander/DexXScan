# DexXScan (In Development)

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

Copy `.env.example` to `.env` before starting either process. Open the local Vite URL shown in the terminal. The example enables a shared, unauthenticated test workspace. Set `DEXXSCAN_AUTH_DISABLED=false` to use the built-in local-account setup and login flow instead. The backend accepts local Vite origins by default.

The API stores workspace data in `server/data.sqlite`. Set `DEXXSCAN_DB_FILE` to choose another SQLite file and `DEXXSCAN_PORT` to select another port. On first start, it imports an existing `server/data.json` (or the file named by `DEXXSCAN_DATA_FILE`) into SQLite and leaves the JSON file intact. SQLite transactions make each workspace update atomic. The server refuses non-loopback binds unless remote access is explicitly enabled.

## What works

- Register targets after affirming authorization.
- Verify target ownership by publishing the generated DNS TXT challenge at `_dexxscan-challenge.<domain>` or an HTTPS token file at `/.well-known/dexxscan-challenge.txt`.
- Queue, monitor, and persist real assessments.
- Check HTTPS response security headers, TLS certificate validity, cookie flags, CAA, SPF, and DMARC records.
- Check TCP reachability on five fixed common ports and passively crawl up to 10 same-origin HTTPS pages.
- Create local accounts, assign admin/member/viewer roles, and isolate data, settings, and reports by workspace when authentication is enabled.
- Optionally use Nmap TCP-connect checks and the OWASP ZAP passive spider when each local tool is configured.
- Triage findings, update settings, and generate reports from completed assessments.

Assessments require a verified target, resolve only public IPv4 addresses, pin HTTPS requests to validated addresses, reject redirects for built-in HTTP requests, and apply request timeouts. The HTTP checks use GET requests, TLS checks perform a handshake, DNS checks read records, and the network module makes TCP connection attempts to its fixed port list. The built-in crawler does not follow redirect responses. ZAP is restricted to the configured HTTPS hostname through its context.

When authentication is enabled, create the administrator account and workspace on first backend startup. Additional accounts are created by workspace admins; passwords are stored as scrypt hashes and sessions expire after 8 hours. Each workspace has its own targets, scans, findings, reports, and settings. Keep the machine and SQLite file protected. The no-auth test mode shares one workspace with every visitor and should only be used on a trusted test deployment.

The network module checks only TCP ports 22, 80, 443, 8080, and 8443 using Nmap `-sT` when configured or built-in TCP connects otherwise. Nmap receives the backend-validated public IPv4 address and uses no service/version scripts. ZAP must use a loopback API URL; its spider is constrained to the target hostname, max depth 3, one child per page, and form processing is disabled. ZAP active scanning is never run. Without ZAP, the built-in module makes at most 10 same-origin HTTPS GET requests. Neither web module injects payloads, submits forms, or exploits findings.

The dashboard now requires the API and does not substitute sample targets, findings, scans, or reports when the API is unavailable. Configure the deployed API URL before building the frontend.

## Build and lint

```sh
npm run build
npm run lint
```

## Deploy the dashboard to Vercel

Import this repository into Vercel with the project root set to the repository root. `vercel.json` configures the production build (`npm run build`), the `dist` output directory, and the SPA fallback for direct URL requests. Vercel can also detect Vite automatically; the checked-in settings make these build and routing choices explicit.

Vercel hosts the static dashboard; deploy the API separately on a persistent Node/Docker host because it runs assessments and stores state in SQLite. Configure `VITE_API_BASE_URL` in Vercel as the public HTTPS URL of that API, then redeploy the frontend. Set `DEXXSCAN_ALLOWED_ORIGINS` on the API to the exact Vercel origin, such as `https://your-project.vercel.app`.

### Deploy the API to Render

The included `render.yaml` deploys the Docker API as a free Render web service, binds it to Render's `PORT`, and allows browser requests from `https://dexxscan.vercel.app`. To deploy, connect this repository to Render and create a Blueprint from the repository root. The free service has an ephemeral filesystem: SQLite data can be lost when the service spins down, restarts, or redeploys. Free instances also spin down after 15 minutes without traffic, so the first request afterward can take about a minute. Use this setup for temporary testing only. A persistent SQLite database on Render requires a paid service with a persistent disk.

To skip DNS/HTTPS ownership verification for your own site, add `DEXXSCAN_UNVERIFIED_TARGETS` in the Render API service's Environment settings. Set it to the exact hostname or comma-separated hostnames you control, without a scheme or path (for example, `example.com,www.example.com`). Only exact listed hostnames skip the challenge; other targets still require verification. This server-side allowlist is needed because the test API is public and has no login. The authorization checkbox remains required.

After the service is live, copy its public HTTPS URL from Render. In the Vercel project, add `VITE_API_BASE_URL` with that URL for the Production environment, then redeploy the frontend. Check `<API URL>/api/v1/health` returns a healthy response, and reload `https://dexxscan.vercel.app/`.

This Blueprint deliberately enables unauthenticated test mode. Anyone who can access the API shares the same workspace, so use it only for trusted testing until authentication is enabled. For production use, set `DEXXSCAN_AUTH_DISABLED=false` and complete the local administrator setup before sharing the service.

For a Docker host, set `DEXXSCAN_ALLOWED_ORIGINS` to the frontend origin and start the API with `docker compose up --build -d`. The Compose service stores its SQLite database in a persistent Docker volume. The sample Compose configuration disables authentication for testing; everyone who can access the deployment shares the same workspace. Keep that mode on a private/trusted test deployment. Set `DEXXSCAN_AUTH_DISABLED=false` to require the existing local-account setup and login flow. Authentication is not integrated with Supabase.
