import { encodeTime, ulid } from "ulid";

/** Entity prefixes. Every row ID is `<prefix>_<ulid>`: readable in logs and sortable by creation time. */
export const idPrefixes = {
  organization: "org",
  branch: "br",
  user: "usr",
  session: "ses",
  account: "acc",
  verification: "ver",
  member: "mem",
  invitation: "inv",
  branchMember: "brm",
  channelAccount: "ch",
  contact: "ct",
  contactIdentity: "cid",
  conversation: "conv",
  message: "msg",
  plannedMessage: "plan",
  attachment: "att",
  webhookEvent: "whe",
  outbox: "out",
  email: "eml",
  group: "grp",
  groupParticipant: "gpt",
  groupJoinRequest: "gjr",
  receipt: "rcp",
  template: "tpl",
  templateChannel: "tpc",
  contactField: "fld",
  tag: "tag",
  contactNote: "cnote",
  contactList: "lst",
  contactView: "cview",
  contactImport: "imp",
  contactOptOut: "opt",
  mention: "men",
  quickReply: "qr",
  pushDevice: "pdv",
  apiKey: "key",
  savedApiKey: "sak",
  webhookRequest: "whr",
  storedFile: "file",
  broadcast: "bc",
  broadcastRecipient: "bcr",
  automation: "aut",
  automationVersion: "autv",
  trackedLink: "lnk",
  aiAgent: "agt",
  knowledgeSource: "ks",
  knowledgeChunk: "kc",
  aiUsage: "aiu",
  aiGap: "gap",
  aiTool: "atl",
  aiToolCall: "atc",
  booking: "bkg",
  bookingReminder: "bkr",
  calendarConnection: "cal",
  calendarMeeting: "cmtg",
  taskConnection: "tsc",
  agentTask: "atk",
  role: "rol",
  memberGrant: "grt",
  invitationGrant: "igr",
  catalogType: "ctt",
  catalogField: "ctf",
  catalogCategory: "ctc",
  catalogItem: "cti",
  catalogVariant: "ctv",
  catalogMedia: "ctm",
  catalogImport: "cim",
  call: "call",
  aiCreditLedger: "cl",
  learnRun: "lrn",
  tryLink: "tl",
  chatLessonRun: "clr",
  chatLesson: "cls",
} as const;

export type IdKind = keyof typeof idPrefixes;

export function newId(kind: IdKind): string {
  return `${idPrefixes[kind]}_${ulid().toLowerCase()}`;
}

/**
 * The first id a row created at `at` could have: rows with a smaller id are older. Lets a query about old
 * rows use the primary key instead of reading the whole table.
 */
export function idAt(kind: IdKind, at: Date): string {
  return `${idPrefixes[kind]}_${encodeTime(at.getTime(), 10).toLowerCase()}`;
}
