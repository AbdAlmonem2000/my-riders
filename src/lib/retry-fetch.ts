// A fetch that tries again when the request never got an answer — a dropped
// connection, a network blip, a worker restarting mid-deploy. The browser
// reports those as a bare TypeError ("Failed to fetch"); a real answer from
// the server (even an error status) is returned as-is and never retried.
// Most server functions here are "set this value" writes, so sending one
// again is harmless; a lost answer to a create (rare) could repeat it.

const DELAYS_MS = [400, 1200, 2500];

function isNetworkFailure(err: unknown): boolean {
  if (err instanceof DOMException && err.name === "AbortError") return false;
  return err instanceof TypeError;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const retryingFetch: typeof fetch = async (input, init) => {
  for (let attempt = 0; ; attempt++) {
    // A Request's body can only be read once — send a fresh copy each try.
    const request = input instanceof Request ? input.clone() : input;
    try {
      return await fetch(request, init);
    } catch (err) {
      if (!isNetworkFailure(err) || attempt >= DELAYS_MS.length || init?.signal?.aborted) {
        throw err;
      }
      await wait(DELAYS_MS[attempt]);
    }
  }
};

export function isNetworkErrorMessage(msg: string): boolean {
  return /failed to fetch|networkerror|load failed|network request failed/i.test(msg);
}
