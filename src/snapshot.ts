// The pull request's head commit, read into memory and never written to disk,
// so nothing in it can run or be loaded.
import { Readable } from "node:stream";
import { createGunzip } from "node:zlib";
import tar from "tar-stream";
import type { GitHub } from "./github.ts";

export interface Limits {
  file: number;
  total: number;
}

export const LIMITS: Limits = { file: 1024 * 1024, total: 200 * 1024 * 1024 };

export interface Snapshot {
  paths(): string[];
  has(path: string): boolean;
  read(path: string): Promise<string | undefined>;
  // Undefined when the repository is too large to hold, so to search.
  files: Map<string, string> | undefined;
}

class TooLarge extends Error {}

export async function unpack(archive: ReadableStream<Uint8Array> | Readable, limits = LIMITS): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  const extract = tar.extract();
  const source = archive instanceof Readable ? archive : Readable.fromWeb(archive as import("node:stream/web").ReadableStream);
  const gunzip = createGunzip();
  source.on("error", (error) => extract.destroy(error));
  gunzip.on("error", (error) => extract.destroy(error));
  source.pipe(gunzip).pipe(extract);

  let total = 0;
  try {
    for await (const entry of extract) {
      // GitHub puts everything in one folder named after the commit.
      const path = entry.header.name.split("/").slice(1).join("/");
      const chunks: Buffer[] = [];
      const keep = entry.header.type === "file" && path !== "" && (entry.header.size ?? 0) <= limits.file;
      for await (const chunk of entry) {
        if (keep) chunks.push(chunk as Buffer);
      }
      if (!keep) continue;
      const content = Buffer.concat(chunks);
      if (content.subarray(0, 8000).includes(0)) continue;
      total += content.length;
      if (total > limits.total) throw new TooLarge();
      files.set(path, content.toString("utf8"));
    }
  } finally {
    source.destroy();
  }

  return files;
}

export function inMemory(files: Map<string, string>): Snapshot {
  return {
    paths: () => [...files.keys()].sort(),
    has: (path) => files.has(path),
    read: async (path) => files.get(path),
    files,
  };
}

export async function snapshot(github: GitHub, sha: string, limits = LIMITS): Promise<Snapshot> {
  try {
    return inMemory(await unpack(await github.tarball(sha), limits));
  } catch (error) {
    if (!(error instanceof TooLarge)) throw error;
  }

  const paths = await github.tree(sha);
  const all = new Set(paths);

  return {
    paths: () => paths,
    has: (path) => all.has(path),
    read: async (path) => {
      if (!all.has(path)) return undefined;
      const content = await github.file(path, sha);
      return content !== undefined && content.length <= limits.file ? content : undefined;
    },
    files: undefined,
  };
}
