# Operator Decisions

## Step 5a: Test seam approval for LOCAL-1

**Question:** Approve the proposed test seam for `LOCAL-1` ("Find books by author in the catalog"):
- Primary seam: public `com.example.library.Catalog.findByAuthor(String)` tested directly via JUnit 5 in `src/test/java/com/example/library/CatalogTest.java`, using `Catalog.addBook(Book)` to populate fixtures and `Catalog.allBooks()` to verify the catalog is unchanged.
- No controlled fakes required (`Catalog` is purely in-memory with no external dependencies).
- Catches: whole-name case-insensitive matching, trimming leading/trailing whitespace on the query, rejecting partial name matches, ordering by title ignoring case then by `Book.id()` plain `String` order, empty list for unknown author, `IllegalArgumentException` for `null`/empty/all-whitespace input, and non-mutation of catalog state.
- Misses: presentation/formatting in any hypothetical higher layer outside `Catalog` (out of scope) and external database collation (catalog is in-memory).
- Rejected seam alternatives: routing through `LoanService` (widens scope; `LoanService` does not wrap catalog queries) and testing private/package-private helpers (couples tests to implementation rather than public contract).

**Decision:** Approved. The recommended existing public seam (`Catalog.findByAuthor(String)` in `CatalogTest`) is the highest stable public seam matching the ticket's interface and keeps scope strictly minimal.
