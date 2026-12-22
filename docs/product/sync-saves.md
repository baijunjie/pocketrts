# Complete simulation saves

`@pocketrts/sync/save` encodes one complete object graph for recovery with the same game build and native byte order. Each save stands alone. For incremental updates to a rendering replica, see `docs/product/sync-snapshots-and-session.md` "Snapshots".

## Values and identity

`packState(state)` requires an object root and returns a `Uint8Array`. Repeated references, cycles, object keys in maps and collection iteration order survive a round trip.

- Plain records retain their own enumerable string keys, including `__proto__` as data. Null-prototype records keep their null prototype. Arrays retain their elements, with holes restored as `undefined`. Custom properties of arrays and collections are omitted.
- Values may include `Map`, `Set`, strings, booleans, `null`, `undefined` and numbers including `-0`, `NaN` and both infinities.
- Typed arrays retain the bytes within the view. Supported types are signed and unsigned 8-, 16- and 32-bit integers, clamped unsigned bytes, 32- and 64-bit floats and both 64-bit BigInt arrays. Repeated references to one view still share it. Distinct views receive independent buffers even if they once overlapped.
- Unsupported values such as scalar bigints, functions, symbols, dates, custom record prototypes, raw buffers and `DataView` throw `TypeError`.

## Recovery

`unpackState(bytes)` returns `unknown`. A bad checksum, invalid header or reference, duplicate record key, map key or set entry, invalid typed-array length, or missing or trailing bytes cause `TypeError`. The checksum detects accidental damage and provides no authentication.

The game chooses the saved fields, checks build compatibility and input size, validates the decoded schema, restores any omitted AI or pathfinding state and verifies the simulation checksum before resuming.
