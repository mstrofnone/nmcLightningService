#!/usr/bin/env node
// ============================================================================
// PUBLISH ANNOUNCE.TXT AS KIND:1 — INCLUDING wss://relay.testls.bit/
// ============================================================================
// Reads ../announce.txt and broadcasts as a kind:1 note to:
//  - All public publish relays (config.relays.publish)
//  - wss://relay.testls.bit/ (resolved + TLSA-pinned via Namecoin)
//
// For relay.testls.bit:
//  1. Resolves the IP via Namecoin name_show d/<base> -> map.<sub>.ip
//  2. Validates TLS cert against TLSA pin from chain. The Namecoin TLS
//     scheme stuffs the AIA Parent CA SPKI as a JSON {"pubb64":"..."}
//     blob into the parent's serialNumber RDN — that SPKI's SHA-256 is
//     what the TLSA record (DANE-TA / SPKI / SHA-256) covers.
//  3. Hands the validated TLS socket to the ws client, with SNI set to
//     relay.testls.bit so the server returns the correct cert.
//
// The relay enforces NIP-05 on .bit, so we also (re)publish a kind:0
// profile event with nip05 = "_@<name>.bit" + a kind:10002 relay
// list metadata that includes wss://relay.testls.bit/ before posting.
//
// `./config-<identity>` must export:
//   - NOSTR_PRIVATE_KEY_HEX     (hex-encoded 32-byte signing key)
//   - namecoin: { rpcHost, rpcPort, rpcUser, rpcPass }
//   - relays: { publish: [...], read: [...] }
//   - profile: { name, display_name, about, picture, banner,
//                website?, lud16?, lud06? }
// See config.example.js.
// ============================================================================

const fs = require('fs');
const path = require('path');
const tls = require('tls');
const crypto = require('crypto');
const http = require('http');
const WebSocket = require('ws');
const { finalizeEvent } = require('nostr-tools/pure');
const { hexToBytes } = require('nostr-tools/utils');
const config = require('./config');
const lib = require('./lib');

// ─── Namecoin RPC ────────────────────────────────────────────────────────
function nameShow(name) {
  const { rpcHost, rpcPort, rpcUser, rpcPass } = config.namecoin;
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ jsonrpc: '1.0', id: Date.now(), method: 'name_show', params: [name] });
    const req = http.request({
      hostname: rpcHost, port: rpcPort, path: '/', method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
        Authorization: 'Basic ' + Buffer.from(`${rpcUser}:${rpcPass}`).toString('base64'),
      },
    }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        try {
          const p = JSON.parse(data);
          if (p.error) return reject(new Error(JSON.stringify(p.error)));
          resolve(p.result);
        } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

// ─── Resolve relay.<base>.bit per ifa-0001 §"map" ────────────────────────
async function resolveBitRelay(host) {
  const labels = host.replace(/\.bit$/, '').split('.'); // ["relay","<base>"]
  const baseLabel = labels.pop();
  const subLabels = labels.reverse();

  const rec = await nameShow(`d/${baseLabel}`);
  const value = JSON.parse(rec.value);

  let node = value;
  for (const lbl of subLabels) {
    const next = (node.map && (node.map[lbl] || node.map['*'])) || null;
    if (!next) throw new Error(`No map.${lbl} in ${rec.name}`);
    node = next;
  }
  if (!node.ip) throw new Error('No ip on relay node');
  if (!Array.isArray(node.tls) || node.tls.length === 0) {
    throw new Error('No tls pin on relay node');
  }
  return { ip: node.ip, tlsa: node.tls };
}

// ─── Collect candidate SPKIs (chain + stapled AIA Parent CA) ─────────────
function collectCandidateSpkis(leafCert) {
  const spkis = [];
  const seen = new Set();
  const push = (label, der) => {
    if (!der || !der.length) return;
    const k = der.toString('base64');
    if (seen.has(k)) return;
    seen.add(k);
    spkis.push({ label, der });
  };

  let cur = leafCert;
  let depth = 0;
  while (cur) {
    if (cur.pubkey) push(`chain depth=${depth} CN=${cur.subject && cur.subject.CN}`, cur.pubkey);
    try {
      const x = new crypto.X509Certificate(cur.raw);
      const issuerStr = x.issuer || '';
      const m = issuerStr.match(/Stapled:\s*({[^}]+})/);
      if (m) {
        try {
          // The cert literally encodes \" as backslash+quote. Unescape.
          const unescaped = m[1].replace(/\\"/g, '"').replace(/\\0A/g, '\n');
          const obj = JSON.parse(unescaped);
          if (obj && obj.pubb64) {
            let b = String(obj.pubb64).replace(/-/g, '+').replace(/_/g, '/');
            while (b.length % 4) b += '=';
            push(`stapled@depth=${depth}`, Buffer.from(b, 'base64'));
          }
        } catch {}
      }
    } catch {}
    if (cur.issuerCertificate && cur.issuerCertificate !== cur) {
      cur = cur.issuerCertificate;
      depth++;
      if (depth > 6) break;
    } else break;
  }
  return spkis;
}

function tlsaMatchesCert(leafCert, tlsa) {
  const candidates = collectCandidateSpkis(leafCert);
  for (const entry of tlsa) {
    const [usage, selector, matching, b64] = entry;
    if (selector !== 1) continue;
    const wanted = Buffer.from(b64, 'base64');
    for (const c of candidates) {
      let actual;
      if (matching === 0) actual = c.der;
      else if (matching === 1) actual = crypto.createHash('sha256').update(c.der).digest();
      else if (matching === 2) actual = crypto.createHash('sha512').update(c.der).digest();
      else continue;
      if (actual.length === wanted.length && crypto.timingSafeEqual(actual, wanted)) {
        return { ok: true, usage, selector, matching, matchedOn: c.label };
      }
    }
  }
  return { ok: false };
}

function openPinnedTlsSocket({ ip, port, sni, tlsa }) {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({
      host: ip, port, servername: sni,
      rejectUnauthorized: false,
      ALPNProtocols: ['http/1.1'],
    }, () => {
      try {
        const cert = socket.getPeerCertificate(true);
        if (!cert || !cert.raw) { socket.destroy(); return reject(new Error('No peer cert')); }
        const m = tlsaMatchesCert(cert, tlsa);
        if (!m.ok) { socket.destroy(); return reject(new Error('TLSA pin mismatch')); }
        resolve({ socket, match: m });
      } catch (e) { socket.destroy(); reject(e); }
    });
    socket.on('error', reject);
  });
}

function publishToBitRelay(event, hostUrl, pinned, timeoutMs = 12000) {
  return new Promise((resolve) => {
    const u = new URL(hostUrl);
    const sni = u.hostname;
    const port = Number(u.port || 443);

    let timer, resolved = false;
    const done = (r) => { if (resolved) return; resolved = true; clearTimeout(timer); resolve(r); };
    timer = setTimeout(() => done({ relay: hostUrl, ok: false, reason: 'timeout' }), timeoutMs);

    openPinnedTlsSocket({ ip: pinned.ip, port, sni, tlsa: pinned.tlsa })
      .then(({ socket, match }) => {
        const ws = new WebSocket(hostUrl, {
          createConnection: () => socket,
          servername: sni,
          headers: { Host: sni },
        });
        ws.on('open', () => ws.send(JSON.stringify(['EVENT', event])));
        ws.on('message', (raw) => {
          try {
            const data = JSON.parse(raw.toString());
            if (data[0] === 'OK' && data[1] === event.id) {
              ws.close();
              done({ relay: hostUrl, ok: data[2], reason: data[3] || '', pinMatch: match.matchedOn });
            }
          } catch {}
        });
        ws.on('error', (e) => done({ relay: hostUrl, ok: false, reason: String(e.message || e) }));
        ws.on('close', () => done({ relay: hostUrl, ok: false, reason: 'closed without OK' }));
      })
      .catch((e) => done({ relay: hostUrl, ok: false, reason: 'tls: ' + e.message }));
  });
}

// ─── Build profile + relay-list events with NIP-05 = _@<name>.bit ────────
function buildProfileWithBitNip05(sk) {
  const { profile, bitName } = config;
  const metadata = {
    name: profile.name,
    display_name: profile.display_name,
    about: profile.about,
    picture: profile.picture,
    banner: profile.banner,
    website: profile.website || '',
    nip05: `_@${bitName}.bit`,
    ...(profile.lud16 && { lud16: profile.lud16 }),
    ...(profile.lud06 && { lud06: profile.lud06 }),
  };
  const ev = {
    kind: 0,
    created_at: Math.floor(Date.now() / 1000),
    tags: [],
    content: JSON.stringify(metadata),
  };
  return finalizeEvent(ev, sk);
}

function buildRelayListWithBit(sk) {
  const tags = [];
  const allRelays = new Set([...config.relays.publish, 'wss://relay.testls.bit/']);
  for (const r of allRelays) tags.push(['r', r]);
  for (const r of config.relays.read || []) {
    if (!allRelays.has(r)) tags.push(['r', r, 'read']);
  }
  const ev = {
    kind: 10002,
    created_at: Math.floor(Date.now() / 1000),
    tags,
    content: '',
  };
  return finalizeEvent(ev, sk);
}

async function main() {
  // 1. Read announce.txt
  const announcePath = path.resolve(__dirname, '..', 'announce.txt');
  const content = fs.readFileSync(announcePath, 'utf8').trimEnd();
  console.log(`📄 announce.txt: ${content.length} chars\n`);

  // 2. Resolve relay.testls.bit via Namecoin
  console.log('🔎 Resolving relay.testls.bit via Namecoin name_show d/testls...');
  const pinned = await resolveBitRelay('relay.testls.bit');
  console.log(`   ip:    ${pinned.ip}`);
  console.log(`   tlsa:  ${pinned.tlsa.length} entry(ies)`);
  console.log();

  const sk = hexToBytes(config.NOSTR_PRIVATE_KEY_HEX);

  // 3. Build supporting events: kind:0 with .bit NIP-05, kind:10002 with relay.testls.bit
  const profileEvent = buildProfileWithBitNip05(sk);
  const relayListEvent = buildRelayListWithBit(sk);

  // 4. Build the kind:1 announce note
  const announceTags = (config.announceTags || [['t', 'namecoin'], ['t', 'nostr']]);
  const announceEvent = finalizeEvent({
    kind: 1,
    created_at: Math.floor(Date.now() / 1000),
    tags: announceTags,
    content,
  }, sk);
  console.log(`✍  Built events:`);
  console.log(`   kind:0  ${profileEvent.id}  (NIP-05 _@${config.bitName}.bit)`);
  console.log(`   kind:10002 ${relayListEvent.id}  (relay list incl. .bit)`);
  console.log(`   kind:1  ${announceEvent.id}  (announce)`);
  console.log();

  const publicRelays = config.relays.publish.filter(r => !r.includes('.bit'));

  // 5. Publish kind:0 + kind:10002 to public relays AND relay.testls.bit
  const eventsForBitFirst = [
    { tag: `kind:0 profile (with .bit NIP-05)`, ev: profileEvent },
    { tag: 'kind:10002 relay list', ev: relayListEvent },
  ];

  for (const { tag, ev } of eventsForBitFirst) {
    console.log(`📡 Publishing ${tag} to public relays + relay.testls.bit...`);
    const [publicRes, bitRes] = await Promise.all([
      lib.publishToRelays(ev, publicRelays, 10000),
      publishToBitRelay(ev, 'wss://relay.testls.bit/', pinned, 12000),
    ]);
    lib.printRelayResults([...publicRes, bitRes], tag);
  }

  // 6. Publish the kind:1 announce
  console.log('📡 Publishing kind:1 announce to public relays + relay.testls.bit...');
  const [publicAnnounceRes, bitAnnounceRes] = await Promise.all([
    lib.publishToRelays(announceEvent, publicRelays, 10000),
    publishToBitRelay(announceEvent, 'wss://relay.testls.bit/', pinned, 12000),
  ]);
  lib.printRelayResults([...publicAnnounceRes, bitAnnounceRes], 'kind:1 announce');

  const all = [...publicAnnounceRes, bitAnnounceRes];
  const accepted = all.filter(r => r.ok).length;
  console.log(`\n✅ Announce ${announceEvent.id} accepted by ${accepted}/${all.length} relays`);
  console.log(`   bit relay: ${bitAnnounceRes.ok ? '✅ ACCEPTED' : '❌ ' + bitAnnounceRes.reason}`);
  const nip19 = require('nostr-tools/nip19');
  console.log(`   njump: https://njump.me/${nip19.neventEncode({ id: announceEvent.id, relays: ['wss://relay.testls.bit/', 'wss://nostr.wine'] })}`);

  process.exit(accepted > 0 ? 0 : 2);
}

main().catch((err) => {
  console.error('Fatal:', err);
  process.exit(1);
});
