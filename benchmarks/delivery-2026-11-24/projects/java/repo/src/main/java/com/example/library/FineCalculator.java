package com.example.library;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.LocalDate;
import java.util.Objects;

/**
 * Charges a flat amount for every calendar day a loan is overdue. Amounts are in the library's
 * currency, always with two decimal places.
 */
public class FineCalculator {

    private final BigDecimal dailyRate;

    public FineCalculator(BigDecimal dailyRate) {
        Objects.requireNonNull(dailyRate, "dailyRate");
        if (dailyRate.signum() < 0) {
            throw new IllegalArgumentException("dailyRate must not be negative");
        }
        this.dailyRate = dailyRate;
    }

    /**
     * The fine owed on a loan. For a returned loan this is measured to its return date; for an
     * active loan it is what would be owed if it came back on {@code asOf}.
     */
    public BigDecimal fineFor(Loan loan, LocalDate asOf) {
        long days = loan.daysOverdue(asOf);
        return dailyRate.multiply(BigDecimal.valueOf(days)).setScale(2, RoundingMode.HALF_UP);
    }

    public BigDecimal dailyRate() {
        return dailyRate;
    }
}
