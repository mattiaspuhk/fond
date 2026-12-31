/** The longest address Fond takes, wherever it comes from: a message, a caption, an export, a page or the app. */
export const MAX_ADDRESS = 5000;

/**
 * A stranger's address, or null when it isn't one or is too long. Use this before looking at searchParams: from Node 24
 * on, reading 300,000 parts without a "=" takes four seconds, and twice as many take four times as long.
 */
export const parsedAddress = (raw: string): URL | null => (raw.length <= MAX_ADDRESS && URL.canParse(raw) ? new URL(raw) : null);
