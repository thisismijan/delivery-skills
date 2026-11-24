package com.example.library;

/** Raised when a suspended member tries to borrow. */
public class MemberSuspendedException extends LibraryException {

    public MemberSuspendedException(String memberId) {
        super("member " + memberId + " is suspended");
    }
}
