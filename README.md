# Nostr for Everything

[![License](https://img.shields.io/badge/license-ISC-blue.svg)](LICENSE.m)

Nostr for Everything is an implementation of the Everything API guidelines for the Nostr service. It allows you to connect to Nostr through the Everything middleware, providing a unified interface for making requests.

## Features

- Seamless integration with Nostr service
- Consolidated API access through the Everything middleware
- Streamlined request handling
- NIP-72 moderated communities (`kind:34550`) mapped to Reddit-style `/r/{name}` listings
- Community posts via NIP-22 `kind:1111` (with legacy `kind:1` `a`-tag dual-read)
- Moderator `kind:4550` approvals applied when present on connected relays (otherwise all posts are shown)

Community identifiers follow Everything `host:entity` when needed, e.g. `authorPubkey:community-d` or `localhost:3000:community-d` for the community `d` tag.

## Getting Started

To get started with Nostr for Everything, follow these steps:

1. Clone the repository: `git clone https://github.com/everything-gripe/nostr-for-everything.git`
2. Install the required dependencies: `npm install`
3. Start the development server: `npm run start:dev`
4. Access Nostr through the Everything middleware by constructing the request URL in the format: `https://everything.gripe/user/localhost:3000:<npub or nip05>`

## Contributing

Contributions are welcome! If you would like to contribute to Nostr for Everything, please follow the guidelines outlined in [CONTRIBUTING.md](CONTRIBUTING.md).

## License

Nostr for Everything is licensed under the [ISC License](LICENSE.md).
