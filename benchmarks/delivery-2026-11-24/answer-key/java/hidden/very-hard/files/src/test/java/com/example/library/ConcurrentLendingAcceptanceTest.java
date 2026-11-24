package com.example.library;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertInstanceOf;

import java.math.BigDecimal;
import java.time.Clock;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.function.IntFunction;
import java.util.stream.Collectors;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;

class ConcurrentLendingAcceptanceTest {

    private static final int ROUNDS = 25;
    private static final LocalDate D0 = LocalDate.of(2024, 10, 1);

    private Catalog catalog;
    private MemberRegistry members;
    private LoanService service;

    private void setUp(int copies, int adults) {
        catalog = new Catalog();
        catalog.addBook(new Book("b1", "Middlemarch", "George Eliot", "", 1871));
        for (int i = 1; i <= copies; i++) {
            catalog.addCopy("b1", "c" + i);
        }
        members = new MemberRegistry();
        for (int i = 0; i < adults; i++) {
            members.register(new Member("m" + i, "Member " + i, "", MembershipType.ADULT));
        }
        members.register(new Member("kid", "Kit", "", MembershipType.CHILD));
        Clock clock = Clock.fixed(D0.atStartOfDay(ZoneOffset.UTC).toInstant(), ZoneOffset.UTC);
        service = new LoanService(catalog, members, new DueDatePolicy(LibraryCalendar.alwaysOpen()),
                new FineCalculator(new BigDecimal("0.20")), clock);
    }

    /**
     * Runs one task per thread, all released at the same moment, and returns each task's result or
     * the exception it threw, in task order.
     */
    private static List<Object> runTogether(int threads, IntFunction<Callable<Object>> task) throws Exception {
        ExecutorService pool = Executors.newFixedThreadPool(threads);
        try {
            CountDownLatch ready = new CountDownLatch(threads);
            CountDownLatch start = new CountDownLatch(1);
            List<Future<Object>> futures = new ArrayList<>();
            for (int i = 0; i < threads; i++) {
                Callable<Object> body = task.apply(i);
                futures.add(pool.submit(() -> {
                    ready.countDown();
                    start.await();
                    try {
                        return body.call();
                    } catch (RuntimeException e) {
                        return e;
                    }
                }));
            }
            ready.await(10, TimeUnit.SECONDS);
            start.countDown();
            List<Object> outcomes = new ArrayList<>();
            for (Future<Object> future : futures) {
                outcomes.add(future.get(10, TimeUnit.SECONDS));
            }
            return outcomes;
        } finally {
            pool.shutdownNow();
        }
    }

    private static List<Loan> loans(List<Object> outcomes) {
        return outcomes.stream().filter(Loan.class::isInstance).map(Loan.class::cast).toList();
    }

    private static void assertAllFailuresAre(Class<?> type, List<Object> outcomes, int expected) {
        List<Object> failures = outcomes.stream().filter(o -> !(o instanceof Loan)).toList();
        assertEquals(expected, failures.size(), "failures: " + failures);
        for (Object failure : failures) {
            assertInstanceOf(type, failure);
        }
    }

    @Test
    void onlyOneOfManyThreadsGetsTheLastCopy() throws Exception {
        for (int round = 0; round < ROUNDS; round++) {
            setUp(1, 16);

            List<Object> outcomes = runTogether(16, i -> () -> service.checkout("m" + i, "c1"));

            List<Loan> won = loans(outcomes);
            assertEquals(1, won.size());
            assertAllFailuresAre(CopyUnavailableException.class, outcomes, 15);
            assertEquals(won.get(0).memberId(), service.activeLoanFor("c1").orElseThrow().memberId());
        }
    }

    @Test
    void checkoutAnyLendsEachAvailableCopyExactlyOnce() throws Exception {
        for (int round = 0; round < ROUNDS; round++) {
            setUp(5, 20);

            List<Object> outcomes = runTogether(20, i -> () -> service.checkoutAny("m" + i, "b1"));

            List<Loan> won = loans(outcomes);
            assertEquals(5, won.size());
            Set<String> copies = won.stream().map(Loan::copyId).collect(Collectors.toSet());
            assertEquals(Set.of("c1", "c2", "c3", "c4", "c5"), copies);
            assertAllFailuresAre(CopyUnavailableException.class, outcomes, 15);
        }
    }

    @Test
    void memberLimitHoldsWhenOneMemberBorrowsFromManyKiosks() throws Exception {
        for (int round = 0; round < ROUNDS; round++) {
            setUp(12, 0);

            List<Object> outcomes = runTogether(12, i -> () -> service.checkout("kid", "c" + (i + 1)));

            assertEquals(3, loans(outcomes).size());
            assertAllFailuresAre(LoanLimitExceededException.class, outcomes, 9);
            assertEquals(3, service.activeLoans("kid").size());
            long onLoan = catalog.copiesOf("b1").stream().filter(c -> c.status() == CopyStatus.ON_LOAN).count();
            assertEquals(3, onLoan);
        }
    }

    @Test
    void concurrentRenewalsOfOneLoanSucceedAtMostTwice() throws Exception {
        for (int round = 0; round < ROUNDS; round++) {
            setUp(1, 1);
            Loan loan = service.checkout("m0", "c1");

            List<Object> outcomes = runTogether(12, i -> () -> service.renew(loan.id()));

            assertEquals(2, loans(outcomes).size());
            assertAllFailuresAre(RenewalRefusedException.class, outcomes, 10);
            for (Object outcome : outcomes) {
                if (outcome instanceof RenewalRefusedException refused) {
                    assertEquals(RenewalRefusedException.Reason.LIMIT_REACHED, refused.reason());
                }
            }
            Loan current = service.findLoan(loan.id()).orElseThrow();
            assertEquals(2, current.renewals());
            assertEquals(D0.plusDays(63), current.dueOn());
        }
    }

    @Test
    void loanIdsStayConsecutiveWhenManyCheckoutsFail() throws Exception {
        for (int round = 0; round < ROUNDS; round++) {
            setUp(10, 30);

            List<Object> outcomes = runTogether(30, i -> () -> service.checkoutAny("m" + i, "b1"));

            List<Loan> won = loans(outcomes);
            assertEquals(10, won.size());
            assertAllFailuresAre(CopyUnavailableException.class, outcomes, 20);
            Set<String> ids = new HashSet<>();
            for (Loan loan : won) {
                ids.add(loan.id());
            }
            Set<String> expected = IntStream.rangeClosed(1, 10).mapToObj(n -> "L-" + n).collect(Collectors.toSet());
            assertEquals(expected, ids);

            service.returnCopy("c1");
            assertEquals("L-11", service.checkout("kid", "c1").id());
        }
    }
}
