/**
 * One model selectable for an already-created conversation.
 *
 * Runtime-specific model catalogues (Local Provider configuration, cloud Pi
 * `/v1/models`) project into this shape so the composer can render one model
 * picker without knowing where the list came from.
 */
export interface ConversationModelOption {
  /** Stable id passed back to the runtime selection method. */
  id: string;
  /** Primary label shown in the composer menu. */
  label: string;
  /** Secondary provider/capability detail. */
  detail?: string;
  /** Whether this is the conversation's persisted current selection. */
  selected: boolean;
  /** Absent when the runtime does not publish vision capability. */
  supportsVision?: boolean;
}
