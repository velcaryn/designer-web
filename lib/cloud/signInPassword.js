/**
 * Sign-in passwords. Pure: the sign-in route and scripts/check-field.mjs
 * both use it.
 */

/**
 * The passwords a sign-in tries, in order: what was typed, then the same
 * without the spaces or tabs at its end. A password copied from a message or
 * a spreadsheet cell often brings a tab or a space along, and the sign-in
 * then fails for a reason nobody can see on the screen. What was typed is
 * tried first, so a password that really does end in a space still works.
 */
export function passwordTries(password) {
    const typed = String(password ?? '');
    const trimmed = typed.replace(/\s+$/, '');
    return trimmed && trimmed !== typed ? [typed, trimmed] : [typed];
}

/**
 * What a sign-in compares against when the username does not exist, so a
 * wrong username takes as long as a wrong password and the time taken never
 * says which usernames are real. It must be a well-formed cost-12 bcrypt
 * hash, exactly 60 characters: bcrypt answers a malformed one at once, which
 * is the leak this is here to close. No password matches it.
 */
export const DUMMY_PASSWORD_HASH = '$2b$12$invalidhashfortimingnormalization00000000000000000000';
