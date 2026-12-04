# Changelog

## 0.1.1

- **Access check on every account route.** Requests under `/plugins/dsh-connect-croli/*` now ask the composition's `connection` service for a rejection first (`requestRejection`), the same Host/Origin fence and browser-cookie gate the bundled `open-in-app` plugin uses. Before this, any page open in the user's browser could read the account list or trigger a credential import. The routes mount only when that service is present, and a throwing fence fails closed.
- **Model selection in the settings card.** The card had no model UI while the plugin also hid the auto-generated settings form, so there was nowhere to choose which Croli models appear in the model picker.
- **`enabledModelIds` read through its volatile reference.** The value is a live `.get()` reference, so the old `Array.isArray()` test always looked empty and every model was shown regardless of the saved selection.
- **`loader/volatile-update` re-reads the config.** The event carries a list of changed paths, not the new config object; the handler now re-reads the live config and calls `registration.replace(["croli"])` so the catalog refreshes.
- **No startup credential warm-up.** The gateway key is resolved on the first chat request only, so enabling the plugin no longer reads the device key or exchanges a token in the background.

## 0.1.0

- Model provider `croli` with 5 models (gpt-6.1-sol, gpt-6-luna, claude-opus-5.5, claude-sonnet-5-5, grok-4.6), 1M context / 128K max output.
- Loopback signing shim: ECDSA P-256 device-key signature over the request body, transparent forwarding of streaming chunks and tool calls.
- Account pool: Clerk OAuth web login (PKCE + loopback callback), import from the local Croli client, manual gateway key; switch and delete in the settings card.
- Credits: balance, daily trial quota, remaining resets, next refill time, ledger, and trial-quota refill when exhausted.
- Invite prompt when adding an account (no account → invite link, account → web login).
