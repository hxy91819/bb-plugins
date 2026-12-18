import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const CHRONICLE_PANEL_PATH = "chronicle";

export const projectDocTag = (projectId: string) => `project-doc:${projectId}`;
export const threadBacklinkTag = (threadId: string) =>
  `thread-backlink:${threadId}`;

const nonBlankStringSchema = z.string().trim().min(1);

export const projectChronicleDocumentSchema = z
  .object({
    projectId: z.string(),
    contentHtml: z.string(),
    collapsedHeadingKeys: z.array(z.string()),
    version: z.number().int().nonnegative(),
    updatedAt: z.number(),
  })
  .strict();

export type ProjectChronicleDocument = z.infer<
  typeof projectChronicleDocumentSchema
>;

export const threadBacklinkSchema = z
  .object({
    projectId: z.string(),
    headingTitle: z.string(),
    sessionId: z.string(),
    sentence: z.string(),
  })
  .strict();

export type ThreadBacklink = z.infer<typeof threadBacklinkSchema>;

export const chronicleRpcContract = defineRpcContract({
  getProjectDocument: {
    tags: ({ projectId }) => [projectDocTag(projectId)],
    input: z.object({ projectId: nonBlankStringSchema }).strict(),
    output: projectChronicleDocumentSchema,
  },
  saveProjectDocument: {
    input: z
      .object({
        projectId: nonBlankStringSchema,
        contentHtml: z.string().max(500_000),
        collapsedHeadingKeys: z.array(z.string()).optional(),
      })
      .strict(),
    output: projectChronicleDocumentSchema,
  },
  setCollapsedHeadings: {
    input: z
      .object({
        projectId: nonBlankStringSchema,
        collapsedHeadingKeys: z.array(z.string()),
      })
      .strict(),
    output: z
      .object({
        collapsedHeadingKeys: z.array(z.string()),
      })
      .strict(),
  },
  spawnSessionForSentence: {
    input: z
      .object({
        projectId: nonBlankStringSchema,
        prompt: nonBlankStringSchema.max(8_000),
        headingTitle: z.string().trim().max(160).optional(),
      })
      .strict(),
    output: z
      .object({
        threadId: z.string().nullable(),
        createdAt: z.number(),
        spawnError: z.string().nullable(),
      })
      .strict(),
  },
  syncThreadsIntoDocument: {
    input: z.object({ projectId: nonBlankStringSchema }).strict(),
    output: z
      .object({
        document: projectChronicleDocumentSchema,
        addedCount: z.number().int().nonnegative(),
      })
      .strict(),
  },
  getThreadBacklink: {
    tags: ({ threadId }) => [threadBacklinkTag(threadId)],
    input: z.object({ threadId: nonBlankStringSchema }).strict(),
    output: z.object({ backlink: threadBacklinkSchema.nullable() }).strict(),
  },
});

export type ChronicleRpcContract = typeof chronicleRpcContract;
