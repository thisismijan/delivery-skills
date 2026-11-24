package com.example.library;

import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;

/** All registered members, plus which of them are currently suspended from borrowing. */
public class MemberRegistry {

    private final Map<String, Member> members = new LinkedHashMap<>();
    private final Set<String> suspended = new HashSet<>();

    /**
     * @throws IllegalArgumentException if the id is already registered
     */
    public Member register(Member member) {
        if (members.containsKey(member.id())) {
            throw new IllegalArgumentException("member already registered: " + member.id());
        }
        members.put(member.id(), member);
        return member;
    }

    public Optional<Member> find(String memberId) {
        return Optional.ofNullable(members.get(memberId));
    }

    public Member get(String memberId) {
        Member member = members.get(memberId);
        if (member == null) {
            throw new NotFoundException("member", memberId);
        }
        return member;
    }

    /** Every member, sorted by name then id. */
    public List<Member> all() {
        return members.values().stream()
                .sorted(Comparator.comparing(Member::name).thenComparing(Member::id))
                .toList();
    }

    /** Stops a member from borrowing until {@link #reinstate(String)} is called. */
    public void suspend(String memberId) {
        get(memberId);
        suspended.add(memberId);
    }

    public void reinstate(String memberId) {
        get(memberId);
        suspended.remove(memberId);
    }

    public boolean isSuspended(String memberId) {
        get(memberId);
        return suspended.contains(memberId);
    }
}
