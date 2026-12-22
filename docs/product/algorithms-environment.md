# Daylight and weather by simulation tick

`@pocketrts/determinism/environment` builds samplers that can seek directly to any nonnegative safe integer tick. The same settings and tick reproduce the same sample without advancing a shared random stream. The game sets the schedule and applies any effects to rendering or gameplay.

## Light curve

`daylight(periodTicks, keys)` returns a repeating light sampler. The period is a positive safe integer. Supply at least one `{ tick, light }` key, with strictly increasing integer ticks in [0, periodTicks). Light is a number in [0, 1]. The curve passes through each key and interpolates by smoothstep, including from the final key to the first across the boundary. One key gives constant light.

A nonnumeric light throws `TypeError`. Invalid levels, ticks, period or key order and an empty curve throw `RangeError`.

## Weather windows

`weather(seed, windowTicks, choices, fadeTicks = 0)` returns a sampler of `{ previous, current, blend }`. The seed is a safe integer and its low 32 bits determine the schedule. Windows have a positive safe integer length. Each window independently selects a value from the ordered `{ value, weight }` choices. Adjacent values can repeat. Weights must be finite and nonnegative with a finite positive total. Zero-weight choices are skipped. Treat returned values as immutable.

`blend` is the weight of `current`. The first window returns the same value in both fields with blend 1. Later windows switch immediately for zero fade. With a fade, blend starts at 0 at the window boundary and follows smoothstep to 1 over `fadeTicks`. The fade is an integer from zero through the window length. Invalid arguments or sample ticks throw `RangeError`.
