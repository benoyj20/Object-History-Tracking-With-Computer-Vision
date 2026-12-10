# 0009: Estimated confidence for class-count changes

Date: 2026-12-09. Status: proposed (by Benoy; needs Justin's agreement, because the model
lives in `packages/tracking`, which Justin leads).

## Context

The counting tracker ([ADR 0007](0007-class-count-history.md)) records a change once a new
per-class count holds in 2 photos in a row. It cannot say how sure it is. A cup taken away and
never seen again gets the same kind of event as a fork the detector missed in 2 photos. In the
second-kitchen sessions, misses of 2 to 4 photos gave removed-then-added pairs. The page and the
assistant show all of these the same way.

## Decision

- **A separate, read-only model.** `objhist_tracking.count_probability`
  (`count-prob-v1`) scores each recorded `added` or `removed` change with an estimated
  probability that it is real. It reads the per-photo detected counts that the tracker read
  and the tracker's events. It does not change the tracker, its confirmation rule, its events
  or the stored history, and it adds no tables. Its output is computed on request and never
  stored.
- **Model.** For each class there is a hidden Markov model over pairs of (true count,
  detector error). The true count runs from 0 to one more than any count involved. The error is
  one item missed, counted right, or one item doubled. The detected count is true count plus
  error. Any other detected count gets a small outlier probability.
  - The true count changes between consecutive photos with a probability that grows with the
    time between them: a Poisson process at 2 changes per class per hour, kept between 0.001
    and 0.5 per gap. Changes of more than one item are 10 times less likely for each extra item.
  - Errors are their own Markov chain. A miss starts with `miss_rate` per photo and a double
    with `double_rate`. Each error carries on to the next photo with probability 0.3. Errors
    that carry on are the main difference from a textbook model with independent per-photo
    errors, which would call every 2-photo dip real.
  - The error rates are estimated from the session itself. The estimate uses one-photo dips or
    rises of one item between two photos that agree, pooled over classes, and divided by
    `1 - persistence`. Estimates are kept between 0.005 and 0.25. With fewer than 30 usable photo
    positions the defaults are used: 0.03 for misses and 0.01 for doubles. The response says
    which source each rate came from.
  - Persistence is a default and is not estimated. A longer dip that returns could be an error
    or a real change, and that is exactly what is being scored.
- **What is reported.** `probability_real` is the forward–backward posterior probability of
  two things together: the true count was `count_before` at the event's `happened_after`
  photo, and it was `count_after` at the end of the confirming run. Per-gap probabilities
  cover one gap before the interval, the interval and the confirming run. Each one gives the
  posterior probability that the true count moved in the change's direction across that gap.
  They are not conditioned on the change being real.
- **Endpoint and page.** The history service serves
  `GET /sessions/{session_id}/change-confidence`
  (`objhist_service.routes_confidence`). It returns the changes in `/events` order with the
  same identity fields, plus the model version, its main parameters, and the error rates
  used. Estimates are rounded to 4 decimal places. The web page's change log adds one phrase
  under each change's interval, for example "About 97% sure it really happened (estimate)".
  Below 0.5 it also shows a visible "Possibly a missed detection" label. If the estimates
  cannot be loaded, the page shows none and still works.

## Consequences

- People can see which changes are probably detector errors without the history changing.
  The tracker's events stay the record of what was observed.
- The numbers are model estimates, not measured accuracy. Persistence, the change rate and
  the floors were chosen by reasoning about kitchen use. They were not fitted, and they were not
  checked against labelled changes or a held-out split. The second-kitchen sessions used for a
  sanity check are not held out. The estimates depend heavily on persistence when photos are
  seconds apart. For example, a 7-photo plate dip in `2026-10-18-1140` scores about 0.7 with
  persistence 0.3 and about 0.1 with 0.5.
- Assumptions: each class is independent; errors are at most one item per photo; a miss is
  equally likely whatever the count. Detector rates are pooled over classes, although forks are
  missed more often than cups.
- Video sessions with a `motion.csv` use `count-prob-v1-motion`: the per-gap prior comes
  from whether the picture moved, not from elapsed time (proposed in ADR 0010; needs
  Justin's agreement).
- `count-prob-v1` must change version whenever the model or a default changes. Using these
  estimates to filter or score events needs a class-level matching rule agreed in the
  [evaluation protocol](../evaluation-protocol.md) first. They are not used that way now.
