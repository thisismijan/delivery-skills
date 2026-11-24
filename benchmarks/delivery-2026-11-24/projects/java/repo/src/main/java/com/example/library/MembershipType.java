package com.example.library;

/** Membership categories and the standard loan period each one gets. */
public enum MembershipType {
    ADULT(21),
    CHILD(14),
    STAFF(28);

    private final int loanPeriodDays;

    MembershipType(int loanPeriodDays) {
        this.loanPeriodDays = loanPeriodDays;
    }

    /** Number of calendar days a loan runs before it is due, before closed-day adjustment. */
    public int loanPeriodDays() {
        return loanPeriodDays;
    }
}
