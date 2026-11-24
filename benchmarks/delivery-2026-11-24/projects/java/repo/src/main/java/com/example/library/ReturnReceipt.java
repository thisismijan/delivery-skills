package com.example.library;

import java.math.BigDecimal;

/** What the desk prints when a copy comes back: the closed loan and any fine now owed on it. */
public record ReturnReceipt(Loan loan, BigDecimal fine) {

    public boolean hasFine() {
        return fine.signum() > 0;
    }
}
