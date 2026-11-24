## LOCAL-1

Question: Approve a single direct `Board` API test seam in `test/board.test.ts`, with the existing TypeScript typecheck as the export compilation check?

Answer: Approved. It is the highest stable public seam and completely covers the observable result, live updates, and read-only behavior without introducing a fake. The direct board tests catch incorrect ordering, counts, limits, and mutations; they do not prove web-client rendering, which is explicitly out of scope. No controlled fake is needed.
