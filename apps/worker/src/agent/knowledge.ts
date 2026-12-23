import {
  chunkText,
  costMicros,
  type Embedder,
  estimateTokens,
  qaChunk,
  type TextPhotoReader,
} from "@relay/agent";
import { type FileStorage, newId } from "@relay/core";
import { type createDb, eq, recordAiUsage, schema } from "@relay/db";
import sharp from "sharp";
import { fileText, pageText } from "./extract";

/*
 * Indexing a knowledge source (queue "knowledge", job id index_<source id>_<revision>): read it, cut it
 * into pieces, embed the pieces when an embedder is configured, and swap the source's pieces in one
 * transaction. An edit bumps the revision; a job for an older revision gives up quietly.
 */

type Db = ReturnType<typeof createDb>["db"];
export type KnowledgeJob = { sourceId: string; revision: number };

const MAX_CHUNKS = 400;
const EMBED_BATCH = 64;

type Read = { text: string; title: string };
type Source = typeof schema.knowledgeSource.$inferSelect;

/**
 * Indexes one source and returns what it read, or null when it failed (the reason is on the source) or
 * was edited meanwhile. `already` is the text when the caller has just read it (a whole website).
 */
export type KnowledgeProcessor = (job: { data: KnowledgeJob }, already?: Read) => Promise<Read | null>;

export function createKnowledgeProcessor(deps: {
  db: Db;
  storage: FileStorage;
  embed: Embedder | null;
  /** Reads photos of price lists and menus; without it they can't be used. */
  readPhoto?: TextPhotoReader | null;
}): KnowledgeProcessor {
  const { db } = deps;
  return async (job, already) => {
    const { sourceId, revision } = job.data;
    const [source] = await db
      .select()
      .from(schema.knowledgeSource)
      .where(eq(schema.knowledgeSource.id, sourceId));
    if (!source || source.revision !== revision) return null;
    await db
      .update(schema.knowledgeSource)
      .set({ status: "indexing", error: null })
      .where(eq(schema.knowledgeSource.id, sourceId));
    try {
      const read = already ?? (await sourceText(source, deps, revision));
      const { text, title } = read;
      const pieces = source.kind === "qa" ? [text] : chunkText(text);
      if (!pieces.length) throw new Error("There's no readable text in it.");
      if (pieces.length > MAX_CHUNKS)
        throw new Error(
          `It's too long (${pieces.length} parts). Split it into smaller files of under 150 pages.`,
        );

      let embeddings: (number[] | null)[] = pieces.map(() => null);
      if (deps.embed) {
        embeddings = [];
        for (let i = 0; i < pieces.length; i += EMBED_BATCH) {
          const batch = pieces.slice(i, i + EMBED_BATCH);
          const res = await deps.embed(batch);
          embeddings.push(...res.embeddings);
          await recordAiUsage(db, {
            id: newId("aiUsage"),
            organizationId: source.organizationId,
            branchId: source.branchId,
            stepKey: `embed:${sourceId}:${revision}:${i}`,
            kind: "embed",
            model: res.model,
            inputTokens: Math.round(res.tokens),
            costMicros: costMicros(res.model, { inputTokens: res.tokens, cachedTokens: 0, outputTokens: 0 }),
          });
        }
      }

      await db.transaction(async (tx) => {
        const [current] = await tx
          .select({ revision: schema.knowledgeSource.revision })
          .from(schema.knowledgeSource)
          .where(eq(schema.knowledgeSource.id, sourceId))
          .for("update");
        if (!current || current.revision !== revision) return;
        await tx.delete(schema.knowledgeChunk).where(eq(schema.knowledgeChunk.sourceId, sourceId));
        await tx.insert(schema.knowledgeChunk).values(
          pieces.map((content, position) => ({
            id: newId("knowledgeChunk"),
            sourceId,
            organizationId: source.organizationId,
            branchId: source.branchId,
            position,
            // The title rides along so a search for the page or file name finds its pieces too.
            content: position === 0 && title && source.kind !== "qa" ? `${title}\n\n${content}` : content,
            tokens: estimateTokens(content),
            embedding: embeddings[position] ?? null,
          })),
        );
        await tx
          .update(schema.knowledgeSource)
          .set({
            status: "ready",
            error: null,
            chunkCount: pieces.length,
            indexedAt: new Date(),
            ...(source.kind === "website" && title && source.title === source.url ? { title } : {}),
          })
          .where(eq(schema.knowledgeSource.id, sourceId));
      });
      return read;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await db
        .update(schema.knowledgeSource)
        .set({ status: "failed", error: message.slice(0, 300) })
        .where(eq(schema.knowledgeSource.id, sourceId));
      return null;
    }
  };
}

async function sourceText(
  source: Source,
  deps: { db: Db; storage: FileStorage; readPhoto?: TextPhotoReader | null },
  revision: number,
): Promise<Read> {
  switch (source.kind) {
    case "text":
      return { text: source.body ?? "", title: source.title };
    case "qa":
      return { text: qaChunk(source.qa?.question ?? "", source.qa?.answer ?? ""), title: "" };
    case "website": {
      if (!source.url) throw new Error("No address.");
      return pageText(source.url);
    }
    case "file": {
      if (!source.fileId) throw new Error("The file is missing.");
      const [file] = await deps.db
        .select()
        .from(schema.storedFile)
        .where(eq(schema.storedFile.id, source.fileId));
      if (!file) throw new Error("The file is missing.");
      const bytes = await deps.storage.get(file.storageKey);
      if (file.mimeType?.startsWith("image/"))
        return { text: await photoText(source, deps, bytes, revision), title: source.title };
      return { text: await fileText(bytes, file.mimeType, source.fileName), title: source.title };
    }
  }
}

/** The words in a photo of a price list or menu. */
async function photoText(
  source: Source,
  deps: { db: Db; readPhoto?: TextPhotoReader | null },
  bytes: Uint8Array,
  revision: number,
): Promise<string> {
  if (!deps.readPhoto) throw new Error("Photos can't be read here yet. Use a PDF, Word or text file.");
  let jpeg: Uint8Array;
  try {
    jpeg = new Uint8Array(
      await sharp(bytes)
        .rotate()
        .resize({ width: 2048, height: 2048, fit: "inside", withoutEnlargement: true })
        .flatten({ background: "#ffffff" })
        .jpeg({ quality: 88 })
        .toBuffer(),
    );
  } catch {
    throw new Error("That photo couldn't be opened. Try another one.");
  }
  const r = await deps.readPhoto(jpeg);
  await recordAiUsage(deps.db, {
    id: newId("aiUsage"),
    organizationId: source.organizationId,
    branchId: source.branchId,
    stepKey: `photo:${source.id}:${revision}`,
    kind: "learn",
    model: r.model,
    inputTokens: r.usage.inputTokens,
    cachedTokens: r.usage.cachedTokens,
    outputTokens: r.usage.outputTokens,
    costMicros: r.costMicros,
  });
  if (!r.text) throw new Error("There are no words to read in that photo.");
  return r.text;
}
