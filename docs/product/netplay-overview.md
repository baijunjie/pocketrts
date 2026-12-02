# Netplay: overview, trust model and known limits

The netplay shared layer lets small browser games play online without a game server. This document names the pieces and the terms the other netplay product documents use, and states the trust model and the limits that hold across all of them.

## Pieces

| Piece | What it does | Described in |
|-------|--------------|--------------|
| Signaling service (`apps/signal`) | Matchmaking only: keeps each game's room list per network, hands out room codes, checks room passwords, and passes WebRTC handshake messages between a joiner and the host. It never carries game data. | `docs/product/netplay-signaling.md` |
| `@pocketrts/net` | The browser client: signaling client, room session over a full mesh of WebRTC data channels, named channels over one session, and `HostState`, host-authoritative shared state that survives a host change. | `docs/product/netplay-rooms.md` |
| `@pocketrts/lockstep` (optional) | A deterministic lockstep turn scheduler. Pure logic; the game routes its messages over a room channel. | `docs/product/netplay-lockstep.md` |

A game always needs the signaling service and `@pocketrts/net`; it adds `@pocketrts/lockstep` only for a deterministic simulation. The packages contain no game rules and no user-facing text: every failure is a string code the game turns into its own words.

## Design rules

These rules hold for every netplay package and were fixed when the layer was extracted from Pocket War's online play.

- **No game business in the packages.** No factions, seats, colours, teams, command formats, user-facing text in any language, or environment reads (such as `import.meta.env`). The game passes its configuration (`NetConfig`) and turns codes into words.
- **Failures are codes.** Every failure or reason is an exported string-literal union (`JoinReason`, `CloseReason`, `DropReason`, …).
- **One wire protocol, no dependencies.** The messages and limits shared by the service and the client live in `@pocketrts/net/protocol`, a subpath with no dependencies and no environment access, imported by `apps/signal` too.
- **Lockstep stands alone.** `@pocketrts/lockstep` does not import `@pocketrts/net` at runtime; it talks through a `send(to, msg)` hook, so a game routes it over a room channel or any reliable ordered transport.
- **One lobby per game on the service.** A game is identified only by the last path segment of the address; each game has its own room table, codes, room lists and limits. On Cloudflare Workers each game id gets its own Durable Object, which hibernates: no timers, no alarms, no relaying of game data.
- **Behaviour follows Pocket War.** The fake-network tests ported from Pocket War are the behavioural baseline, and every intentional change comes with a test that fails without it. The changes relative to Pocket War are listed in `docs/netplay/pocket-war-migration.md` "Behaviour changes callers will notice".

## Terms

- **Game id**: the name a game is registered under on the signaling service. It is the last path segment of the address the client connects to, `${signalUrl}/${game}`. Rooms of different games never meet.
- **Version**: the build version every client declares. Only clients with exactly the same version share a room.
- **Network**: devices with the same public IPv4 address, or the same IPv6 /64 prefix, count as one network (one LAN). The room list shows only rooms on the caller's network.
- **Room**: a group of members. A room has a **room id** (shown in the room list) and a **room code** (6 characters, shared by people); either can be used to join.
- **Member**: a peer in a room, identified by a **member id** (a number). Member 0 is the peer that created the room.
- **Host**: the member whose word is final for the room. When the host leaves, another member takes over (**host migration**).
- **Room phase** and **match phase**: a session starts in the room phase (the room is listed and accepts joins). `enterMatch()` switches it to the match phase (the room leaves the list, no more joins); `backToRoom()` switches back. The room list calls these states `lobby` and `playing`.

## Trust model

- **Members trust each other.** There is no cheat protection: any member can send anything. Games must validate everything they receive (`HostState` hooks `reduce` and `isState`, lockstep `authorize`, their own message handlers).
- **Members cannot impersonate each other.** The sender's member id comes from the direct link the message arrived on, never from the message.
- **The host's word wins.** The host rules the member list in the room phase, the state of a `HostState`, and the order of lockstep turns (including who is dropped from a match). The host re-checks every joiner's version, the room's capacity and the room phase itself instead of trusting the signaling service's answer.
- **Room access uses the room id or code plus an optional password.** A client that can connect to the lobby and knows a room's id or code (and its password, if set) can ask to join. Room ids appear only in the room list of the same network; codes are meant to be shared. Protected deployments verify browser connections as described in `docs/product/netplay-signaling.md` "Browser verification and tickets".
- **Passwords.** The service keeps a room password only as a salted SHA-256 hash and disconnects a connection after 5 wrong passwords in a row. The host hands the room settings, password included, to every member that joins, so that a member that becomes host can register the room again with the same password: every member of a room can read its password.
- **What the signaling service sees.** It sees game ids, versions, room names, host names, passwords (in transit), the host's occupancy reports, and the WebRTC session descriptions passed between a joiner and the host (which include network addresses). Joiners' names and all room and game messages flow only over the direct links, encrypted end to end by WebRTC (DTLS); every member disconnects from the service when the match starts.

## Known limits

- **No reconnect.** A member whose links drop is out of the room (room phase) or the match (match phase). It can only join again as a new member while the room is in the room phase.
- **No joining mid-match.** A room accepts joins only in the room phase.
- **Matchmaking only, no relay.** The service never relays game data.
- **STUN only, no TURN by default.** Devices that cannot reach each other directly (symmetric NAT, some mobile and corporate networks, routers with client isolation) cannot share a room; the join fails with `link`. A game that runs its own TURN server can pass it through `NetConfig.iceServers`.
- **Full mesh.** Every member links to every other member: n(n−1)/2 links, 28 for 8 players. Rooms are small; the service allows at most `maxPlayers` per room (8 unless the game is registered with another value).
- **Different versions never share a room.** The service refuses joins across versions and the host checks again; there is no protocol negotiation between versions.
- **Same network only in the room list.** Rooms on other networks are reached by room code only. Browsers cannot discover each other on a LAN by themselves.
- **One message is at most 64 KiB** after encoding. A `HostState` state travels whole in one message.
- **The room code is not stable.** It changes whenever the room is registered again (see `docs/product/netplay-rooms.md` "Room code and registration"), and only the current host knows it.
