# Security policy

## Supported versions

Security fixes are released for the 1.0.x line.

| Version | Supported |
| ------- | --------- |
| 1.0.x   | Yes       |
| 0.x     | No        |

## Reporting a vulnerability

Report security issues privately through [GitHub Security Advisories](https://github.com/shashikanth-gs/a2a-mcp-skillmap/security/advisories/new). Do not open a public issue for a suspected vulnerability.

We aim to:

- acknowledge a report within 1 business day;
- ship a patch release within 7 days of confirming a high-severity issue.

## Design

- The HTTP listener binds to loopback by default, validates `Host` and `Origin`, and requires inbound authentication for any other bind address.
- Tokens and custom headers for an agent are sent only to the origin of that agent's configured URL. Other origins need an explicit `allowedHosts` entry and receive no credentials. Redirects on A2A operations are refused.
- Tokens come from the environment or the config file, never from a CLI flag, and are redacted in logs.

[docs/security.md](docs/security.md) describes the trust model, the network policy, secret handling and input validation.
