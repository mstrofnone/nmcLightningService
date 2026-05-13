# NIP-9B × Namecoin cross-link demo

> Slot renumber note (2026-05-14): originally written for slot `9A`; renumbered to `9B` after upstream feedback that `9a` is in use by [nostr-protocol/nips#2194](https://github.com/nostr-protocol/nips/pull/2194). The filename and script name (`NIP-9A-DEMO.md`, `publish-nip9a-rules.js`) are kept for git-history continuity.

Demonstrates the NIP-9B track ([nostr-protocol/nips#2331](https://github.com/nostr-protocol/nips/pull/2331)) running on a Namecoin-anchored relay, with both events signed by the same key that owns the `.bit` Namecoin name the relay enforces.

## Why this combination is interesting

- **NIP-9B** lets a community owner publish signed, machine-readable rules. Clients validate posts pre-hoc instead of waiting for moderator approval.
- **The Namecoin track** (`relay.testls.bit`, NIP-B0..B3) anchors the relay's identity in the Namecoin blockchain — TLS pin via on-chain TLSA records, NIP-05 verification via on-chain `d/<name>` records.
- **Together**: the same Namecoin name that vouches for the relay's TLS cert can also be asserted as the authority behind a NIP-9B community's rules. The optional `["namecoin", "<base>.bit"]` extension tag in the kind:34551 event provides the assertion; a verifier with a Namecoin RPC can confirm the binding without trusting any nostr-side index.

This is an **additive** layering — neither track changes for the integration. The Namecoin track ignores kind:34551 events at the wire layer (they're just normal events on the relay), and NIP-9B ignores the optional `namecoin` tag if absent.

## Running the demo

```sh
cp config.example.js config-demo.js
# Edit config-demo.js:
#   - NOSTR_PRIVATE_KEY_HEX: hex-encoded 32-byte signing key
#   - bitName: the .bit base name your key controls (e.g. "testls")
#   - namecoin: { rpcHost, rpcPort, rpcUser, rpcPass }
#   - nip9a: { communityDTag, communityName, communityDescription, humanRules } (optional overrides)

node publish-nip9a-rules.js --config=./config-demo
```

By default the script is a **dry run**: it builds both events and prints the JSON. Pass `--write-json` to write `nip9a-demo-out/community.json` and `nip9a-demo-out/rules.json` for piping through your usual relay client. Pass `--publish` to wire it through the existing `publish-announce-bit.js` machinery (TODO — TLSA-pinning logic lives there; this demo intentionally does not duplicate it).

## What gets built

Two events, both signed by the same key:

### kind:34550 — Community Definition (NIP-72)
```jsonc
{
  "kind": 34550,
  "tags": [
    ["d", "demo"],
    ["name", "<base>.bit demo community"],
    ["description", "..."],
    ["rules", "Be civil. Stay on topic. No spam. Posts subject to NIP-9B signed rules document."],
    ["p", "<owner-pubkey>", "wss://relay.testls.bit/", "moderator"],
    ["relay", "wss://relay.testls.bit/", "requests"],
    ["relay", "wss://relay.testls.bit/", "approvals"]
  ]
}
```

The freeform `rules` tag carries the human-readable summary, exactly as today.

### kind:34551 — Community Rules (NIP-9B)
```jsonc
{
  "kind": 34551,
  "tags": [
    ["d", "demo"],
    ["a", "34550:<owner-pubkey>:demo", "wss://relay.testls.bit/"],

    ["k", "1111", "16384", "50"],     // NIP-22 comments, 16 KB, 50/day
    ["k", "20", "262144", "10"],       // NIP-68 pictures, 256 KB, 10/day
    ["k", "30023", "524288", "5"],     // long-form, 512 KB, 5/day
    ["k", "21", "524288", "3"],        // NIP-71 video, 512 KB, 3/day

    ["max_event_size", "1048576"],     // 1 MiB hard cap
    ["min_rules_created_at", "1746604800"],

    ["namecoin", "<base>.bit"]         // ← cross-link
  ]
}
```

## Verifying the namecoin cross-link

Given the rules event above, anyone with a Namecoin RPC can check that the community owner is the same entity that controls the `.bit` name asserted in the `["namecoin", ...]` tag.

The simplest check (manual, for the demo):

```sh
namecoin-cli -datadir="$NMC_DATA" name_show d/<base>
```

Then either:
- Check that the JSON value's `nostr.<owner-npub>` (or equivalent) field matches the community owner pubkey, **or**
- For `_@<base>.bit` NIP-05 verification flows, check that the relay's NIP-05 sidecar resolves to the same pubkey.

A future strict verifier could do this end-to-end automatically as part of community discovery.

## Status

- NIP draft: under review at nostr-protocol/nips#2331
- Quartz protocol layer: vitorpamplona/amethyst#2758
- Amethyst UI integration: tracked at vitorpamplona/amethyst#2759, #2760, #2761
- This demo: dry-run only; `--publish` wiring is a TODO that should reuse `publish-announce-bit.js` for the TLSA-pinned websocket path.
