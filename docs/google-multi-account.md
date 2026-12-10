# Google multi-account integration

## Architecture

The Node sidecar owns Google authentication and all credentials. `google-accounts.json` stores only account metadata (a randomly generated internal ID, stable Google subject ID, display data, scopes, service settings and monitoring checkpoints). Each account's access and refresh token is stored under an opaque per-account key through `secrets.mjs`: Keychain on macOS, DPAPI on Windows, and Secret Service on Linux. The shared OAuth client is also stored only through that secret store.

Every Gmail account gets an independent `MCPClientManager` connection named from its internal account ID. The AI receives fixed account-aware tools (`google_accounts`, `google_add_account`, `google_gmail`, and `google_gmail_search`) instead of one tool set per account. Gmail results remain marked as untrusted data; write tools require an explicit account and confirmation.

## Google Cloud setup

1. Create or select a Google Cloud project and enable **Gmail API** and **Gmail MCP API**.
2. Configure the OAuth consent screen and add each person as a test user while the app is in testing.
3. Create an OAuth client suitable for Serrah's loopback callback. Register exactly `http://127.0.0.1:41999/oauth/google/callback` as its redirect URI when using a Web client. In Google Auth Platform, enable **Use this client for an AI-powered agent**.
4. Configure the client from the Serrah chat using the secure `google_configure_oauth` tool; it prompts for both values in masked fields. Do not put them in `.env`, `mcp.json`, or source control.
5. Add each account from **Abilities → Connections → Add Google account**. The browser always shows Google's account chooser.

Google's current primary Gmail MCP endpoint is `https://gmailmcp.googleapis.com/mcp/v1` using Streamable HTTP. It supports form elicitation for sensitive actions. The initial account consent asks only for identity scopes and `gmail.readonly`; later service capabilities should be granted incrementally.

## Privacy and operations

Tokens never cross the panel or model boundary. Refresh preserves the old refresh token if Google omits a replacement. An invalid/revoked token only marks that account as needing login; other accounts stay connected. Monitoring is opt-in per account, defaults to a 60-second interval, retains a bounded notification checkpoint, and does not trigger actions from email content.

## Manual verification

1. Connect two separate Google accounts using the same OAuth client.
2. Confirm they receive separate internal IDs and credentials in the OS store.
3. Run `google_gmail_search` with `is:unread` and verify every result identifies the correct account.
4. Reconnect or remove one account and verify the other can still search Gmail.
5. Enable monitoring for one account and verify a newly received unread thread is reported once.

## Current limitations

Google's MCP tool schemas and result shapes are discovered at runtime. The integration therefore does not assume a non-existent `list unread` operation and uses `search_threads` when it is exposed. A live mailbox test cannot run without a configured Google project and two consenting Google accounts. Native Gmail REST history-based sync is intentionally not used by this MCP-only implementation; it should be added only after separately requesting the REST scopes and implementing Gmail `history.list` checkpoint handling.
