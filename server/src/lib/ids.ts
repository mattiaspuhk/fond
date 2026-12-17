import { v7 } from 'uuid';

/** UUIDv7, so IDs sort by creation time. */
export const newId = (): string => v7();
