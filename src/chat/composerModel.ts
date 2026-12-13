import type { LocalProviderModelOption } from '../runtime/localProviderModelSelection';
import type { ConversationModelOption } from '../runtime/conversationModelSelection';

/**
 * The composer accepts both the Local Provider option shape and the generic
 * conversation option shape. Normalizing here keeps the picker independent of
 * how a runtime names its configured model selection.
 */
export type ComposerModelCandidate =
  | LocalProviderModelOption
  | ConversationModelOption;

export const isConversationModelOption = (
  option: ComposerModelCandidate,
): option is ConversationModelOption => 'id' in option;

export const composerModelId = (option: ComposerModelCandidate): string =>
  isConversationModelOption(option) ? option.id : option.providerId;

export const composerModelLabel = (option: ComposerModelCandidate): string =>
  isConversationModelOption(option) ? option.label : option.model;

export const composerModelDetail = (
  option: ComposerModelCandidate,
): string | undefined => {
  if (isConversationModelOption(option)) return option.detail;
  const detail = [option.providerName, option.providerHost]
    .filter(Boolean)
    .join(' · ');
  return detail.length > 0 ? detail : undefined;
};

export const composerModelSupportsVision = (
  option: ComposerModelCandidate | undefined,
): boolean | undefined =>
  option && isConversationModelOption(option)
    ? option.supportsVision
    : undefined;
