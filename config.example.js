// Copy to `config.js` and fill in your own values.
// `config.js` is gitignored.

module.exports = {
  // Hex-encoded 32-byte Nostr secret key (NEVER commit the real one).
  NOSTR_PRIVATE_KEY_HEX: '0000000000000000000000000000000000000000000000000000000000000000',

  // The .bit name your NIP-05 resolves under (e.g. "mstrofnone" -> _@mstrofnone.bit).
  // The corresponding `id/<bitName>` Namecoin record must list this pubkey.
  bitName: 'yourname',

  // Local Namecoin Core RPC.
  namecoin: {
    rpcHost: '127.0.0.1',
    rpcPort: 8336,
    rpcUser: 'namecoinrpc',
    rpcPass: 'CHANGE_ME',
  },

  // Relays to broadcast to. .bit relays are handled separately; you can list
  // them here too but they will be filtered out of the regular ws path.
  relays: {
    publish: [
      'wss://relay.damus.io',
      'wss://nos.lol',
      'wss://relay.nostr.band',
      'wss://nostr.wine',
    ],
    read: [
      'wss://relay.damus.io',
      'wss://nos.lol',
    ],
  },

  // Public profile fields broadcast in kind:0.
  profile: {
    name: 'yourname',
    display_name: 'Your Name',
    about: 'Cypherpunk things.',
    picture: 'https://example.com/avatar.png',
    banner: 'https://example.com/banner.png',
    website: 'https://example.com',
    // lud16: 'you@walletofsatoshi.com',
    // lud06: '',
  },

  // Optional: tags applied to the kind:1 announce event.
  // announceTags: [['t', 'namecoin'], ['t', 'nostr']],
};
