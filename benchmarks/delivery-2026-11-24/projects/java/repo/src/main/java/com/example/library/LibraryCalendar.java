package com.example.library;

import java.time.DayOfWeek;
import java.time.LocalDate;
import java.util.EnumSet;
import java.util.Set;
import java.util.TreeSet;

/**
 * Which days the library is open. The library closes on fixed weekdays (for example every Sunday)
 * and on individual dates such as public holidays.
 */
public final class LibraryCalendar {

    private static final int MAX_LOOKAHEAD_DAYS = 366;

    private final Set<DayOfWeek> closedWeekdays;
    private final Set<LocalDate> closedDates;

    public LibraryCalendar(Set<DayOfWeek> closedWeekdays, Set<LocalDate> closedDates) {
        this.closedWeekdays = closedWeekdays.isEmpty()
                ? EnumSet.noneOf(DayOfWeek.class)
                : EnumSet.copyOf(closedWeekdays);
        this.closedDates = new TreeSet<>(closedDates);
        if (this.closedWeekdays.size() == DayOfWeek.values().length) {
            throw new IllegalArgumentException("the library must be open on at least one weekday");
        }
    }

    /** A calendar with no closed days at all. */
    public static LibraryCalendar alwaysOpen() {
        return new LibraryCalendar(Set.of(), Set.of());
    }

    /** Closed every Sunday and on the given dates. */
    public static LibraryCalendar closedSundaysAnd(Set<LocalDate> closedDates) {
        return new LibraryCalendar(Set.of(DayOfWeek.SUNDAY), closedDates);
    }

    public boolean isClosed(LocalDate date) {
        return closedWeekdays.contains(date.getDayOfWeek()) || closedDates.contains(date);
    }

    public boolean isOpen(LocalDate date) {
        return !isClosed(date);
    }

    /** The given date if the library is open on it, otherwise the first open day after it. */
    public LocalDate nextOpenDay(LocalDate from) {
        LocalDate day = from;
        for (int i = 0; i <= MAX_LOOKAHEAD_DAYS; i++) {
            if (isOpen(day)) {
                return day;
            }
            day = day.plusDays(1);
        }
        throw new IllegalStateException("no open day within a year of " + from);
    }
}
