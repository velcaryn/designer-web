/**
 * The stored date of an attendance row, from a 'YYYY-MM-DD' key.
 *
 * Moved here from the attendance route unchanged, so that a row the field app
 * writes (Start day marks the rep present) lands on exactly the instant the
 * HR attendance page queries for that date. Both go through this one
 * function, so they agree on whatever server they run on.
 */
export function attendanceDayBounds(dateStr) {
    const start = new Date(dateStr);
    start.setHours(0, 0, 0, 0);
    const end = new Date(start);
    end.setDate(end.getDate() + 1);
    return { start, end };
}
