package com.example.library;

import java.time.LocalDate;
import java.util.Objects;

/**
 * Works out when a loan is due: the member's loan period counted from the start date, moved
 * forward to the next day the library is open so nobody has to return a book to a locked door.
 */
public final class DueDatePolicy {

    private final LibraryCalendar calendar;

    public DueDatePolicy(LibraryCalendar calendar) {
        this.calendar = Objects.requireNonNull(calendar, "calendar");
    }

    public LocalDate dueDate(MembershipType type, LocalDate from) {
        return calendar.nextOpenDay(from.plusDays(type.loanPeriodDays()));
    }

    public LibraryCalendar calendar() {
        return calendar;
    }
}
