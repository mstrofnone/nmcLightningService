#!/usr/bin/env node
// ============================================================================
// NIP-9A NAMECOIN CROSS-LINK DEMO
// ============================================================================
// Builds and publishes a paired (kind:34550 + kind:34551) community on
// relay.testls.bit, demonstrating the NIP-9A track and the Namecoin track
// working together.
//
// Both events are signed by the same key that owns the .bit Namecoin name
// the relay enforces (so the community owner identity is anchored on-chain).
// The kind:34551 carries an optional `["namecoin", "<base>.bit"]` tag that
// self-asserts which Namecoin name vouches for the rules document — a
// verifier with a Namecoin RPC can confirm the binding without trusting any
// nostr-side index.
//
// NIP draft: https://github.com/nostr-protocol/nips/pull/2331
// Quartz layer: https://github.com/vitorpamplona/amethyst/pull/2758
//
// Usage:
//   node publish-nip9a-rules.js [--config=./config-mstrofnone]
//
// ============================================================================

const fs = require('fs');
const path = require('path');
const { finalizeEvent, getPublicKey } = require('nostr-tools/pure');
const { hexToBytes } = require('nostr-tools/utils');
const nip19 = require('nostr-tools/nip19');

// ─── Config ──────────────────────────────────────────────────────────────
const cfgArg = process.argv.find((a) => a.startsWith('--config='));
const cfgPath = cfgArg ? cfgArg.slice('--config='.length) : './config';
const config = require(path.resolve(cfgPath));

const COMMUNITY_D_TAG = config.nip9a?.communityDTag || 'demo';
const COMMUNITY_NAME = config.nip9a?.communityName || `${config.bitName}.bit demo community`;
const COMMUNITY_DESC = config.nip9a?.communityDescription ||
  'A demo community on a Namecoin-anchored relay.';
const COMMUNITY_HUMAN_RULES = config.nip9a?.humanRules ||
  'Be civil. Stay on topic. No spam. Posts subject to NIP-9A signed rules document.';

const KIND_COMMUNITY = 34550;
const KIND_RULES = 34551;

// ─── Build kind:34550 community ──────────────────────────────────────────
function buildCommunityEvent(sk, pubkey) {
  const tags = [
    ['d', COMMUNITY_D_TAG],
    ['name', COMMUNITY_NAME],
    ['description', COMMUNITY_DESC],
    ['rules', COMMUNITY_HUMAN_RULES],
    // The owner is also a moderator.
    ['p', pubkey, 'wss://relay.testls.bit/', 'moderator'],
    ['relay', 'wss://relay.testls.bit/', 'requests'],
    ['relay', 'wss://relay.testls.bit/', 'approvals'],
  ];
  return finalizeEvent(
    { kind: KIND_COMMUNITY, created_at: Math.floor(Date.now() / 1000), tags, content: '' },
    sk,
  );
}

// ─── Build kind:34551 rules ──────────────────────────────────────────────
function buildRulesEvent(sk, pubkey) {
  const communityAddr = `${KIND_COMMUNITY}:${pubkey}:${COMMUNITY_D_TAG}`;
  const now = Math.floor(Date.now() / 1000);

  const tags = [
    ['d', COMMUNITY_D_TAG],
    // Bind to the kind:34550 community (NIP-72 binding).
    ['a', communityAddr, 'wss://relay.testls.bit/'],

    // Allowed kinds. Format: ["k", kind, max-bytes?, max-per-author-per-day?]
    ['k', '1111', '16384', '50'], // NIP-22 comments
    ['k', '20', '262144', '10'], // NIP-68 picture posts (bigger payload, lower quota)
    ['k', '30023', '524288', '5'], // long-form articles
    ['k', '21', '524288', '3'], // NIP-71 video events

    // Global hard cap (defence in depth).
    ['max_event_size', '1048576'], // 1 MiB

    // Anti-rollback ratchet: refuse to honour rules events older than this.
    ['min_rules_created_at', String(now)],

    // ─── Namecoin cross-link ─────────────────────────────────────────
    // Optional extension tag: self-assert which Namecoin name vouches for
    // these rules. Verifiable via `namecoin-cli name_show d/<base>` —
    // the owner of d/<base> SHOULD match this event's pubkey.
    ['namecoin', `${config.bitName}.bit`],
  ];

  return finalizeEvent(
    { kind: KIND_RULES, created_at: now, tags, content: '' },
    sk,
  );
}

// ─── Main ────────────────────────────────────────────────────────────────
async function main() {
  if (!config.NOSTR_PRIVATE_KEY_HEX) {
    console.error('config.NOSTR_PRIVATE_KEY_HEX is required');
    process.exit(1);
  }
  if (!config.bitName) {
    console.error('config.bitName is required (the .bit base name, e.g. "testls")');
    process.exit(1);
  }

  const sk = hexToBytes(config.NOSTR_PRIVATE_KEY_HEX);
  const pubkey = getPublicKey(sk);

  const community = buildCommunityEvent(sk, pubkey);
  const rules = buildRulesEvent(sk, pubkey);

  console.log('✍  Built events:');
  console.log(`   kind:34550  ${community.id}  (community "${COMMUNITY_NAME}")`);
  console.log(`   kind:34551  ${rules.id}  (rules, ${rules.tags.filter((t) => t[0] === 'k').length} kinds whitelisted)`);
  console.log();
  console.log('Pubkey:', pubkey);
  console.log('Owner npub:', nip19.npubEncode(pubkey));
  console.log('Namecoin binding:', `${config.bitName}.bit`);
  console.log();

  // Dump JSON so the caller can pipe to nak / strfry / a websocket tool.
  // Default is dry-run to avoid accidental publishing during demo.
  if (process.argv.includes('--write-json')) {
    const outDir = './nip9a-demo-out';
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(`${outDir}/community.json`, JSON.stringify(community, null, 2));
    fs.writeFileSync(`${outDir}/rules.json`, JSON.stringify(rules, null, 2));
    console.log(`📝 Wrote ${outDir}/community.json and ${outDir}/rules.json`);
  } else {
    console.log('--- kind:34550 ---');
    console.log(JSON.stringify(community, null, 2));
    console.log();
    console.log('--- kind:34551 ---');
    console.log(JSON.stringify(rules, null, 2));
  }

  if (process.argv.includes('--publish')) {
    console.log();
    console.log('🚀 Publishing... (uses publish-announce-bit.js plumbing for relay.testls.bit)');
    console.log('   Implement by importing this file from publish-announce-bit.js or');
    console.log('   piping the JSON above through your usual relay client.');
    console.log('   This script intentionally does not duplicate the TLSA-pinning logic.');
  } else {
    console.log();
    console.log('Dry run. Pass --publish to send to relay.testls.bit (not yet wired in this demo).');
    console.log('Or pass --write-json to write community.json + rules.json for piping elsewhere.');
  }
}

main().catch((err) => {
  console.error('Fatal:', err);
  process.exit(1);
});
