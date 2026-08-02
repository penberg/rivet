# Turso Database

Example of RivetKit actors backed by Turso Cloud databases via
`@tursodatabase/rivet-experimental`. Each actor gets its own Turso database,
provisioned automatically on first use and accessed through the Turso sync
engine with partial sync.

## Prerequisites

- A Turso Cloud account with an API token, organization, and group.
- A `.env` file (in this directory or the repository root) with:

```
TURSO_API_TOKEN=...
TURSO_ORG=...
TURSO_GROUP=...
```

## Getting Started

Start the server:

```sh
pnpm start
```

Run the demo client in another terminal:

```sh
pnpm client
```

The client creates a `notebook` actor, which provisions a Turso database named
after the actor ID, runs migrations, and inserts and reads notes.

## Features

- Per-actor databases on Turso Cloud with zero-config provisioning.
- Raw SQL access through `c.db.execute(...)` with migrations via `onMigrate`.
- Turso sync controls exposed on the actor database client: `c.db.pull()` and
  `c.db.push()`.

## Implementation

- [Actor definitions](src/index.ts)
- [Demo client](scripts/client.ts)
- [Provider source](../../integrations/turso/src/index.ts)

## Resources

- [RivetKit Actors](https://rivet.dev/docs/actors)
- [Turso](https://turso.tech)

## License

MIT
