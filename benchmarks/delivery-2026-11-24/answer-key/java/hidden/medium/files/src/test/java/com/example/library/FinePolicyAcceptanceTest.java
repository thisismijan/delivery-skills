package com.example.library;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import java.math.BigDecimal;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.Set;
import org.junit.jupiter.api.Test;

class FinePolicyAcceptanceTest {

    // July 2024: the 1st is a Monday.
    private static final LocalDate FRI = LocalDate.of(2024, 7, 5);
    private static final LocalDate SAT = LocalDate.of(2024, 7, 6);
    private static final LocalDate SUN = LocalDate.of(2024, 7, 7);
    private static final LocalDate MON = LocalDate.of(2024, 7, 8);
    private static final LocalDate TUE = LocalDate.of(2024, 7, 9);
    private static final LocalDate WED = LocalDate.of(2024, 7, 10);

    private static FineCalculator calculator(String rate, int grace, String cap, LibraryCalendar calendar) {
        return new FineCalculator(new FinePolicy(new BigDecimal(rate), grace, new BigDecimal(cap)), calendar);
    }

    private static FineCalculator openEveryDay(String rate, int grace, String cap) {
        return calculator(rate, grace, cap, LibraryCalendar.alwaysOpen());
    }

    @Test
    void returnedOnOrBeforeTheDueDateIsFree() {
        FineCalculator fines = openEveryDay("0.50", 0, "10.00");

        assertEquals(new BigDecimal("0.00"), fines.fineFor(WED, WED));
        assertEquals(new BigDecimal("0.00"), fines.fineFor(WED, MON));
    }

    @Test
    void graceDaysAreFree() {
        FineCalculator fines = openEveryDay("0.50", 2, "10.00");

        assertEquals(new BigDecimal("0.00"), fines.fineFor(FRI, SUN));
        assertEquals(new BigDecimal("0.50"), fines.fineFor(FRI, MON));
    }

    @Test
    void graceDaysAreNeverChargedRetroactively() {
        FineCalculator fines = openEveryDay("0.50", 2, "10.00");

        assertEquals(new BigDecimal("1.50"), fines.fineFor(FRI, WED));
    }

    @Test
    void closedDaysAreNotCharged() {
        FineCalculator fines = calculator("0.40", 0, "10.00", LibraryCalendar.closedSundaysAnd(Set.of()));

        assertEquals(new BigDecimal("0.80"), fines.fineFor(FRI, MON));
    }

    @Test
    void closedDaysDoNotUseUpTheGracePeriod() {
        FineCalculator fines = calculator("0.40", 1, "10.00", LibraryCalendar.closedSundaysAnd(Set.of(MON)));

        assertEquals(new BigDecimal("0.00"), fines.fineFor(SAT, TUE));
        assertEquals(new BigDecimal("0.40"), fines.fineFor(SAT, WED));
    }

    @Test
    void fineIsCappedPerLoan() {
        FineCalculator fines = openEveryDay("1.00", 0, "5.00");

        assertEquals(new BigDecimal("4.00"), fines.fineFor(FRI, TUE));
        assertEquals(new BigDecimal("5.00"), fines.fineFor(FRI, FRI.plusDays(30)));
    }

    @Test
    void roundsOnceOnTheTotalHalfUp() {
        FineCalculator fines = openEveryDay("0.125", 0, "100.00");

        assertEquals(new BigDecimal("0.13"), fines.fineFor(FRI, SAT));
        assertEquals(new BigDecimal("0.38"), fines.fineFor(FRI, MON));
    }

    @Test
    void resultAlwaysHasTwoDecimalPlaces() {
        assertEquals(new BigDecimal("3.00"), openEveryDay("1", 0, "10").fineFor(FRI, MON));
        assertEquals(new BigDecimal("2.50"), openEveryDay("1", 0, "2.5").fineFor(FRI, WED));
        assertEquals(new BigDecimal("0.00"), openEveryDay("1", 0, "0").fineFor(FRI, WED));
    }

    @Test
    void policyRejectsNegativeSettings() {
        assertThrows(IllegalArgumentException.class,
                () -> new FinePolicy(new BigDecimal("-0.01"), 0, new BigDecimal("1.00")));
        assertThrows(IllegalArgumentException.class,
                () -> new FinePolicy(new BigDecimal("0.10"), -1, new BigDecimal("1.00")));
        assertThrows(IllegalArgumentException.class,
                () -> new FinePolicy(new BigDecimal("0.10"), 0, new BigDecimal("-1.00")));
    }

    @Test
    void returnReceiptUsesThePolicy() {
        Catalog catalog = new Catalog();
        catalog.addBook(new Book("b1", "Emma", "Jane Austen", "", 1815));
        catalog.addCopy("b1", "c1");
        MemberRegistry members = new MemberRegistry();
        members.register(new Member("m1", "Kit", "", MembershipType.CHILD));
        LibraryCalendar calendar = LibraryCalendar.closedSundaysAnd(Set.of());
        SettableClock clock = new SettableClock(LocalDate.of(2024, 6, 21));
        LoanService service = new LoanService(catalog, members, new DueDatePolicy(calendar),
                calculator("0.30", 1, "10.00", calendar), clock);

        Loan loan = service.checkout("m1", "c1");
        assertEquals(FRI, loan.dueOn());

        clock.set(WED);
        assertEquals(new BigDecimal("0.90"), service.returnCopy("c1").fine());
    }

    @Test
    void activeLoanIsMeasuredToTheAsOfDate() {
        Catalog catalog = new Catalog();
        catalog.addBook(new Book("b1", "Emma", "Jane Austen", "", 1815));
        catalog.addCopy("b1", "c1");
        MemberRegistry members = new MemberRegistry();
        members.register(new Member("m1", "Kit", "", MembershipType.CHILD));
        FineCalculator fines = openEveryDay("0.25", 1, "10.00");
        LoanService service = new LoanService(catalog, members,
                new DueDatePolicy(LibraryCalendar.alwaysOpen()), fines, new SettableClock(LocalDate.of(2024, 6, 21)));

        Loan loan = service.checkout("m1", "c1");

        assertEquals(new BigDecimal("0.75"), fines.fineFor(loan, LocalDate.of(2024, 7, 9)));
    }

    private static final class SettableClock extends Clock {
        private Instant now;

        SettableClock(LocalDate date) {
            set(date);
        }

        void set(LocalDate date) {
            now = date.atStartOfDay(ZoneOffset.UTC).toInstant();
        }

        @Override
        public ZoneId getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(ZoneId zone) {
            throw new UnsupportedOperationException();
        }

        @Override
        public Instant instant() {
            return now;
        }
    }
}
