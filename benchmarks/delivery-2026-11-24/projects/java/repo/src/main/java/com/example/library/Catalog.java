package com.example.library;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;

/**
 * The library's holdings: every book and every physical copy of it.
 */
public class Catalog {

    private static final Comparator<Book> BY_TITLE =
            Comparator.comparing((Book b) -> b.title().toLowerCase(Locale.ROOT)).thenComparing(Book::id);

    private final Map<String, Book> books = new LinkedHashMap<>();
    private final Map<String, BookCopy> copies = new LinkedHashMap<>();

    /**
     * Adds a book to the catalog.
     *
     * @throws IllegalArgumentException if a book with the same id is already catalogued
     */
    public Book addBook(Book book) {
        if (books.containsKey(book.id())) {
            throw new IllegalArgumentException("book already catalogued: " + book.id());
        }
        books.put(book.id(), book);
        return book;
    }

    /**
     * Registers a new physical copy of an existing book. New copies start {@link CopyStatus#AVAILABLE}.
     *
     * @throws NotFoundException if the book is not catalogued
     * @throws IllegalArgumentException if the copy id is already in use
     */
    public BookCopy addCopy(String bookId, String copyId) {
        getBook(bookId);
        if (copies.containsKey(copyId)) {
            throw new IllegalArgumentException("copy id already in use: " + copyId);
        }
        BookCopy copy = new BookCopy(copyId, bookId);
        copies.put(copyId, copy);
        return copy;
    }

    public Optional<Book> findBook(String bookId) {
        return Optional.ofNullable(books.get(bookId));
    }

    public Book getBook(String bookId) {
        Book book = books.get(bookId);
        if (book == null) {
            throw new NotFoundException("book", bookId);
        }
        return book;
    }

    public Optional<Book> findByIsbn(String isbn) {
        if (isbn == null || isbn.isBlank()) {
            return Optional.empty();
        }
        String wanted = normaliseIsbn(isbn);
        return books.values().stream()
                .filter(b -> normaliseIsbn(b.isbn()).equals(wanted))
                .findFirst();
    }

    /**
     * Books whose title contains the fragment, ignoring case, sorted by title (ignoring case) then id.
     * A blank fragment matches nothing.
     */
    public List<Book> searchByTitle(String fragment) {
        if (fragment == null || fragment.isBlank()) {
            return List.of();
        }
        String needle = fragment.trim().toLowerCase(Locale.ROOT);
        return books.values().stream()
                .filter(b -> b.title().toLowerCase(Locale.ROOT).contains(needle))
                .sorted(BY_TITLE)
                .toList();
    }

    /** Every catalogued book, sorted by title (ignoring case) then id. */
    public List<Book> allBooks() {
        return books.values().stream().sorted(BY_TITLE).toList();
    }

    public BookCopy getCopy(String copyId) {
        BookCopy copy = copies.get(copyId);
        if (copy == null) {
            throw new NotFoundException("copy", copyId);
        }
        return copy;
    }

    /** All copies of a book in the order they were registered. */
    public List<BookCopy> copiesOf(String bookId) {
        getBook(bookId);
        List<BookCopy> result = new ArrayList<>();
        for (BookCopy copy : copies.values()) {
            if (copy.bookId().equals(bookId)) {
                result.add(copy);
            }
        }
        return result;
    }

    /** Copies of a book that are on the shelf right now, in registration order. */
    public List<BookCopy> availableCopies(String bookId) {
        return copiesOf(bookId).stream().filter(BookCopy::isAvailable).toList();
    }

    /**
     * Takes a copy off the shelf for repair.
     *
     * @throws CopyUnavailableException if the copy is not currently on the shelf
     */
    public void sendToRepair(String copyId) {
        BookCopy copy = getCopy(copyId);
        if (copy.status() != CopyStatus.AVAILABLE) {
            throw new CopyUnavailableException(copyId, copy.status());
        }
        copy.setStatus(CopyStatus.IN_REPAIR);
    }

    /**
     * Puts a repaired copy back on the shelf.
     *
     * @throws IllegalStateException if the copy is not in repair
     */
    public void returnFromRepair(String copyId) {
        BookCopy copy = getCopy(copyId);
        if (copy.status() != CopyStatus.IN_REPAIR) {
            throw new IllegalStateException("copy " + copyId + " is not in repair");
        }
        copy.setStatus(CopyStatus.AVAILABLE);
    }

    void markOnLoan(BookCopy copy) {
        copy.setStatus(CopyStatus.ON_LOAN);
    }

    void markReturned(BookCopy copy) {
        copy.setStatus(CopyStatus.AVAILABLE);
    }

    private static String normaliseIsbn(String isbn) {
        return isbn.replace("-", "").replace(" ", "").toUpperCase(Locale.ROOT);
    }
}
