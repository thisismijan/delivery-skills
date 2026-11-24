# Operator decisions

## Test seam approval

**Question:** Do you approve testing `Catalog.findByAuthor` directly through the existing JUnit `CatalogTest` seam? This seam exercises the public catalog contract and catches whole-name matching, input normalization and rejection, deterministic sorting, empty results, and lookup immutability. It does not test a UI or persistence layer, neither of which exists at this boundary, and no controlled fake is needed.

**Answer:** Approved. It is the highest stable public seam and the smallest complete proof of the ticket.
