package com.example.library;

/** Where a physical copy currently is. */
public enum CopyStatus {
    /** On the shelf and free to lend. */
    AVAILABLE,
    /** Lent to a member. */
    ON_LOAN,
    /** Withdrawn for repair; cannot be lent until it comes back. */
    IN_REPAIR
}
