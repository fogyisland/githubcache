import packageJson from '../../package.json';

/**
 * M32.7.7-a — Single source of truth for the build's version + project
 * metadata (GitHub repo URL, author name + profile URL).
 *
 * Read from package.json at build time (Next.js inlines the JSON).
 *
 * Lives in src/lib/ (not src/app/) because it's server-only — a client
 * component that imports this would pull the entire package.json into
 * the browser bundle. The pattern is: a server-side page reads here
 * directly and renders the four strings in the page tree (no client
 * component needed). See `src/app/admin/about/page.tsx`.
 *
 * Exported as a small object so callers can't accidentally mutate the
 * inlined values (and so JSDoc on the type is preserved at the import
 * site).
 */
export interface ProjectMetadata {
  version: string;
  repoUrl: string;
  authorName: string;
  authorUrl: string;
}

const author = packageJson.author as { name: string; url: string };
const repository = packageJson.repository as { url: string };

export const PROJECT_METADATA: ProjectMetadata = {
  version: packageJson.version,
  repoUrl: repository.url,
  authorName: author.name,
  authorUrl: author.url,
};