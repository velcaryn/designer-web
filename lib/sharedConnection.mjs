/**
 * One database connection, shared by everything in the process, that can
 * recover from a failed start.
 *
 * The connection used to be opened while the module loaded, and the promise
 * was kept whatever became of it. Two faults came from that: a failure before
 * any request was waiting had nobody to handle it, and a server copy whose
 * first attempt failed answered every later request with that same failure
 * until it was replaced.
 *
 * Here nothing is opened until somebody awaits it. Callers arriving together
 * share one attempt. A quick failure (a name lookup, a refused socket) is
 * tried once more; a slow one is not, because the request waiting on it has
 * no time left for a second. If it still fails the caller gets the error, as
 * before, and the NEXT caller starts afresh.
 *
 * `open` must return a new connection each time it is called. `store` is
 * where the attempt is kept, so that several copies of the module share one.
 */
export function sharedConnection(open, { store = {}, retryWithinMs = 5000, waitMs = 250, onFailure = () => {} } = {}) {
    async function attempt() {
        const started = Date.now();
        try {
            return await open();
        } catch (err) {
            const again = Date.now() - started <= retryWithinMs;
            onFailure(err, again);
            if (!again) throw err;
        }
        await new Promise((resolve) => setTimeout(resolve, waitMs));
        try {
            return await open();
        } catch (err) {
            onFailure(err, false);
            throw err;
        }
    }

    function get() {
        if (!store.current) {
            const mine = attempt();
            store.current = mine;
            // Forget a failure, so it is not handed to the next caller. This
            // also counts as handling it if the caller has gone away.
            mine.catch(() => {
                if (store.current === mine) store.current = null;
            });
        }
        return store.current;
    }

    // Awaited exactly like the promise it replaces.
    return {
        then: (ok, fail) => get().then(ok, fail),
        catch: (fail) => get().catch(fail),
        finally: (done) => get().finally(done),
    };
}
