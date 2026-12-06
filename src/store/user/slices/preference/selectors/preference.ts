import { DEFAULT_PREFERENCE } from '@lobechat/const';
import type { FavoriteModel } from '@lobechat/types';

import { type UserStore } from '@/store/user';

const useCmdEnterToSend = (s: UserStore): boolean => s.preference.useCmdEnterToSend || false;
const defaultOpenInApp = (s: UserStore): string | undefined => s.preference.defaultOpenInApp;
const topicGroupMode = (s: UserStore) =>
  s.preference.topicGroupMode || DEFAULT_PREFERENCE.topicGroupMode!;
const projectTopicGroupMode = (s: UserStore) =>
  s.preference.projectTopicGroupMode || DEFAULT_PREFERENCE.projectTopicGroupMode!;
const topicSortBy = (s: UserStore) => s.preference.topicSortBy || DEFAULT_PREFERENCE.topicSortBy!;
const topicIncludeCompleted = (s: UserStore): boolean =>
  s.preference.topicIncludeCompleted ?? false;
const topicShowRunningTime = (s: UserStore): boolean =>
  s.preference.topicShowRunningTime ?? DEFAULT_PREFERENCE.topicShowRunningTime!;

const hideSyncAlert = (s: UserStore) => s.preference.hideSyncAlert;

const hideSettingsMoveGuide = (s: UserStore) => s.preference.guide?.moveSettingsToAvatar;

/** Whether the "Pages and Resources are now Docs" notice was acknowledged. */
const docsMergedNoticeSeen = (s: UserStore) => !!s.preference.guide?.docsMerged;

const NO_SEEN_WHATS_NEW: string[] = [];
const seenWhatsNew = (s: UserStore): string[] => s.preference.guide?.whatsNew ?? NO_SEEN_WHATS_NEW;

const showUploadFileInKnowledgeBaseTip = (s: UserStore) =>
  s.preference.guide?.uploadFileInKnowledgeBase;

const shouldTriggerFileInKnowledgeBaseTip = (s: UserStore) =>
  !(typeof s.preference.guide?.moveSettingsToAvatar === 'boolean');

const isPreferenceInit = (s: UserStore) => s.isUserStateInit;
const fontFamily = (s: UserStore): string | undefined =>
  s.preference.fontFamily?.trim() || undefined;
const terminalFontFamily = (s: UserStore): string | undefined =>
  s.preference.terminalFontFamily?.trim() || undefined;

const NO_FAVORITE_MODELS: FavoriteModel[] = [];
/** Models starred in the model switch panel, newest first. */
const favoriteModels = (s: UserStore): FavoriteModel[] =>
  s.preference.favoriteModels ?? NO_FAVORITE_MODELS;

export const preferenceSelectors = {
  defaultOpenInApp,
  docsMergedNoticeSeen,
  favoriteModels,
  fontFamily,
  hideSettingsMoveGuide,
  hideSyncAlert,
  isPreferenceInit,
  projectTopicGroupMode,
  seenWhatsNew,
  shouldTriggerFileInKnowledgeBaseTip,
  showUploadFileInKnowledgeBaseTip,
  terminalFontFamily,
  topicGroupMode,
  topicIncludeCompleted,
  topicShowRunningTime,
  topicSortBy,
  useCmdEnterToSend,
};
