# Operator decisions

None required.
# Operator decisions

## Test seam approval

**Question:** Approve the smallest complete test seam set: use the existing `FineCalculatorTest` public-API seam for policy validation, date calculation, grace days, closed days, rounding, caps, exact scale, active and returned loans, and legacy-constructor compatibility; add one focused `LoanServiceTest` scenario to prove `returnCopy` reports a policy-based fine?

**Answer:** Approved. This uses the existing stable JUnit seams and covers the service delegation required by the ticket. A service-heavy alternative was not selected because it would duplicate fixture setup and would make arithmetic and validation failures less precise. The unit seam does not prove service wiring by itself, while the focused service scenario does not exhaust calculation boundaries; together they are the fewest seams that cover the full behavior. No external system boundary or controlled fake is needed because the calendar and mutable clock are in-process collaborators.
