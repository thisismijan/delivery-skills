package com.example.library;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import java.math.BigDecimal;
import java.time.LocalDate;
import org.junit.jupiter.api.Test;

class FineCalculatorTest {

    private static final LocalDate BORROWED = LocalDate.of(2024, 5, 1);
    private static final LocalDate DUE = LocalDate.of(2024, 5, 22);

    private final FineCalculator calculator = new FineCalculator(new BigDecimal("0.25"));

    @Test
    void noFineWhenReturnedOnTheDueDate() {
        Loan loan = new Loan("L-1", "c1", "b1", "m1", BORROWED, DUE);
        loan.markReturned(DUE);

        assertEquals(new BigDecimal("0.00"), calculator.fineFor(loan, DUE.plusDays(30)));
    }

    @Test
    void chargesPerDayLate() {
        Loan loan = new Loan("L-1", "c1", "b1", "m1", BORROWED, DUE);
        loan.markReturned(DUE.plusDays(3));

        assertEquals(new BigDecimal("0.75"), calculator.fineFor(loan, DUE.plusDays(10)));
    }

    @Test
    void activeLoanIsMeasuredToTheGivenDate() {
        Loan loan = new Loan("L-1", "c1", "b1", "m1", BORROWED, DUE);

        assertEquals(new BigDecimal("1.25"), calculator.fineFor(loan, DUE.plusDays(5)));
    }

    @Test
    void rejectsNegativeRate() {
        assertThrows(IllegalArgumentException.class, () -> new FineCalculator(new BigDecimal("-0.01")));
    }
}
