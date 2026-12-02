# Changelog

## 0.1.0

- Model provider `croli` with 5 models (gpt-6.1-sol, gpt-6-luna, claude-opus-5.5, claude-sonnet-5-5, grok-4.6), 1M context / 128K max output.
- Loopback signing shim: ECDSA P-256 device-key signature over the request body, transparent forwarding of streaming chunks and tool calls.
- Account pool: Clerk OAuth web login (PKCE + loopback callback), import from the local Croli client, manual gateway key; switch and delete in the settings card.
- Credits: balance, daily trial quota, remaining resets, next refill time, ledger, and trial-quota refill when exhausted.
- Invite prompt when adding an account (no account → invite link, account → web login).
