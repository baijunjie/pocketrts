# Device tiers and dynamic resolution

`@pocketrts/three/quality` takes device readings and frame durations as data. The game probes the device, defines presets, stores preferences and applies the result to the renderer.

## Device and pixel ratio

`deviceTier(device, tiers, fallback)` returns the first tier's `value` meeting all its specified `minCores` and `minMemoryGB` thresholds. A missing reading fails a required threshold. If none qualify, the result is `fallback`.

`pixelRatioFor(deviceRatio, cap, scale = 1)` returns `min(deviceRatio, cap) × scale`. A missing device ratio defaults to 1. All three numbers must be finite and positive or the call throws `RangeError`.

## Frame policy

`DynamicRes(policy)` starts at scale 1. All policy values are required and finite. Invalid policies throw `RangeError`.

- `minScale` and `step` lie in (0, 1]. `windowFrames` is a positive safe integer.
- Thresholds satisfy `0 < fastMs < slowMs < maxFrameMs`. `cooldownMs`, `raiseAfterMs` and `retryMs` are nonnegative. `minGain` is a fraction in [0, 1).

`update(frameMs)` returns the current scale. Only frames in `(0, maxFrameMs]` advance time. Every change clears the sample window and fast streak and starts a cooldown. Frames starting in cooldown contribute no samples. Once full, the rolling window uses the median, averaging the middle pair for even sizes.

- A median strictly above `slowMs` lowers the scale one step, bounded by `minScale`. At the next full window the median must be at most the previous median times `1 - minGain`. Otherwise the previous scale is restored and further decreases are blocked for `retryMs`, including cooldown time.
- A median strictly below `fastMs` accumulates the current frame's duration toward `raiseAfterMs`. Reaching it raises the scale one step, capped at 1. A median at or above `fastMs` breaks the streak.

`reset()` restores scale 1 and clears samples, trials and timers.
