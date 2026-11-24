## Test seam approval (step 5a)

**Question:** Approve the proposed test seams before authoring OpenSpec artifacts?

**Answer:** Approved. Use `src/test/java/com/example/library/CatalogTest.java` as the only test seam, exercising `Catalog.findByAuthor` through the same public unit-test surface already used for `searchByTitle` and `allBooks`. No integration or copy-management seams are needed because lookup is read-only over the in-memory book index.