# DexXScan (Still in development)



DexXScan is a self-hosted, single-workspace website configuration assessment tool. It consists of a React dashboard and a local Node.js API backed by SQLite. The API binds to loopback by default and does not require third-party runtime packages.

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
- Verify target ownership by publishing the generated DNS TXT challenge at `_dexxscan-challenge.<domain>`.
- Queue, monitor, and persist real passive assessments.
- Check HTTPS response security headers, TLS certificate validity, cookie flags, CAA, SPF, and DMARC records.
- Triage findings, update settings, and generate reports from completed assessments.

Assessments require a verified target, resolve only public IPv4 addresses, pin HTTPS requests to validated addresses, reject redirects, and apply request timeouts. The scan engine sends one HTTPS GET for header and cookie checks, performs a TLS handshake, and reads DNS records. It does not crawl, exploit, inject payloads, or scan ports.

Network exposure (Nmap), web vulnerability probing (OWASP ZAP), HTTP-file ownership verification, user accounts, and multi-workspace support are not implemented. Those modules are disabled in the interface. The local API has no user authentication; keep it on a trusted machine and do not expose its port to a network.

When the backend is offline, the dashboard can display its clearly marked local sample data, but it cannot verify targets, run scans, or generate reports that claim to contain real results.

## Build and lint

```sh
npm run build
npm run lint
```
