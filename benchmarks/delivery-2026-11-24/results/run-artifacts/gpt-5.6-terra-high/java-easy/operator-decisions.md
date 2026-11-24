## Test seam approval

Question: Approve the existing `CatalogTest` unit-test seam for the author lookup, covering case-insensitive whole-name matching and deterministic ordering, empty results without catalog mutation, and invalid author input; it does not exercise external boundaries because the catalog is in-memory and has none.

Answer: Approved. It is the highest stable public seam for `Catalog.findByAuthor`, is the smallest complete proof of every acceptance criterion, and needs no controlled fake.
