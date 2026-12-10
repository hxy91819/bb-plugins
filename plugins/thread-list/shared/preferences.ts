import { z } from "zod";

const STRING_MAX_LENGTH = 1_024;
const LIST_MAX_LENGTH = 10_000;

const listItemSchema = z.string().min(1).max(STRING_MAX_LENGTH);
const stringListSchema = z.array(listItemSchema).max(LIST_MAX_LENGTH);

export const builtInOrganizationModeSchema = z.enum([
  "project",
  "chronological",
  "machine",
]);
export type BuiltInOrganizationMode = z.infer<
  typeof builtInOrganizationModeSchema
>;
export const groupingProviderKeySchema = z
  .string()
  .max(256)
  .regex(/^[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+$/);
export const organizationModeSchema = z.union([
  builtInOrganizationModeSchema,
  groupingProviderKeySchema,
]);
export type OrganizationMode = z.infer<typeof organizationModeSchema>;

export function buildContributionGroupKey(
  providerKey: string,
  kind: "group" | "ungrouped" | "loading",
  key = "",
): `contribution:${string}` {
  return `contribution:${encodeURIComponent(JSON.stringify([providerKey, kind, key]))}`;
}

export const contributionGroupKeySchema = z
  .string()
  .max(4_096)
  .refine((value) => {
    if (!value.startsWith("contribution:")) return false;
    try {
      const decoded: unknown = JSON.parse(
        decodeURIComponent(value.slice("contribution:".length)),
      );
      const parsed = z
        .tuple([
          groupingProviderKeySchema,
          z.enum(["group", "ungrouped", "loading"]),
          z.string().refine((key) => [...key].length <= 256),
        ])
        .safeParse(decoded);
      return (
        parsed.success &&
        (parsed.data[1] === "group"
          ? parsed.data[2].trim().length > 0
          : parsed.data[2] === "") &&
        value === buildContributionGroupKey(...parsed.data)
      );
    } catch {
      return false;
    }
  }, "Expected a canonical contribution group key");

export const chronologicalSortSchema = z.enum([
  "updated",
  "created",
  "alpha",
  "none",
]);
export type ChronologicalSort = z.infer<typeof chronologicalSortSchema>;

export const sortDirectionSchema = z.enum([
  "default",
  "ascending",
  "descending",
]);
export type SortDirection = z.infer<typeof sortDirectionSchema>;

export const environmentGroupingSchema = z.union([
  z.literal("auto"),
  z.boolean(),
]);

export const THREAD_ROW_ACTION_LIMIT = 3;
const LEGACY_THREAD_ROW_ACTION_KEYS = {
  split: "bb--core/split",
  copyLink: "bb--core/copyLink",
  read: "bb--core/read",
  pin: "bb--core/pin",
  move: "thread-list-extras/move",
  rename: "bb--core/rename",
  archive: "bb--core/archive",
} as const;
type LegacyThreadRowActionId = keyof typeof LEGACY_THREAD_ROW_ACTION_KEYS;
const LEGACY_CORE_KEY_PREFIX = "core/";

function isLegacyThreadRowActionId(
  value: string,
): value is LegacyThreadRowActionId {
  return Object.hasOwn(LEGACY_THREAD_ROW_ACTION_KEYS, value);
}

function migrateThreadRowActionKey(value: string): string {
  if (isLegacyThreadRowActionId(value)) {
    return LEGACY_THREAD_ROW_ACTION_KEYS[value];
  }
  return value.startsWith(LEGACY_CORE_KEY_PREFIX) ? `bb--${value}` : value;
}

export const threadRowActionKeySchema = z
  .string()
  .transform(migrateThreadRowActionKey)
  .pipe(
    z.string().regex(/^[^/\s]+\/[^/\s]+$/, {
      message: "Row actions are thread action keys: <owner>/<id>",
    }),
  );

const collapsibleSectionIdSchema = z.enum(["pinned", "threads"]);

const hiddenGroupsSchema = z
  .array(
    z.union([
      z.literal("threads"),
      listItemSchema.regex(/^(project|section|machine):\S+$/),
      contributionGroupKeySchema,
    ]),
  )
  .max(LIST_MAX_LENGTH)
  .transform((value) => [...new Set(value)]);

function definePreference<Schema extends z.ZodTypeAny>(
  schema: Schema,
  defaultValue: z.infer<Schema>,
  description: string,
  legacyKey: string | null,
) {
  return { schema, defaultValue, description, legacyKey };
}

export const preferenceDefinitions = {
  showProviderIcons: definePreference(
    z.boolean(),
    true,
    "Show each thread's agent provider icon before its title.",
    null,
  ),
  dateGrouping: definePreference(
    z.boolean(),
    true,
    "Show date groups in Custom's Threads section when sorted by updated or created time.",
    null,
  ),
  separateAutomationThreads: definePreference(
    z.boolean(),
    true,
    "Show automation threads and their descendants separately from the main list.",
    null,
  ),
  threadLifecycles: definePreference(
    z
      .array(z.enum(["active", "archived"]))
      .min(1)
      .max(2)
      .refine((value) => new Set(value).size === value.length),
    ["active"],
    "Thread lifecycles shown in the list: active, archived, or both. At least one is required.",
    null,
  ),
  organizationMode: definePreference(
    organizationModeSchema,
    "chronological",
    "How the list groups threads: project, chronological (custom sections), machine, or a registered <pluginId>/<registrationId>. Missing or failed providers temporarily use chronological without changing this selection.",
    "sidebar.organizationMode",
  ),
  environmentGrouping: definePreference(
    environmentGroupingSchema,
    "auto",
    "Whether sibling threads sharing a worktree collapse into one row. auto groups them in every organization except chronological.",
    "sidebar.threadGrouping.environment",
  ),
  groupByReadStatus: definePreference(
    z.boolean(),
    false,
    "List threads that show an unread dot above the rest, keeping the selected sort within each group. The open thread keeps its place until another thread is opened.",
    null,
  ),
  chronologicalSort: definePreference(
    chronologicalSortSchema,
    "updated",
    "Sort field for the chronological organization.",
    "sidebar.chronologicalSort",
  ),
  sortDirection: definePreference(
    sortDirectionSchema,
    "default",
    "Sort direction; default keeps the field's natural direction.",
    "sidebar.sortDirection",
  ),
  sectionOrder: definePreference(
    stringListSchema,
    ["pinned", "projects", "threads"],
    "Top-level order when organized by project.",
    "sidebar.sectionOrder",
  ),
  manualSectionOrder: definePreference(
    stringListSchema,
    ["pinned", "sections", "threads"],
    "Top-level order when organized chronologically.",
    "sidebar.manualSectionOrder",
  ),
  machineSectionOrder: definePreference(
    stringListSchema,
    ["pinned", "machines", "threads"],
    "Top-level order when organized by machine.",
    "sidebar.machineSectionOrder",
  ),
  contributionGroupOrder: definePreference(
    z
      .array(z.union([z.literal("pinned"), contributionGroupKeySchema]))
      .max(LIST_MAX_LENGTH),
    ["pinned"],
    "Order of contributed groups. Keys are contribution: followed by encodeURIComponent(JSON.stringify([providerKey, kind, groupKey])); kind is group, ungrouped, or loading. Other providers' entries are retained.",
    null,
  ),
  hiddenGroups: definePreference(
    hiddenGroupsSchema,
    [],
    "Groups moved into More: threads, project:<id>, section:<id>, machine:<id>, or canonical contribution keys (see contributionGroupOrder).",
    "sidebar.hiddenGroups",
  ),
  rowActions: definePreference(
    z
      .array(threadRowActionKeySchema)
      .max(LIST_MAX_LENGTH)
      .transform((value) => [...new Set(value)])
      .refine((value) => value.length <= THREAD_ROW_ACTION_LIMIT, {
        message: `Choose at most ${THREAD_ROW_ACTION_LIMIT} row actions`,
      }),
    ["bb--core/archive"],
    `Up to ${THREAD_ROW_ACTION_LIMIT} quick actions shown on a thread row's hover, left to right before its actions menu, as thread action keys: bb--core/split, bb--core/copyLink, bb--core/read, bb--core/pin, thread-list-extras/move, bb--core/rename, bb--core/archive, or a plugin's <pluginId>/<actionId>. Bare legacy ids such as archive and core/<id> keys are accepted. An empty list shows only the menu.`,
    null,
  ),
  collapsedSections: definePreference(
    z.array(collapsibleSectionIdSchema).max(LIST_MAX_LENGTH),
    [],
    "Built-in sections (pinned, threads) that are collapsed.",
    null,
  ),
  collapsedProjects: definePreference(
    stringListSchema,
    [],
    "Project ids whose rows are collapsed.",
    null,
  ),
  collapsedThreads: definePreference(
    stringListSchema,
    [],
    "Thread ids whose child threads are collapsed.",
    null,
  ),
  collapsedEnvironments: definePreference(
    stringListSchema,
    [],
    "Environment ids whose rows are collapsed.",
    null,
  ),
  collapsedThreadSections: definePreference(
    stringListSchema,
    [],
    "Custom section ids that are collapsed.",
    null,
  ),
  collapsedMachines: definePreference(
    stringListSchema,
    [],
    "Machine ids whose rows are collapsed.",
    null,
  ),
  collapsedContributionGroups: definePreference(
    z.array(contributionGroupKeySchema).max(LIST_MAX_LENGTH),
    [],
    "Canonical contribution group keys that are collapsed; labels can change without resetting collapse state.",
    null,
  ),
} as const;

export type PreferenceKey = keyof typeof preferenceDefinitions;
export const PREFERENCE_KEYS = Object.keys(
  preferenceDefinitions,
) as PreferenceKey[];

export function conflictingGroupingPreference(key: PreferenceKey) {
  if (key === "dateGrouping") return "groupByReadStatus";
  if (key === "groupByReadStatus") return "dateGrouping";
  return null;
}

export type PreferenceValue<Key extends PreferenceKey> = z.infer<
  (typeof preferenceDefinitions)[Key]["schema"]
>;
export type PreferenceValues = {
  [Key in PreferenceKey]: PreferenceValue<Key>;
};

export function isPreferenceKey(value: string): value is PreferenceKey {
  return Object.hasOwn(preferenceDefinitions, value);
}

export function getPreferenceDefault<Key extends PreferenceKey>(
  key: Key,
): PreferenceValue<Key> {
  return preferenceDefinitions[key].defaultValue as PreferenceValue<Key>;
}

export function defaultPreferences(): PreferenceValues {
  return Object.fromEntries(
    PREFERENCE_KEYS.map((key) => [key, getPreferenceDefault(key)]),
  ) as PreferenceValues;
}

export type PreferenceParseResult<Key extends PreferenceKey> =
  | { success: true; value: PreferenceValue<Key> }
  | { success: false; message: string };

export function parsePreferenceValue<Key extends PreferenceKey>(
  key: Key,
  value: unknown,
): PreferenceParseResult<Key> {
  const schema: z.ZodTypeAny = preferenceDefinitions[key].schema;
  const parsed = schema.safeParse(value);
  if (parsed.success) {
    return { success: true, value: parsed.data as PreferenceValue<Key> };
  }
  return {
    success: false,
    message: parsed.error.issues.map((issue) => issue.message).join("; "),
  };
}

export function parseStoredPreferenceValue<Key extends PreferenceKey>(
  key: Key,
  value: unknown,
): PreferenceParseResult<Key> {
  return parsePreferenceValue(
    key,
    key === "rowActions" ? knownRowActions(value) : value,
  );
}

function knownRowActions(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  const known = value.flatMap((id) => {
    const parsed = threadRowActionKeySchema.safeParse(id);
    return parsed.success ? [parsed.data] : [];
  });
  return [...new Set(known)].slice(0, THREAD_ROW_ACTION_LIMIT);
}

export function describePreference(key: PreferenceKey): string {
  return preferenceDefinitions[key].description;
}

export const PREFERENCES_CHANGED_CHANNEL = "preferences";

export const preferencesChangedSignalSchema = z
  .object({
    key: z.enum(PREFERENCE_KEYS as [PreferenceKey, ...PreferenceKey[]]),
    value: z.unknown(),
  })
  .strict();
