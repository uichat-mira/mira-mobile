/**
 * Composer-side upload state for runtimes that pre-upload attachments.
 *
 * Attachments stay in memory; this state only drives progress, retry and the
 * send gate. It is never persisted with the message.
 */
export type ComposerAttachmentUploadStatus = 'uploading' | 'failed' | 'uploaded';

export interface ComposerAttachmentUpload {
  attachmentId: string;
  status: ComposerAttachmentUploadStatus;
  /** Uploaded fraction in the range 0..1. */
  progress: number;
  /** User-facing failure copy; present only for `failed`. */
  error?: string;
}
