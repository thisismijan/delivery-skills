package com.example.library;

import java.time.LocalDate;
import java.time.temporal.ChronoUnit;
import java.util.Objects;
import java.util.Optional;

/**
 * One copy lent to one member. A loan is active until the copy comes back; after that it stays in
 * the repository as history.
 */
public final class Loan {

    private final String id;
    private final String copyId;
    private final String bookId;
    private final String memberId;
    private final LocalDate borrowedOn;
    private final LocalDate dueOn;
    private LocalDate returnedOn;

    Loan(String id, String copyId, String bookId, String memberId, LocalDate borrowedOn, LocalDate dueOn) {
        this.id = Objects.requireNonNull(id, "id");
        this.copyId = Objects.requireNonNull(copyId, "copyId");
        this.bookId = Objects.requireNonNull(bookId, "bookId");
        this.memberId = Objects.requireNonNull(memberId, "memberId");
        this.borrowedOn = Objects.requireNonNull(borrowedOn, "borrowedOn");
        this.dueOn = Objects.requireNonNull(dueOn, "dueOn");
        if (dueOn.isBefore(borrowedOn)) {
            throw new IllegalArgumentException("due date is before the borrow date");
        }
    }

    public String id() {
        return id;
    }

    public String copyId() {
        return copyId;
    }

    public String bookId() {
        return bookId;
    }

    public String memberId() {
        return memberId;
    }

    public LocalDate borrowedOn() {
        return borrowedOn;
    }

    public LocalDate dueOn() {
        return dueOn;
    }

    public Optional<LocalDate> returnedOn() {
        return Optional.ofNullable(returnedOn);
    }

    public boolean isActive() {
        return returnedOn == null;
    }

    /** True when the loan is still out and the given date is after the due date. */
    public boolean isOverdue(LocalDate today) {
        return isActive() && today.isAfter(dueOn);
    }

    /**
     * Calendar days past the due date, measured to the return date for a returned loan or to the
     * given date for an active one. Never negative.
     */
    public long daysOverdue(LocalDate today) {
        LocalDate end = returnedOn != null ? returnedOn : today;
        return Math.max(0, ChronoUnit.DAYS.between(dueOn, end));
    }

    void markReturned(LocalDate date) {
        if (returnedOn != null) {
            throw new IllegalStateException("loan " + id + " is already returned");
        }
        if (date.isBefore(borrowedOn)) {
            throw new IllegalArgumentException("return date is before the borrow date");
        }
        this.returnedOn = date;
    }

    @Override
    public String toString() {
        return "Loan[" + id + ", copy " + copyId + " to " + memberId + ", due " + dueOn
                + (returnedOn == null ? "" : ", returned " + returnedOn) + "]";
    }
}
