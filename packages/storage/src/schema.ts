import {
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

export const projects = sqliteTable('projects', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  rootPath: text('root_path').notNull().unique(),
  isGitRepo: integer('is_git_repo', { mode: 'boolean' }).notNull().default(false),
  createdAt: integer('created_at').notNull(),
});

export const agentProfiles = sqliteTable('agent_profiles', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  avatar: text('avatar').notNull(),
  kind: text('kind').notNull(),
  providerType: text('provider_type').notNull(),
  modelId: text('model_id').notNull(),
  systemPrompt: text('system_prompt').notNull().default(''),
  permissionTier: text('permission_tier').notNull(),
  handoffRequiresApproval: integer('handoff_requires_approval', {
    mode: 'boolean',
  })
    .notNull()
    .default(false),
  configJson: text('config_json').notNull().default('{}'),
  createdAt: integer('created_at').notNull(),
});

export const chats = sqliteTable('chats', {
  id: text('id').primaryKey(),
  type: text('type').notNull(),
  title: text('title').notNull(),
  projectId: text('project_id').references(() => projects.id, {
    onDelete: 'set null',
  }),
  permissionCeiling: text('permission_ceiling').notNull().default('full_auto'),
  orchestratorAgentId: text('orchestrator_agent_id'),
  maxHops: integer('max_hops').notNull().default(5),
  concurrencyMode: text('concurrency_mode').notNull().default('serial_lock'),
  pinned: integer('pinned', { mode: 'boolean' }).notNull().default(false),
  unreadCount: integer('unread_count').notNull().default(0),
  updatedAt: integer('updated_at').notNull(),
});

export const chatMembers = sqliteTable(
  'chat_members',
  {
    chatId: text('chat_id')
      .notNull()
      .references(() => chats.id, { onDelete: 'cascade' }),
    agentProfileId: text('agent_profile_id')
      .notNull()
      .references(() => agentProfiles.id, { onDelete: 'cascade' }),
    externalSessionId: text('external_session_id'),
    lastSeenMessageId: text('last_seen_message_id'),
    worktreePath: text('worktree_path'),
    pluginOverridesJson: text('plugin_overrides_json').notNull().default('{}'),
    runtimeOverridesJson: text('runtime_overrides_json').notNull().default('{}'),
    joinedAt: integer('joined_at').notNull(),
  },
  (table) => [
    uniqueIndex('chat_members_chat_agent_idx').on(
      table.chatId,
      table.agentProfileId,
    ),
  ],
);

export const messages = sqliteTable('messages', {
  id: text('id').primaryKey(),
  chatId: text('chat_id')
    .notNull()
    .references(() => chats.id, { onDelete: 'cascade' }),
  senderType: text('sender_type').notNull(),
  senderAgentId: text('sender_agent_id').references(() => agentProfiles.id, {
    onDelete: 'set null',
  }),
  replyToId: text('reply_to_id'),
  runId: text('run_id'),
  blocksJson: text('blocks_json').notNull().default('[]'),
  status: text('status').notNull().default('done'),
  createdAt: integer('created_at').notNull(),
});

export const handoffs = sqliteTable('handoffs', {
  id: text('id').primaryKey(),
  runId: text('run_id').notNull(),
  sourceChatId: text('source_chat_id')
    .notNull()
    .references(() => chats.id, { onDelete: 'cascade' }),
  targetChatId: text('target_chat_id')
    .notNull()
    .references(() => chats.id, { onDelete: 'cascade' }),
  fromAgentId: text('from_agent_id').notNull(),
  toAgentId: text('to_agent_id').notNull(),
  hopIndex: integer('hop_index').notNull().default(1),
  summary: text('summary').notNull(),
  prompt: text('prompt').notNull(),
  artifactIdsJson: text('artifact_ids_json').notNull().default('[]'),
  status: text('status').notNull().default('pending_approval'),
  createdAt: integer('created_at').notNull(),
});

export const artifacts = sqliteTable('artifacts', {
  id: text('id').primaryKey(),
  projectId: text('project_id').references(() => projects.id, {
    onDelete: 'set null',
  }),
  sourceChatId: text('source_chat_id')
    .notNull()
    .references(() => chats.id, { onDelete: 'cascade' }),
  creatorAgentId: text('creator_agent_id').references(() => agentProfiles.id, {
    onDelete: 'set null',
  }),
  type: text('type').notNull(),
  title: text('title').notNull(),
  payloadJson: text('payload_json').notNull().default('{}'),
  visibility: text('visibility').notNull().default('project'),
  createdAt: integer('created_at').notNull(),
});

export const plugins = sqliteTable('plugins', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  version: text('version').notNull().default('1.0.0'),
  scope: text('scope').notNull().default('agent_capability'),
  kind: text('kind').notNull(),
  sourceType: text('source_type').notNull(),
  sourceUri: text('source_uri').notNull().default(''),
  manifestJson: text('manifest_json').notNull().default('{}'),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  secretRefsJson: text('secret_refs_json').notNull().default('{}'),
  createdAt: integer('created_at').notNull(),
});

export const agentPluginBindings = sqliteTable(
  'agent_plugin_bindings',
  {
    agentProfileId: text('agent_profile_id')
      .notNull()
      .references(() => agentProfiles.id, { onDelete: 'cascade' }),
    pluginId: text('plugin_id')
      .notNull()
      .references(() => plugins.id, { onDelete: 'cascade' }),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    trustPolicy: text('trust_policy').notNull().default('inherit'),
    configOverrideJson: text('config_override_json').notNull().default('{}'),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.agentProfileId, table.pluginId] })],
);
