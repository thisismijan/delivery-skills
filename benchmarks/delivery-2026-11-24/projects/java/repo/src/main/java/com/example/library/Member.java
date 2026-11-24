package com.example.library;

import java.util.Objects;

/** A registered borrower. */
public record Member(String id, String name, String email, MembershipType type) {

    public Member {
        Objects.requireNonNull(id, "id");
        Objects.requireNonNull(name, "name");
        Objects.requireNonNull(type, "type");
        if (id.isBlank()) {
            throw new IllegalArgumentException("id must not be blank");
        }
        if (name.isBlank()) {
            throw new IllegalArgumentException("name must not be blank");
        }
        email = email == null ? "" : email.trim();
        if (!email.isEmpty() && !email.contains("@")) {
            throw new IllegalArgumentException("email is not valid: " + email);
        }
    }
}
