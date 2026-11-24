package com.example.library;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import org.junit.jupiter.api.Test;

class MemberRegistryTest {

    private final MemberRegistry registry = new MemberRegistry();

    @Test
    void rejectsDuplicateRegistration() {
        registry.register(new Member("m1", "Ada", "ada@example.com", MembershipType.ADULT));

        assertThrows(IllegalArgumentException.class,
                () -> registry.register(new Member("m1", "Other", "", MembershipType.CHILD)));
    }

    @Test
    void unknownMemberIsNotFound() {
        assertTrue(registry.find("ghost").isEmpty());
        assertThrows(NotFoundException.class, () -> registry.get("ghost"));
    }

    @Test
    void suspendAndReinstate() {
        registry.register(new Member("m1", "Ada", "", MembershipType.ADULT));

        registry.suspend("m1");
        assertTrue(registry.isSuspended("m1"));

        registry.reinstate("m1");
        assertFalse(registry.isSuspended("m1"));
    }

    @Test
    void listsMembersByNameThenId() {
        registry.register(new Member("m3", "Zoe", "", MembershipType.ADULT));
        registry.register(new Member("m2", "Ada", "", MembershipType.CHILD));
        registry.register(new Member("m1", "Ada", "", MembershipType.STAFF));

        assertEquals(List.of("m1", "m2", "m3"), registry.all().stream().map(Member::id).toList());
    }

    @Test
    void rejectsMalformedEmail() {
        assertThrows(IllegalArgumentException.class,
                () -> new Member("m1", "Ada", "not-an-email", MembershipType.ADULT));
    }
}
