package com.example.library;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import java.math.BigDecimal;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.Arrays;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class LoanHistoryExportAcceptanceTest {

    private static final String HEADER =
            "loan_id,member_id,book_id,copy_id,title,borrowed_on,due_on,returned_on,renewals\n";
    private static final LocalDate D0 = LocalDate.of(2024, 10, 1);

    private Catalog catalog;
    private SettableClock clock;
    private LoanService service;

    @BeforeEach
    void setUp() {
        catalog = new Catalog();
        MemberRegistry members = new MemberRegistry();
        members.register(new Member("a1", "Ada", "", MembershipType.ADULT));
        members.register(new Member("a2", "Bea", "", MembershipType.ADULT));
        members.register(new Member("m-a", "Ann", "", MembershipType.STAFF));
        members.register(new Member("m-b", "Ben", "", MembershipType.STAFF));
        members.register(new Member("m-c", "Cat", "", MembershipType.STAFF));
        members.register(new Member("m-s", "Sid", "", MembershipType.STAFF));
        clock = new SettableClock(D0);
        service = new LoanService(catalog, members, new DueDatePolicy(LibraryCalendar.alwaysOpen()),
                new FineCalculator(new BigDecimal("0.20")), clock);
    }

    private static List<String> loanIdColumn(String csv) {
        return Arrays.stream(csv.split("\n")).skip(1).map(line -> line.substring(0, line.indexOf(','))).toList();
    }

    @Test
    void exportsOneLinePerLoanAfterTheHeader() {
        catalog.addBook(new Book("b1", "Middlemarch", "George Eliot", "", 1871));
        catalog.addBook(new Book("b2", "Persuasion", "Jane Austen", "", 1817));
        catalog.addCopy("b1", "c1");
        catalog.addCopy("b2", "c2");
        service.checkout("a1", "c1");
        clock.set(D0.plusDays(1));
        Loan second = service.checkout("a2", "c2");
        service.renew(second.id());
        clock.set(D0.plusDays(4));
        service.returnCopy("c1");

        String csv = service.exportHistory(D0, D0.plusDays(30));

        assertEquals(HEADER
                + "L-1,a1,b1,c1,Middlemarch,2024-10-01,2024-10-22,2024-10-05,0\n"
                + "L-2,a2,b2,c2,Persuasion,2024-10-02,2024-11-13,,1\n", csv);
    }

    @Test
    void rowsAreOrderedByBorrowDateThenMemberThenLoanNumber() {
        catalog.addBook(new Book("b1", "Middlemarch", "George Eliot", "", 1871));
        for (int i = 1; i <= 11; i++) {
            catalog.addCopy("b1", "c" + i);
        }
        service.checkout("m-b", "c1");
        service.checkout("m-a", "c2");
        clock.set(D0.minusDays(1));
        service.checkout("m-c", "c3");
        clock.set(D0.plusDays(1));
        for (int i = 4; i <= 10; i++) {
            service.checkout("m-s", "c" + i);
        }
        service.checkout("m-a", "c11");

        String csv = service.exportHistory(D0.minusDays(1), D0.plusDays(1));

        assertEquals(List.of("L-3", "L-2", "L-1", "L-11", "L-4", "L-5", "L-6", "L-7", "L-8", "L-9", "L-10"),
                loanIdColumn(csv));
    }

    @Test
    void fieldsWithCommasOrQuotesAreQuoted() {
        catalog.addBook(new Book("b1", "Eats, Shoots & Leaves", "Lynne Truss", "", 2003));
        catalog.addBook(new Book("b2", "The \"Ultimate\" Guide", "Someone", "", 2010));
        catalog.addBook(new Book("b3", "Plain Title", "Someone Else", "", 2011));
        catalog.addCopy("b1", "c1");
        catalog.addCopy("b2", "c2");
        catalog.addCopy("b3", "c3");
        service.checkout("a1", "c1");
        service.checkout("a1", "c2");
        service.checkout("a1", "c3");

        String csv = service.exportHistory(D0, D0);

        assertEquals(HEADER
                + "L-1,a1,b1,c1,\"Eats, Shoots & Leaves\",2024-10-01,2024-10-22,,0\n"
                + "L-2,a1,b2,c2,\"The \"\"Ultimate\"\" Guide\",2024-10-01,2024-10-22,,0\n"
                + "L-3,a1,b3,c3,Plain Title,2024-10-01,2024-10-22,,0\n", csv);
    }

    @Test
    void dateRangeIsInclusiveAndValidated() {
        catalog.addBook(new Book("b1", "Middlemarch", "George Eliot", "", 1871));
        for (int i = 1; i <= 4; i++) {
            catalog.addCopy("b1", "c" + i);
            clock.set(D0.plusDays(i - 1));
            service.checkout("m-s", "c" + i);
        }

        assertEquals(List.of("L-2", "L-3"), loanIdColumn(service.exportHistory(D0.plusDays(1), D0.plusDays(2))));
        assertEquals(HEADER, service.exportHistory(D0.plusDays(10), D0.plusDays(20)));
        assertThrows(IllegalArgumentException.class, () -> service.exportHistory(D0.plusDays(2), D0.plusDays(1)));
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
