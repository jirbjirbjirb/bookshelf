import Link from "next/link";
import { notFound } from "next/navigation";
import { BookCard } from "@/app/book-card";
import { LocalDate } from "@/app/local-date";
import { bookLookupSlot } from "@/lib/book-limit";
import { handlesFor } from "@/lib/handles";
import { shortDid } from "@/lib/index-event";
import { bookCached, getBook, type Book } from "@/lib/openlibrary";
import { isBookId, type Result } from "@/lib/review-record";
import {
  BOOK_PAGE_LIMIT,
  cachedBook,
  reviewsForBook,
  storeBook,
} from "@/lib/review-index";

// Dynamic, so a new review is never served from a cached page.
export const dynamic = "force-dynamic";

// How long a cache miss may wait for a free Open Library lookup slot before the page gives up.
const LOOKUP_WAIT_MS = 3_000;
const BUSY = "Too many book lookups right now. Try again in a moment.";

// Title and authors come from Open Library, never from a review record: records are written by their
// authors and could name any book. The indexer's queue usually has the details cached already. A miss
// is looked up here at the shared pace (lib/book-limit.ts); storeBook keeps the result only for a book
// some review names, so visits to other ids add no rows. getBook's own in-memory cache absorbs repeat
// views of those. A work Open Library does not know is a 404, so its reviews stay hidden.
async function loadBook(id: string): Promise<Result<Book | null>> {
  const cached = cachedBook(id);
  if (cached.status === "found") return { ok: true, value: cached.book };
  if (cached.status === "unknown") return { ok: true, value: null };
  if (!bookCached(id) && !(await bookLookupSlot(LOOKUP_WAIT_MS)))
    return { ok: false, error: BUSY };
  const res = await getBook(id);
  if (res.ok) storeBook(id, res.value);
  return res;
}

export default async function BookPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const id = (await params).id;
  if (!isBookId(id)) notFound();
  const found = await loadBook(id);
  if (!found.ok)
    return (
      <main>
        <h1>Book</h1>
        <p role="alert">{found.error}</p>
      </main>
    );
  const book = found.value;
  if (!book) notFound();

  const reviews = reviewsForBook(id);
  const handles = await handlesFor(reviews.map((r) => r.did));

  return (
    <main>
      <h1>Book</h1>
      <BookCard
        coverId={book.coverId}
        title={book.title}
        authors={book.authors}
        year={book.year}
      >
        <Link href={`/reviews/new?book=${book.id}`}>Review this book</Link>
      </BookCard>

      <h2>Reviews</h2>
      {reviews.length === 0 && <p>No reviews of this book yet.</p>}
      {reviews.map((r, i) => {
        const handle = handles[i];
        return (
          <article key={`${r.did}/${r.rkey}`} className="review">
            <p className="meta">
              {handle ? (
                <Link href={`/u/${handle}`}>@{handle}</Link>
              ) : (
                <span title={r.did}>{shortDid(r.did)}</span>
              )}{" "}
              · <LocalDate iso={r.createdAt} />
            </p>
            {r.rating !== undefined && <p>Rating: {r.rating} / 5</p>}
            <p className="review-text">{r.text}</p>
          </article>
        );
      })}
      {reviews.length === BOOK_PAGE_LIMIT && (
        <p className="meta">Showing the newest {BOOK_PAGE_LIMIT} reviews.</p>
      )}
    </main>
  );
}
