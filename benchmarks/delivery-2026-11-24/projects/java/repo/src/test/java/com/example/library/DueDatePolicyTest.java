package com.example.library;

import static org.junit.jupiter.api.Assertions.assertEquals;

import java.time.LocalDate;
import java.util.Set;
import org.junit.jupiter.api.Test;

class DueDatePolicyTest {

    @Test
    void dueAfterTheMembersLoanPeriod() {
        DueDatePolicy policy = new DueDatePolicy(LibraryCalendar.alwaysOpen());
        LocalDate start = LocalDate.of(2024, 3, 1);

        assertEquals(LocalDate.of(2024, 3, 22), policy.dueDate(MembershipType.ADULT, start));
        assertEquals(LocalDate.of(2024, 3, 15), policy.dueDate(MembershipType.CHILD, start));
        assertEquals(LocalDate.of(2024, 3, 29), policy.dueDate(MembershipType.STAFF, start));
    }

    @Test
    void dueDateMovesPastClosedDays() {
        // 2024-03-03 + 21 days = Sunday 2024-03-24; Monday the 25th is a holiday.
        DueDatePolicy policy = new DueDatePolicy(
                LibraryCalendar.closedSundaysAnd(Set.of(LocalDate.of(2024, 3, 25))));

        assertEquals(LocalDate.of(2024, 3, 26), policy.dueDate(MembershipType.ADULT, LocalDate.of(2024, 3, 3)));
    }
}
