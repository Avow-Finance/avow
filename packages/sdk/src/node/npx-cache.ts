/** Whether a file runs from npx's own cache, which npx may clear or replace. */
export const fromNpxCache = (file: string) => /[\\/]_npx[\\/]/.test(file)
