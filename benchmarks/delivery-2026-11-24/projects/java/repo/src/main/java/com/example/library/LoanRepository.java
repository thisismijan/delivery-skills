package com.example.library;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/** In-memory store of every loan ever made, active or returned, in creation order. */
public class LoanRepository {

    private final Map<String, Loan> loans = new LinkedHashMap<>();

    public void save(Loan loan) {
        loans.put(loan.id(), loan);
    }

    public Optional<Loan> findById(String loanId) {
        return Optional.ofNullable(loans.get(loanId));
    }

    public Optional<Loan> findActiveByCopy(String copyId) {
        return loans.values().stream()
                .filter(l -> l.isActive() && l.copyId().equals(copyId))
                .findFirst();
    }

    public List<Loan> findActiveByMember(String memberId) {
        List<Loan> result = new ArrayList<>();
        for (Loan loan : loans.values()) {
            if (loan.isActive() && loan.memberId().equals(memberId)) {
                result.add(loan);
            }
        }
        return result;
    }

    public List<Loan> findByMember(String memberId) {
        return loans.values().stream().filter(l -> l.memberId().equals(memberId)).toList();
    }

    public List<Loan> findActive() {
        return loans.values().stream().filter(Loan::isActive).toList();
    }

    public List<Loan> all() {
        return List.copyOf(loans.values());
    }

    public int size() {
        return loans.size();
    }
}
