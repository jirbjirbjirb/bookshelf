import { isValidDid } from "@atproto/syntax";
import { REVIEW_NSID } from "./config";
import { readReviews, type ReviewRecord } from "./review-record";

// Pure logic only: turns one commit (from Jetstream or from this app's own write) into the change the
// index should make. Both paths go through here, so the book page accepts exactly what profiles accept.

// The fields of a commit the indexer needs. Jetstream v2 puts them directly on the message; the write
// path builds the same shape from the PDS response.
export type Commit = {
  did: string;
  collection: string;
  rkey: string;
  operation: string; // "create" | "update" | "delete", but the stream is untrusted
  cid?: string;
  record?: unknown;
};

export type IndexRow = {
  did: string;
  rkey: string;
  cid: string;
  bookId: string;
  title: string;
  authors: string[];
  coverId?: number;
  text: string;
  rating?: number;
  createdAt: string;
};

export type IndexOp =
  | { kind: "upsert"; row: IndexRow }
  | { kind: "delete"; did: string; rkey: string }
  | { kind: "skip"; reason: string };

function rowOf(did: string, rkey: string, cid: string, r: ReviewRecord): IndexRow {
  return {
    did,
    rkey,
    cid,
    bookId: r.bookId,
    title: r.title,
    authors: r.authors,
    ...(r.coverId !== undefined && { coverId: r.coverId }),
    text: r.text,
    ...(r.rating !== undefined && { rating: r.rating }),
    createdAt: r.createdAt,
  };
}

// A record that fails validation is removed rather than skipped: if an update makes a review invalid,
// the earlier valid version no longer exists and must not stay on the book page. Removing a row that
// was never stored does nothing.
export function opFromCommit(c: Commit): IndexOp {
  if (c.collection !== REVIEW_NSID) return { kind: "skip", reason: "collection" };
  if (!isValidDid(c.did)) return { kind: "skip", reason: "did" };

  const remove: IndexOp = { kind: "delete", did: c.did, rkey: c.rkey };
  if (c.operation === "delete") return remove;
  if (c.operation !== "create" && c.operation !== "update")
    return { kind: "skip", reason: "operation" };
  if (typeof c.cid !== "string" || !c.cid) return remove;

  // Same checks as profiles: lexicon, bookId shape, parseable createdAt, TID record key, URI naming this
  // DID. The URI is built from the commit, so the last check confirms the key and collection.
  const uri = `at://${c.did}/${c.collection}/${c.rkey}`;
  const { reviews } = readReviews([{ uri, cid: c.cid, value: c.record }], c.did);
  const review = reviews[0];
  if (!review) return remove;
  return { kind: "upsert", row: rowOf(c.did, c.rkey, c.cid, review.value) };
}

// Shortened form shown when a DID has no verified handle, e.g. did:plc:abcd…wxyz.
export function shortDid(did: string): string {
  const id = did.slice(did.lastIndexOf(":") + 1);
  const prefix = did.slice(0, did.length - id.length);
  return id.length <= 12 ? did : `${prefix}${id.slice(0, 4)}…${id.slice(-4)}`;
}
