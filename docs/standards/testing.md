# Testing conventions

## Decide what the test protects

Before adding a test or fixing a failure, name the behaviour it protects, who relies on it and how a
regression would show up. Check that the assertion would catch a known bad result and allow a different
implementation that delivers the same or a better outcome.

- **Test the effect at the point of use.** Prefer public results and observable behaviour. Require a particular
  data structure, call sequence, object identity or intermediate value only when that property is itself part of
  the contract. Explain what would break if it changed.
- **Measure the part that can go wrong.** For a transient fault, include the steps just before, during and after
  the event. Check what the metric skips, what its average hides and whether it measures the affected units.
  Pair a negative assertion with evidence that the requested action actually took place.
- **Give limits a reason.** Relate thresholds to the scenario, physical units, a user-visible tolerance or a
  performance budget. A previous run's value alone does not establish an acceptable limit. Check neighbouring
  cases where the same behaviour could be desirable.

For example, on open ground a forward redirect should keep each member moving and turn the group towards the
new goal. Compare each member's place across the command and measure actual displacement on the following
steps. An arrival check can miss a brief reversal. A group that ignores the order can pass a speed check.
Stopping to queue at a gate or reversing on a genuine turn back calls for different expectations.

## Interpret a changed result

- **Separate repeatability from quality.** Running identical inputs twice on the same version checks determinism.
  Comparing with an earlier recording detects drift. Judge the change against the intended behaviour independently.
  Keep exact values where compatibility requires them, such as a specified wire encoding or a promised replay
  format.
- **Investigate before restoring a baseline.** Reproduce the old and new behaviour on the same inputs. If the
  old result contains the defect, replace the misleading expectation with one that exposes it. Demonstrate the
  failure on the faulty case and verify the fix and relevant trade-offs on nearby cases.
- **Update records deliberately.** Explain any changed expectation or snapshot with before-and-after evidence.
  Preserve historical baselines. Refresh current recordings after verifying the new behaviour. Do not change a
  threshold or regenerate an expectation solely to make a test pass.
