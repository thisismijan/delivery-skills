# Operator decisions

## LOCAL-1 test seams

Question: Approve the proposed smallest complete proof: public `Board` API tests
that observe task state, ordering, history availability, and recorded events;
public persistence entry-point tests for reconstructed boards; and the existing
manual clock as the controlled time boundary.

Answer: Approved. These are the highest stable public seams. Board tests catch
state restoration, no-op and failed-operation preservation, limits, resets,
and history events, but do not prove construction through persistence.
Persistence tests catch the empty-history reset after reconstruction, but do
not re-prove every in-memory history transition. The manual clock makes exact
timestamps and clock-free redo observable without using the system clock.
