// Browser side. What a visitor of the hosted demo did is kept in their cookies, and every change comes back
// with a longer list. Two changes sent at once would each come back with a list that lacks the other one, and
// the browser would keep only the last. So changes go out one after another.
let last: Promise<unknown> = Promise.resolve();

/** POST a change to the demo, after every earlier change has been answered. */
export function sendChange(url: string, body?: unknown): Promise<Response> {
  const send = () => fetch(url, { method: "POST", ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
  const mine = last.then(send, send);
  last = mine.catch(() => {});
  return mine;
}

/** An answer that says the visit's list of changes is full. The only way on is to reset. */
export const isFull = (body: unknown): boolean => typeof body === "object" && body !== null && (body as { full?: unknown }).full === true;
