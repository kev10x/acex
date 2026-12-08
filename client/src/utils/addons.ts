/** Marketplace add-ons on the client: features are hidden when the organisation has not added them. */

export type AddonId =
  | 'assessment_generator'
  | 'monitored_assessments'
  | 'webcam_monitoring'
  | 'revision_tracker'
  | 'editing_check'
  | 'improvement_table'
  | 'thesis_comments'
  | 'document_chat'
  | 'feedback_videos'
  | 'lesson_content'
  | 'presentation_studio'
  | 'video_generator'
  | 'moodle_integration'
  | 'model_training';

/** Whether the user's organisation has an add-on (no list means everything, as before the marketplace). */
export const hasAddon = (user: { addons?: string[] | null } | null | undefined, addon: AddonId) =>
  !user || !Array.isArray(user.addons) || user.addons.includes(addon);

/** Workspace tabs that belong to an add-on. */
export const TAB_ADDONS: Partial<Record<string, AddonId>> = {
  assessments: 'assessment_generator',
  content: 'lesson_content',
  'course-builder': 'lesson_content',
  'slide-gen': 'presentation_studio',
  'video-gen': 'video_generator',
  integrity: 'monitored_assessments',
  'revision-tracking': 'revision_tracker',
  moodle: 'moodle_integration',
  training: 'model_training'
};
