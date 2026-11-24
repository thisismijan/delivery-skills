package com.example.library;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.time.DayOfWeek;
import java.time.LocalDate;
import java.util.EnumSet;
import java.util.Set;
import org.junit.jupiter.api.Test;

class LibraryCalendarTest {

    private static final LocalDate SAT = LocalDate.of(2024, 3, 9);
    private static final LocalDate SUN = LocalDate.of(2024, 3, 10);
    private static final LocalDate MON = LocalDate.of(2024, 3, 11);
    private static final LocalDate TUE = LocalDate.of(2024, 3, 12);

    @Test
    void closedOnWeekdaysAndDates() {
        LibraryCalendar calendar = LibraryCalendar.closedSundaysAnd(Set.of(MON));

        assertTrue(calendar.isOpen(SAT));
        assertTrue(calendar.isClosed(SUN));
        assertTrue(calendar.isClosed(MON));
        assertFalse(calendar.isClosed(TUE));
    }

    @Test
    void nextOpenDaySkipsConsecutiveClosedDays() {
        LibraryCalendar calendar = LibraryCalendar.closedSundaysAnd(Set.of(MON));

        assertEquals(SAT, calendar.nextOpenDay(SAT));
        assertEquals(TUE, calendar.nextOpenDay(SUN));
    }

    @Test
    void mustBeOpenSomeWeekday() {
        assertThrows(IllegalArgumentException.class,
                () -> new LibraryCalendar(EnumSet.allOf(DayOfWeek.class), Set.of()));
    }
}
