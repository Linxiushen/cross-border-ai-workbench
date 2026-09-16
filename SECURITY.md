# Security Policy

## Supported versions

This project is currently pre-1.0. Security fixes are developed against the current `main` branch; older revisions are not maintained separately.

## Reporting a vulnerability

Use the repository's GitHub Security tab and its private **Report a vulnerability** option when available. If private reporting is not enabled, open a public issue requesting a private contact channel **without including vulnerability details or proof of concept**. Do not disclose a vulnerability publicly before maintainers have had a chance to investigate.

Include the affected version or commit, a concise impact description, reproduction steps, and a safe way to reach you. Never include live credentials, customer data, or tokens in a report. Maintainers will acknowledge the report, investigate the impact, coordinate a fix, and agree on disclosure timing with the reporter.

For local development, the credentials in `.env.example` and `docker-compose.yml` are examples only. Do not expose these services to the public internet or reuse the values in production. Production deployments require unique secrets and a review of network access, storage permissions, and third-party provider configuration.
